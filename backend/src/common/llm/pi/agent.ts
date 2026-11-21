import type { AgentTool } from '@earendil-works/pi-agent-core' with {
  'resolution-mode': 'require',
};
import type { Message as PiMessage } from '@earendil-works/pi-ai' with {
  'resolution-mode': 'require',
};
import { AsyncQueue } from '@/common/utils/async-queue';
import type {
  AgentRun,
  StreamMessage,
  StreamToolCall,
} from '@/common/utils/ai-stream-utils';
import {
  fromPiMessages,
  HumanMessage,
  MessageInput,
  toPiContext,
} from './messages';
import { PiChatModel } from './model';
import {
  AnySubAgent,
  createShellTool,
  createSkillReadTool,
  skillCatalog,
} from './tools';

type AgentConfig = {
  model: PiChatModel;
  systemPrompt?: string;
  tools?: AgentTool[];
  subagents?: AnySubAgent[];
  skillIds?: string[];
  shell?: boolean;
};

const finalText = (output: any): string => {
  const messages = Array.isArray(output?.messages) ? output.messages : [];
  for (const message of [...messages].reverse()) {
    if (typeof message?.text === 'string' && message.text) return message.text;
    if (typeof message?.content === 'string') return message.content;
    if (Array.isArray(message?.content)) {
      const text = message.content.map((part) => part?.text || '').join('');
      if (text) return text;
    }
  }
  return '';
};

export class PiAgentRunner {
  constructor(private readonly config: AgentConfig) {}

  private async create(input: MessageInput | MessageInput[]) {
    const { Agent } = await import('@earendil-works/pi-agent-core');
    const context = await toPiContext(input);
    const subagentTools = (this.config.subagents ?? []).map(
      (subagent, index): AgentTool => ({
        name: `subagent_${index + 1}`,
        label: subagent.name,
        description: `${subagent.name}：${subagent.description}`,
        parameters: {
          type: 'object',
          properties: {
            task: { type: 'string', description: '交给子代理的完整任务' },
          },
          required: ['task'],
        } as AgentTool['parameters'],
        execute: async (_id, args: { task: string }) => {
          const output = await subagent.runnable.invoke({
            messages: [new HumanMessage(args.task)],
          });
          return {
            content: [{ type: 'text', text: finalText(output) }],
            details: undefined,
          };
        },
      }),
    );
    const skills = skillCatalog(this.config.skillIds);
    const systemPrompt = [
      this.config.systemPrompt,
      context.systemPrompt,
      skills ? `可用技能。根据任务选择并先读取对应 SKILL.md：\n${skills}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const tools = [
      ...(this.config.tools ?? []),
      ...subagentTools,
      ...(skills ? [createSkillReadTool(this.config.skillIds)] : []),
      ...(this.config.shell ? [createShellTool()] : []),
    ];
    return {
      context,
      agent: new Agent({
        initialState: {
          model: this.config.model.definition,
          systemPrompt,
          tools,
        },
        streamFn: this.config.model.streamFn,
      }),
    };
  }

  async invoke(
    input:
      | { messages: MessageInput | MessageInput[] }
      | MessageInput
      | MessageInput[],
  ) {
    const messages =
      typeof input === 'object' && !Array.isArray(input) && 'messages' in input
        ? input.messages
        : (input as MessageInput | MessageInput[]);
    const { context, agent } = await this.create(messages);
    await agent.prompt(context.messages);
    if (agent.state.errorMessage) throw new Error(agent.state.errorMessage);
    return { messages: fromPiMessages(agent.state.messages as PiMessage[]) };
  }

  async run(
    input: { messages: MessageInput | MessageInput[] },
    signal?: AbortSignal,
  ): Promise<AgentRun> {
    const { context, agent } = await this.create(input.messages);
    const messages = new AsyncQueue<StreamMessage>();
    const toolCalls = new AsyncQueue<StreamToolCall>();
    const pendingTools = new Map<
      string,
      {
        resolve: (value: { content?: unknown }) => void;
        reject: (error: Error) => void;
      }
    >();
    let text: AsyncQueue<string> | undefined;
    const close = () => {
      text?.close();
      messages.close();
      toolCalls.close();
      for (const pending of pendingTools.values())
        pending.reject(new Error('Agent 运行已结束'));
      pendingTools.clear();
    };
    if (signal?.aborted) {
      close();
      return {
        messages: messages.generator(),
        toolCalls: toolCalls.generator(),
        output: Promise.resolve({ messages: [] }),
      };
    }
    agent.subscribe((event) => {
      if (
        event.type === 'message_start' &&
        event.message.role === 'assistant'
      ) {
        text = new AsyncQueue<string>();
        messages.push({ text: text.generator() });
      } else if (
        event.type === 'message_update' &&
        event.assistantMessageEvent.type === 'text_delta'
      ) {
        text?.push(event.assistantMessageEvent.delta);
      } else if (event.type === 'message_end') {
        text?.close();
        text = undefined;
      } else if (event.type === 'tool_execution_start') {
        let resolve!: (value: { content?: unknown }) => void;
        let reject!: (error: Error) => void;
        const output = new Promise<{ content?: unknown }>((res, rej) => {
          resolve = res;
          reject = rej;
        });
        pendingTools.set(event.toolCallId, { resolve, reject });
        toolCalls.push({
          id: event.toolCallId,
          name: event.toolName,
          input: event.args,
          output,
        });
      } else if (event.type === 'tool_execution_end') {
        const pending = pendingTools.get(event.toolCallId);
        if (!pending) return;
        pendingTools.delete(event.toolCallId);
        if (event.isError) {
          const message =
            event.result?.content?.map((part) => part.text || '').join('') ||
            '工具执行失败';
          pending.reject(new Error(message));
        } else {
          pending.resolve({ content: event.result?.content });
        }
      }
    });
    const abort = () => agent.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const output = agent
      .prompt(context.messages)
      .then(() => {
        if (agent.state.errorMessage) throw new Error(agent.state.errorMessage);
        return {
          messages: fromPiMessages(agent.state.messages as PiMessage[]),
        };
      })
      .finally(() => {
        signal?.removeEventListener('abort', abort);
        close();
      });
    void output.catch(() => undefined);
    return {
      messages: messages.generator(),
      toolCalls: toolCalls.generator(),
      output,
    };
  }

  streamEvents(
    input: { messages: MessageInput | MessageInput[] },
    options: { version: string },
    signal?: AbortSignal,
  ) {
    if (options.version !== 'v3') throw new Error('Pi Agent 仅支持 v3 事件流');
    return this.run(input, signal);
  }
}

export const createAgent = (config: AgentConfig) => new PiAgentRunner(config);

export const createDeepAgent = (config: AgentConfig) => createAgent(config);

export type DeepAgent = PiAgentRunner;

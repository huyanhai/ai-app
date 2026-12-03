import type { ModelConfig } from '@prisma/client';
import type {
  Api,
  AssistantMessage,
  Context,
  Model,
  ProviderStreams,
  SimpleStreamOptions,
  Tool,
  TranscriptContext,
} from '@earendil-works/pi-ai' with { 'resolution-mode': 'require' };
import * as z from 'zod';
import { contextWindowTokens } from '../context-window';
import {
  AIMessage,
  fromPiMessages,
  MessageInput,
  toPiContext,
} from './messages';

export type RuntimeModel = Pick<
  ModelConfig,
  'id' | 'provider' | 'modelId' | 'baseURL' | 'apiKey' | 'params'
>;

export type ChatModelOptions = {
  temperature?: number;
  maxTokens?: number;
  streaming?: boolean;
  timeout?: number;
  maxRetries?: number;
  modelKwargs?: Record<string, unknown>;
};

type StructuredOptions = {
  name?: string;
  method?: 'jsonMode' | 'functionCalling';
};

const loadApis = async () => {
  const [completions, responses] = await Promise.all([
    import('@earendil-works/pi-ai/api/openai-completions.lazy'),
    import('@earendil-works/pi-ai/api/openai-responses.lazy'),
  ]);
  return {
    'openai-completions': completions.openAICompletionsApi(),
    'openai-responses': responses.openAIResponsesApi(),
  } satisfies Record<string, ProviderStreams>;
};
let apiProviders: ReturnType<typeof loadApis> | undefined;
const apis = () => (apiProviders ??= loadApis());

const parseJsonText = (text: string) => {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start)
      return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('模型未返回有效的结构化 JSON');
  }
};

const assertSuccessful = (message: AssistantMessage) => {
  if (message.stopReason === 'error' || message.stopReason === 'aborted') {
    throw new Error(message.errorMessage || '模型调用失败');
  }
  return message;
};

export class PiChatModel {
  readonly definition: Model<Api>;
  private readonly options: ChatModelOptions;
  private readonly runtime: RuntimeModel;

  constructor(runtime: RuntimeModel, options: ChatModelOptions = {}) {
    this.runtime = runtime;
    this.options = options;
    const params = JSON.parse(runtime.params || '{}');
    this.definition = {
      id: runtime.modelId,
      name: runtime.modelId,
      api:
        params.api === 'responses' ? 'openai-responses' : 'openai-completions',
      provider: 'custom',
      baseUrl: runtime.baseURL.replace(/\/+$/, ''),
      reasoning: false,
      input: params.supportVision === true ? ['text', 'image'] : ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: contextWindowTokens(params.contextWindow),
      maxTokens: Number(params.maxTokens ?? 4096),
      samplingParams: options.modelKwargs as Model<Api>['samplingParams'],
    };
  }

  streamFn = async (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions,
  ) =>
    (await apis())[
      model.api === 'openai-responses'
        ? 'openai-responses'
        : 'openai-completions'
    ].streamSimple(model, context, {
      ...options,
      apiKey: this.runtime.apiKey,
      temperature: options?.temperature ?? this.options.temperature,
      maxTokens: options?.maxTokens ?? this.options.maxTokens,
      timeoutMs: options?.timeoutMs ?? this.options.timeout,
      maxRetries: options?.maxRetries ?? this.options.maxRetries,
    });

  private async rawStream(context: Context, options: SimpleStreamOptions = {}) {
    const { normalizeContext } =
      await import('@earendil-works/pi-ai/utils/transcript');
    return this.streamFn(this.definition, normalizeContext(context), options);
  }

  async invoke(
    input: MessageInput | MessageInput[],
    options: { signal?: AbortSignal } = {},
  ) {
    const context = await toPiContext(input);
    const message = assertSuccessful(
      await (await this.rawStream(context, options)).result(),
    );
    return fromPiMessages([message])[0] as AIMessage;
  }

  async stream(
    input: MessageInput | MessageInput[],
    options: { signal?: AbortSignal } = {},
  ) {
    const context = await toPiContext(input);
    const stream = await this.rawStream(context, options);
    return (async function* () {
      for await (const event of stream) {
        if (event.type === 'text_delta') yield new AIMessage(event.delta);
        if (event.type === 'error') assertSuccessful(event.error);
      }
    })();
  }

  withStructuredOutput<T>(
    schema: z.ZodType<T>,
    options: StructuredOptions = {},
  ) {
    return new PiStructuredRunnable(this, schema, options);
  }

  async *structuredStream<T>(
    input: MessageInput | MessageInput[],
    schema: z.ZodType<T>,
    options: StructuredOptions,
    onArguments?: (delta: string) => void,
  ): AsyncGenerator<T> {
    const context = await toPiContext(input);
    const { parseStreamingJson } =
      await import('@earendil-works/pi-ai/utils/json-parse');
    const name = options.name || 'structured_output';
    const parameters = z.toJSONSchema(schema) as Record<string, unknown>;
    delete parameters.$schema;
    const tool: Tool = {
      name,
      description: '返回符合指定 JSON Schema 的完整结构化结果',
      parameters: parameters as Tool['parameters'],
    };
    context.systemPrompt = [
      context.systemPrompt,
      `你必须调用 ${name} 工具返回结果，不要在工具之外解释。`,
    ]
      .filter(Boolean)
      .join('\n\n');
    context.tools = [tool];
    const stream = await this.rawStream(context, { toolChoice: 'auto' });
    let rawArguments = '';
    let rawText = '';
    let result: T | undefined;
    for await (const event of stream) {
      if (event.type === 'text_delta') rawText += event.delta;
      if (event.type === 'toolcall_delta') {
        rawArguments += event.delta;
        onArguments?.(event.delta);
        result = parseStreamingJson(rawArguments) as T;
        yield result;
      }
      if (event.type === 'toolcall_end') {
        result = event.toolCall.arguments as T;
      }
      if (event.type === 'error') assertSuccessful(event.error);
    }
    const final = result ?? parseJsonText(rawText);
    yield schema.parse(final);
  }
}

class PiStructuredRunnable<T> {
  constructor(
    private readonly model: PiChatModel,
    private readonly schema: z.ZodType<T>,
    private readonly options: StructuredOptions,
  ) {}

  async invoke(input: MessageInput | MessageInput[]) {
    let result: T | undefined;
    for await (const chunk of this.model.structuredStream(
      input,
      this.schema,
      this.options,
    )) {
      result = chunk;
    }
    return this.schema.parse(result);
  }

  stream(input: MessageInput | MessageInput[]) {
    return this.model.structuredStream(input, this.schema, this.options);
  }

  async *streamEvents(
    input: MessageInput | MessageInput[],
    _options?: { version: string },
  ) {
    let result: T | undefined;
    const argumentDeltas: string[] = [];
    for await (const chunk of this.model.structuredStream(
      input,
      this.schema,
      this.options,
      (args) => argumentDeltas.push(args),
    )) {
      while (argumentDeltas.length) {
        yield {
          event: 'on_chat_model_stream',
          data: {
            chunk: {
              text: '',
              tool_call_chunks: [{ args: argumentDeltas.shift() }],
            },
          },
        };
      }
      result = chunk;
    }
    yield {
      event: 'on_chain_end',
      data: { output: this.schema.parse(result) },
    };
  }
}

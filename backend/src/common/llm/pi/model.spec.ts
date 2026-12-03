import * as z from 'zod';
import { createChatModel } from '..';
import { HumanMessage, SystemMessage } from './messages';

const runtimeModel = {
  id: 'model-id',
  provider: 'openai',
  modelId: 'gpt-test',
  baseURL: 'https://example.com/v1',
  apiKey: 'secret',
  params: '{}',
};

const fakeStream = (events: any[], result?: any) => {
  const stream = (async function* () {
    for (const event of events) yield event;
  })();
  return Object.assign(stream, { result: jest.fn().mockResolvedValue(result) });
};

describe('PiChatModel compatibility', () => {
  it('converts configured context size from K to tokens', () => {
    const model = createChatModel({
      ...runtimeModel,
      params: JSON.stringify({ contextWindow: 10_000 }),
    });

    expect(model.definition.contextWindow).toBe(10_240_000);
  });

  it('invokes a model and converts the assistant response', async () => {
    const model = createChatModel(runtimeModel);
    const message = {
      role: 'assistant',
      content: [{ type: 'text', text: '你好' }],
      stopReason: 'stop',
    };
    const rawStream = jest
      .spyOn(model as any, 'rawStream')
      .mockReturnValue(fakeStream([], message));

    await expect(
      model.invoke([
        new SystemMessage('用中文回答'),
        new HumanMessage('打个招呼'),
      ]),
    ).resolves.toMatchObject({ type: 'ai', text: '你好' });
    expect(rawStream.mock.calls[0][0].systemPrompt).toBe('用中文回答');
  });

  it('streams text deltas as legacy AI messages', async () => {
    const model = createChatModel(runtimeModel);
    jest.spyOn(model as any, 'rawStream').mockReturnValue(
      fakeStream([
        { type: 'text_delta', delta: '你' },
        { type: 'text_delta', delta: '好' },
      ]),
    );

    const chunks = [];
    for await (const chunk of await model.stream('打个招呼'))
      chunks.push(chunk);
    expect(chunks.map((chunk) => chunk.text)).toEqual(['你', '好']);
  });

  it('supports structured output and legacy stream events', async () => {
    const model = createChatModel(runtimeModel);
    const schema = z.object({ title: z.string(), count: z.number() });
    jest.spyOn(model as any, 'rawStream').mockReturnValue(
      fakeStream([
        { type: 'toolcall_delta', delta: '{"title":"测试","count":1}' },
        {
          type: 'toolcall_end',
          toolCall: { arguments: { title: '测试', count: 1 } },
        },
      ]),
    );
    const runnable = model.withStructuredOutput(schema, {
      name: 'script_output',
    });

    const events = [];
    for await (const event of runnable.streamEvents('生成剧本', {
      version: 'v2',
    })) {
      events.push(event);
    }

    expect(events).toEqual([
      {
        event: 'on_chat_model_stream',
        data: {
          chunk: {
            text: '',
            tool_call_chunks: [{ args: '{"title":"测试","count":1}' }],
          },
        },
      },
      { event: 'on_chain_end', data: { output: { title: '测试', count: 1 } } },
    ]);
    expect((model as any).rawStream.mock.calls[0][0].tools[0].name).toBe(
      'script_output',
    );
  });

  it('passes model kwargs through Pi sampling params', () => {
    const model = createChatModel(runtimeModel, {
      modelKwargs: { reasoning_effort: 'none' },
    });
    expect(model.definition.samplingParams).toEqual({
      reasoning_effort: 'none',
    });
  });
});

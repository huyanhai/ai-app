import { EventEmitter } from 'node:events';
import { ModelPlatformService } from './model-platform.service';

const setup = () => {
  const models = {
    runtime: jest.fn(async () => ({
      modelId: 'upstream-model',
      baseURL: 'https://example.com/v1/',
      apiKey: 'secret',
    })),
  };
  const platform = {
    beginModelCall: jest.fn(() => 'call-id'),
    settleModelCall: jest.fn(),
  };
  const service = new ModelPlatformService(models as any, platform as any);
  const req = new EventEmitter() as any;
  const res = Object.assign(new EventEmitter(), {
    writableEnded: false,
    status: jest.fn().mockReturnThis(),
    setHeader: jest.fn(),
    send: jest.fn(),
  }) as any;
  return { service, models, platform, req, res };
};

describe('ModelPlatformService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('proxies Responses requests without Chat Completions stream options', async () => {
    const { service, platform, req, res } = setup();
    const payload = {
      id: 'resp_1',
      usage: { input_tokens: 3, output_tokens: 2 },
    };
    const upstream = new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(upstream);

    await service.responses(
      { model_key: 'model-id' } as any,
      { model: 'client-model', input: '你好', stream: false },
      req,
      res,
    );

    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.com/v1/responses',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      model: 'upstream-model',
      input: '你好',
      stream: false,
    });
    expect(platform.settleModelCall).toHaveBeenCalledWith(
      expect.anything(),
      'call-id',
      payload.usage,
    );
    expect(res.send).toHaveBeenCalledWith(JSON.stringify(payload));
  });

  it('reads token usage from Responses completion events', () => {
    const { service } = setup();
    const raw = [
      'data: {"type":"response.created","response":{"id":"resp_1"}}',
      'data: {"type":"response.completed","response":{"usage":{"input_tokens":8,"output_tokens":3}}}',
      '',
    ].join('\n');
    expect((service as any).streamUsage(raw)).toEqual({
      input_tokens: 8,
      output_tokens: 3,
    });
  });

  it('logs sanitized details when the upstream request fails before a response', async () => {
    const { service, platform, req, res } = setup();
    const error = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connection reset'), {
        code: 'ECONNRESET',
      }),
    });
    const logger = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => {});
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(error);

    await expect(
      service.chatCompletions(
        { run_id: 'run-1', model_key: 'model-1' } as any,
        { messages: [], stream: true },
        req,
        res,
      ),
    ).rejects.toBe(error);

    expect(logger).toHaveBeenCalledWith(
      expect.stringContaining('"cause_code":"ECONNRESET"'),
    );
    expect(logger).toHaveBeenCalledWith(
      expect.stringContaining('"run_id":"run-1"'),
    );
    expect(platform.settleModelCall).toHaveBeenCalledWith(
      expect.anything(),
      'call-id',
      {},
      'fetch failed',
    );
  });
});

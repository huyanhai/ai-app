import { AgentProxyService } from './agent-proxy.service';
import { AgentRuntimeService } from './agent-runtime.service';

describe('AgentProxyService', () => {
  const oldToken = process.env.AGENT_SERVICE_TOKEN;
  afterEach(() => {
    if (oldToken === undefined) delete process.env.AGENT_SERVICE_TOKEN;
    else process.env.AGENT_SERVICE_TOKEN = oldToken;
  });

  function setup(result = { statusCode: 200, headers: {}, rawPayload: Buffer.from('') }) {
    const runtime = { inject: jest.fn().mockResolvedValue(result) };
    const res = {
      status: jest.fn().mockReturnThis(), setHeader: jest.fn(),
      end: jest.fn(), json: jest.fn(), headersSent: false,
    };
    return { runtime, res, proxy: new AgentProxyService(runtime as unknown as AgentRuntimeService) };
  }

  it('dispatches session requests in process with trusted identity headers', async () => {
    process.env.AGENT_SERVICE_TOKEN = 's'.repeat(40);
    const { runtime, res, proxy } = setup();
    await proxy.forward({
      originalUrl: '/api/v1/canvas/canvas-uuid/agent/sessions?limit=20', method: 'POST',
      headers: {
        authorization: 'Bearer user', cookie: 'secret', host: 'external',
        'x-agent-service-token': 'forged', 'x-agent-user': '999', 'x-agent-role': 'admin',
        'content-type': 'application/json', 'content-length': '10',
      },
      body: { title: '新会话' },
    } as any, res as any);
    expect(runtime.inject).toHaveBeenCalledWith({
      url: '/canvas/canvas-uuid/agent/sessions?limit=20', method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-agent-service-token': 's'.repeat(40),
        'x-agent-user': '1', 'x-agent-role': '',
      },
      payload: JSON.stringify({ title: '新会话' }),
    });
  });

  it('maps the frontend prefix and preserves empty responses', async () => {
    const { runtime, res, proxy } = setup({ statusCode: 204, headers: {}, rawPayload: Buffer.alloc(0) });
    await proxy.forward({
      originalUrl: '/agent/canvas/canvas-uuid/agent/sessions', method: 'GET', headers: {},
    } as any, res as any);
    expect(runtime.inject.mock.calls[0][0].url).toBe('/canvas/canvas-uuid/agent/sessions');
    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.end).toHaveBeenCalledWith(Buffer.alloc(0));
  });

  it('preserves runtime validation errors and response headers', async () => {
    const body = Buffer.from('{"code":400,"msg":"invalid title"}');
    const { res, proxy } = setup({
      statusCode: 400, headers: { 'content-type': 'application/json', 'content-length': '40' }, rawPayload: body,
    });
    await proxy.forward({ url: '/canvas/id/agent/sessions', method: 'POST', headers: {}, body: {} } as any, res as any);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.setHeader).toHaveBeenCalledWith('content-type', 'application/json');
    expect(res.setHeader).not.toHaveBeenCalledWith('content-length', expect.anything());
    expect(res.end).toHaveBeenCalledWith(body);
  });

  it('returns 503 while the runtime is unavailable', async () => {
    const { runtime, res, proxy } = setup();
    runtime.inject.mockImplementation(() => { throw new Error('not ready'); });
    await proxy.forward({ url: '/agent/sessions', method: 'GET', headers: {} } as any, res as any);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ code: 503, msg: 'Agent 服务暂时不可用' });
  });
});

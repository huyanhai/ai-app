import { WebSocket } from 'ws';
import { AgentEventsGateway } from './agent-events.gateway';
import { encodeAgentId } from './id-codec';

describe('AgentEventsGateway', () => {
  it.each([
    ['7', encodeAgentId('7', 'test-key')],
    ['cmx37rd0s0000kd71nevvp2tp', 'cmx37rd0s0000kd71nevvp2tp'],
    ['0', ''],
  ])('publishes canvas %s only to its open matching channel', (rawCanvasId, canvasId) => {
    process.env.AGENT_ID_KEY = 'test-key';
    const gateway = new AgentEventsGateway();
    const channel = rawCanvasId === '0' ? '0' : canvasId;
    const matching = { readyState: WebSocket.OPEN, canvasId: channel, send: jest.fn() };
    const closed = { readyState: WebSocket.CLOSED, canvasId: channel, send: jest.fn() };
    const other = { readyState: WebSocket.OPEN, canvasId: 'other-canvas', send: jest.fn() };
    (gateway as any).wss = { clients: new Set([matching, closed, other]) };

    gateway.publish([{
      user_id: '1', session_id: '11', canvas_id: rawCanvasId, run_id: '0', seq: 2,
      type: 'message.done', data: { text: 'done' }, created_at: new Date().toISOString(),
    }]);

    expect(other.send).not.toHaveBeenCalled();
    expect(closed.send).not.toHaveBeenCalled();
    expect(matching.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(matching.send.mock.calls[0][0])).toMatchObject({
      session_id: encodeAgentId('11', 'test-key'), canvas_id: canvasId, run_id: null,
      seq: 2, type: 'message.done', data: { text: 'done' },
    });
  });
});

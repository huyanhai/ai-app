import { createDeepAgent } from './agent';

jest.mock('@earendil-works/pi-agent-core', () => {
  class Agent {
    static latest: Agent;
    state: any;
    finishPrompt?: () => void;

    prompt = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          this.finishPrompt = resolve;
        }),
    );
    abort = jest.fn(() => this.finishPrompt?.());
    subscribe = jest.fn();

    constructor(options: any) {
      this.state = { ...options.initialState, messages: [] };
      Agent.latest = this;
    }
  }

  return { Agent };
});

const model = { definition: {}, streamFn: jest.fn() } as any;

describe('PiAgentRunner', () => {
  it('keeps shell disabled by default while providing the scoped skill reader and aborting the run', async () => {
    const controller = new AbortController();
    const runner = createDeepAgent({
      model,
      skillIds: ['short-drama-develop'],
    });
    const run = await runner.streamEvents(
      { messages: 'read the skill' },
      { version: 'v3' },
      controller.signal,
    );
    const agent = (jest.requireMock('@earendil-works/pi-agent-core') as any)
      .Agent.latest;
    const names = agent.state.tools.map((item: any) => item.name);

    expect(names).toContain('read_skill');
    expect(names).not.toContain('shell');
    await expect(
      agent.state.tools.find((item: any) => item.name === 'read_skill').invoke({
        skill_id: 'short-drama-develop',
      }),
    ).resolves.toContain('短剧');

    controller.abort();
    await run.output;
    expect(agent.abort).toHaveBeenCalledTimes(1);
  });

  it('does not prompt when the request was aborted during runtime setup', async () => {
    const controller = new AbortController();
    controller.abort();
    const runner = createDeepAgent({ model });

    const run = await runner.run({ messages: 'do not send' }, controller.signal);
    const agent = (jest.requireMock('@earendil-works/pi-agent-core') as any)
      .Agent.latest;

    await expect(run.output).resolves.toEqual({ messages: [] });
    expect(agent.prompt).not.toHaveBeenCalled();
  });
});

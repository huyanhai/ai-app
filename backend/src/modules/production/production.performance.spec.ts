import { ProductionService } from './production.service';
import { ChunkStatus } from '@/common/utils/ai-stream-utils';
import { genVideo, queryVideoTask } from '@/common/llm/tools/gen-video';

jest.mock('@/common/llm/tools/gen-image', () => ({ genImage: jest.fn() }));
jest.mock('@/common/llm/tools/gen-scene-reference', () => ({
  genSceneReferenceImage: jest.fn(),
}));
jest.mock('@/common/llm/tools/gen-video', () => ({
  genVideo: jest.fn(),
  queryVideoTask: jest.fn(),
}));

function makeService(
  nodes: any[],
  edges: any[] = [],
  status = 'videos_running',
) {
  const project = {
    id: 'project',
    canvasId: 'canvas',
    status,
    plan: '{}',
    events: '[]',
    nodes: JSON.stringify(nodes),
    edges: JSON.stringify(edges),
  };
  const prisma = {
    productionProject: {
      findUnique: jest.fn(async () => ({ ...project })),
      update: jest.fn(async ({ data }) => Object.assign(project, data)),
    },
    canvasState: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
  const service = new ProductionService(
    prisma as any,
    {} as any,
    {
      runtime: jest.fn().mockResolvedValue({}),
    } as any,
    { extractLastFrame: jest.fn().mockResolvedValue('last-frame.png') } as any,
  );
  jest.spyOn(service as any, 'schedule').mockImplementation(() => undefined);
  return { service, project, prisma };
}

const video = (id: string) => ({
  id,
  type: 'videoNode',
  data: { draftText: id, config: {}, production: { kind: 'video' } },
});
const storyboard = {
  id: 'storyboard',
  type: 'imageNode',
  data: { status: ChunkStatus.SUCCESS, url: 'storyboard.png' },
};
const storyboardEdge = (id: string) => ({ source: storyboard.id, target: id });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('ProductionService source signatures', () => {
  it('hashes each upstream node once and keeps long continuity chains bounded', () => {
    const nodes = Array.from({ length: 100 }, (_, index) =>
      video(`video-${index}`),
    );
    const edges = nodes.slice(1).map((node, index) => ({
      source: nodes[index].id,
      target: node.id,
      data: { kind: 'continuity' },
    }));
    const { service } = makeService(nodes, edges);
    const hashing = jest.spyOn(service as any, 'hashSourceSignature');
    const hashOf = (service as any).sourceHashes(nodes, edges);
    const last = hashOf(nodes.at(-1)!.id);
    expect(last).toMatch(/^sha256:[0-9a-f]{64}$/);
    for (const node of nodes) expect(hashOf(node.id)).toHaveLength(71);
    expect(hashing).toHaveBeenCalledTimes(nodes.length);

    nodes[0].data.draftText = 'revised';
    expect(
      (service as any).sourceHash(nodes.at(-1)!.id, nodes, edges),
    ).not.toBe(last);
  });

  it('tracks continuity frames and user config while ignoring generated frame config', () => {
    const parent: any = video('parent');
    parent.data.production.lastFrameUrl = 'one.png';
    const child: any = video('child');
    const nodes = [parent, child];
    const edges = [
      { source: 'parent', target: 'child', data: { kind: 'continuity' } },
    ];
    const { service } = makeService(nodes, edges);
    const hash = () => (service as any).sourceHash('child', nodes, edges);
    const initial = hash();
    child.data.config.firstFrameUrl = 'generated.png';
    expect(hash()).toBe(initial);
    parent.data.production.lastFrameUrl = 'two.png';
    expect(hash()).not.toBe(initial);
    const changedFrame = hash();
    child.data.config.ratio = '9:16';
    expect(hash()).not.toBe(changedFrame);
  });

  it('migrates unchanged legacy JSON signatures without regenerating completed media', async () => {
    const parent: any = video('parent');
    parent.data.draftText = 'A "quoted" prompt with }: braces';
    parent.data.status = ChunkStatus.SUCCESS;
    parent.data.url = 'parent.mp4';
    parent.data.production.lastFrameUrl = 'https://host/last}:frame.png';
    parent.data.production.sourceHash = JSON.stringify({
      prompt: parent.data.draftText,
      config: {},
      incoming: [],
    });
    const child: any = video('child');
    child.data.status = ChunkStatus.SUCCESS;
    child.data.url = 'child.mp4';
    child.data.production.sourceHash = JSON.stringify({
      prompt: child.data.draftText,
      config: {},
      incoming: [
        `${parent.data.production.sourceHash}:${parent.data.production.lastFrameUrl}`,
      ],
    });
    const nodes = [parent, child];
    const edges = [
      { source: 'parent', target: 'child', data: { kind: 'continuity' } },
    ];
    const { service } = makeService(nodes, edges, 'videos_ready');
    const result = await service.confirm('project', { nodes, edges });
    for (const node of result.nodes) {
      expect(node.data.status).toBe(ChunkStatus.SUCCESS);
      expect(node.data.production.stale).not.toBe(true);
      expect(node.data.production.sourceHash).toBe(
        (service as any).sourceHash(node.id, nodes, edges),
      );
    }
    expect(parent.data.production.sourceHash).toMatch(/^\{/);

    const revised = result.nodes.map((node: any) => ({
      ...node,
      data: {
        ...node.data,
        ...(node.id === 'parent' ? { draftText: 'changed' } : {}),
      },
    }));
    const next = makeService(result.nodes, edges, 'videos_ready').service;
    const changed = await next.confirm('project', { nodes: revised, edges });
    expect(changed.nodes.every((node: any) => node.data.production.stale)).toBe(
      true,
    );
    expect(changed.nodes.every((node: any) => node.data.url)).toBe(true);
  });
});

describe('ProductionService video scheduling', () => {
  it('runs at most three independent videos concurrently', async () => {
    const videos = Array.from({ length: 6 }, (_, index) =>
      video(`video-${index}`),
    );
    const { service } = makeService(
      [storyboard, ...videos],
      videos.map((node) => storyboardEdge(node.id)),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let active = 0;
    let peak = 0;
    const started: string[] = [];
    jest
      .spyOn(service as any, 'generateVideo')
      .mockImplementation(async (_id, nodeId: string) => {
        started.push(nodeId);
        peak = Math.max(peak, ++active);
        await gate;
        active--;
      });
    const running = (service as any).run('project', ['video']);
    await tick();
    expect(started).toEqual(videos.slice(0, 3).map((node) => node.id));
    release();
    await running;
    expect(started).toHaveLength(6);
    expect(peak).toBe(3);
  });

  it('waits for previous video and tail frame even if the graph is not in dependency order', async () => {
    const previous = video('previous');
    const next: any = video('next');
    next.data.production.continuity = { previousVideoId: 'previous' };
    const independent = video('independent');
    const nodes = [storyboard, next, previous, independent];
    const edges = [
      ...[next, previous, independent].map((node) => storyboardEdge(node.id)),
      { source: 'previous', target: 'next', data: { kind: 'continuity' } },
    ];
    const { service } = makeService(nodes, edges);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    jest
      .spyOn(service as any, 'generateVideo')
      .mockImplementation(async (_id, nodeId: string) => {
        started.push(nodeId);
        if (nodeId === 'previous') {
          await gate;
          await (service as any).patchNode('project', nodeId, {
            status: ChunkStatus.SUCCESS,
            url: 'previous.mp4',
            production: { kind: 'video', lastFrameUrl: 'tail.png' },
          });
        }
      });
    const running = (service as any).run('project', ['video']);
    await tick();
    expect(started).toEqual(['previous', 'independent']);
    release();
    await running;
    expect(started).toEqual(['previous', 'independent', 'next']);
  });

  it('does not block independent videos when an upstream video fails', async () => {
    const nodes = [
      storyboard,
      video('previous'),
      video('next'),
      video('independent'),
    ];
    const edges = [
      ...nodes.slice(1).map((node) => storyboardEdge(node.id)),
      { source: 'previous', target: 'next', data: { kind: 'continuity' } },
    ];
    const { service, project } = makeService(nodes, edges);
    const generate = jest
      .spyOn(service as any, 'generateVideo')
      .mockImplementation(async (_id, nodeId) => {
        if (nodeId === 'previous') throw new Error('provider failed');
      });
    await (service as any).run('project', ['video']);
    expect(generate).toHaveBeenCalledWith('project', 'independent');
    expect(generate).not.toHaveBeenCalledWith('project', 'next');
    expect(
      JSON.parse(project.nodes).find((node: any) => node.id === 'next').data
        .status,
    ).toBe(ChunkStatus.FAILED);
    expect(project.status).toBe('videos_review');
  });

  it('stops launching queued videos when paused', async () => {
    const nodes = [storyboard, ...['one', 'two', 'three', 'four'].map(video)];
    const { service, project } = makeService(nodes);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const generate = jest
      .spyOn(service as any, 'generateVideo')
      .mockImplementation(async () => gate);
    const running = (service as any).run('project', ['video']);
    await tick();
    project.status = 'videos_paused';
    release();
    await running;
    expect(generate).toHaveBeenCalledTimes(3);
    expect(project.status).toBe('videos_paused');
  });

  it('runs only the selected independent video during manual retry', async () => {
    const { service } = makeService([video('one'), video('two')]);
    const generate = jest
      .spyOn(service as any, 'generateVideo')
      .mockResolvedValue(undefined);
    await (service as any).run('project', ['video'], 'two');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith('project', 'two');
  });
});

describe('ProductionService video polling deadlines', () => {
  afterEach(() => jest.useRealTimers());

  it.each(['running', 'hung query'])(
    'queries immediately and bounds a %s task',
    async (scenario) => {
      jest.useFakeTimers();
      const node: any = video('video');
      node.data.production.taskId = 'existing-provider-task';
      const { service } = makeService(
        [storyboard, node],
        [storyboardEdge('video')],
      );
      (queryVideoTask as jest.Mock)
        .mockReset()
        .mockImplementation(() =>
          scenario === 'running'
            ? Promise.resolve({ output: { task_status: 'RUNNING' } })
            : new Promise(() => {}),
        );
      (genVideo as jest.Mock).mockClear();
      const generating = (service as any).generateVideo('project', 'video');
      const timedOut = expect(generating).rejects.toThrow('视频生成等待超时');
      await jest.advanceTimersByTimeAsync(0);
      expect(queryVideoTask).toHaveBeenCalledTimes(1);
      expect(genVideo).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(30 * 60_000);
      await timedOut;
      expect(jest.getTimerCount()).toBe(0);
    },
  );
});

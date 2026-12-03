import { ChunkStatus } from '@/common/utils/ai-stream-utils';
import { GenerationService } from './generation.service';

const record = {
  id: 'job-1',
  source: 'standalone',
  workspaceId: 'workspace-1',
  kind: 'image',
  prompt: '一只猫',
  modelId: 'model-1',
  modelName: 'Image Model',
  config: JSON.stringify({ ratio: '1:1', count: 2 }),
  referenceUrl: null,
  status: 'pending',
  urls: '[]',
  error: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe('GenerationService', () => {
  it('lists only standalone jobs with parsed config and urls', async () => {
    const prisma = { generationJob: { findMany: jest.fn().mockResolvedValue([record]) } };
    const service = new GenerationService(prisma as any, {} as any);

    await expect(service.list()).resolves.toEqual([{
      ...record,
      config: { ratio: '1:1', count: 2 },
      urls: [],
    }]);
    expect(prisma.generationJob.findMany).toHaveBeenCalledWith({
      where: { source: 'standalone' },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  });

  it.each([undefined, 'canvas', 'legacy'])('creates standalone jobs regardless of input source %s', async (source) => {
    const create = jest.fn().mockResolvedValue(record);
    const transaction = {
      generationJob: { create },
      generationWorkspace: { create: jest.fn().mockResolvedValue({ id: record.workspaceId }) },
    };
    const service = new GenerationService({
      $transaction: jest.fn((callback) => callback(transaction)),
    } as any, {} as any);

    await service.create({
      kind: 'image',
      prompt: ' 一只猫 ',
      modelId: record.modelId,
      modelName: record.modelName,
      config: { ratio: '1:1', count: 2 },
      source,
    } as any);

    expect(create).toHaveBeenCalledWith({
      data: {
        source: 'standalone',
        workspaceId: record.workspaceId,
        kind: 'image',
        prompt: '一只猫',
        modelId: record.modelId,
        modelName: record.modelName,
        config: record.config,
      },
    });
    expect(transaction.generationWorkspace.create).toHaveBeenCalledWith({ data: { title: '一只猫' } });
  });

  it('appends a new job to the supplied workspace and updates its activity time', async () => {
    const transaction = {
      generationJob: { create: jest.fn().mockResolvedValue(record) },
      generationWorkspace: {
        findUnique: jest.fn().mockResolvedValue({ id: record.workspaceId }),
        create: jest.fn(),
        update: jest.fn(),
      },
    };
    const service = new GenerationService({ $transaction: jest.fn((callback) => callback(transaction)) } as any, {} as any);

    const created = await service.create({
      workspaceId: record.workspaceId, kind: 'image', prompt: '一只猫',
      modelId: record.modelId, modelName: record.modelName, config: {},
    });

    expect(created.workspaceId).toBe(record.workspaceId);
    expect(transaction.generationWorkspace.create).not.toHaveBeenCalled();
    expect(transaction.generationJob.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ workspaceId: record.workspaceId }),
    }));
    expect(transaction.generationWorkspace.update).toHaveBeenCalledWith({
      where: { id: record.workspaceId }, data: { updatedAt: expect.any(Date) },
    });
  });

  it('rejects an unknown workspace instead of creating an unrelated conversation', async () => {
    const transaction = {
      generationWorkspace: { findUnique: jest.fn().mockResolvedValue(null) },
      generationJob: { create: jest.fn() },
    };
    const service = new GenerationService({ $transaction: jest.fn((callback) => callback(transaction)) } as any, {} as any);

    await expect(service.create({
      workspaceId: 'missing', kind: 'image', prompt: '一只猫',
      modelId: record.modelId, modelName: record.modelName, config: {},
    })).rejects.toMatchObject({ status: 404 });
    expect(transaction.generationJob.create).not.toHaveBeenCalled();
  });

  it('loads the complete history of only the requested workspace', async () => {
    const prisma = {
      generationWorkspace: { findUnique: jest.fn().mockResolvedValue({ id: record.workspaceId }) },
      generationJob: { findMany: jest.fn().mockResolvedValue([record]) },
    };
    const service = new GenerationService(prisma as any, {} as any);

    await expect(service.list(record.workspaceId)).resolves.toHaveLength(1);
    expect(prisma.generationJob.findMany).toHaveBeenCalledWith({
      where: { source: 'standalone', workspaceId: record.workspaceId },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('returns a not-found error when opening a missing workspace', async () => {
    const prisma = {
      generationWorkspace: { findUnique: jest.fn().mockResolvedValue(null) },
      generationJob: { findMany: jest.fn() },
    };
    const service = new GenerationService(prisma as any, {} as any);

    await expect(service.list('missing')).rejects.toMatchObject({ status: 404 });
    expect(prisma.generationJob.findMany).not.toHaveBeenCalled();
  });

  it.each(['', '   ', 'x'.repeat(81), ['workspace-1']])('rejects invalid workspace identifiers', async (workspaceId) => {
    const service = new GenerationService({} as any, {} as any);
    await expect(service.list(workspaceId as string)).rejects.toMatchObject({ status: 400 });
  });

  it('returns persisted conversation summaries with a preview and job count', async () => {
    const workspace = { id: record.workspaceId, title: '一只猫', createdAt: record.createdAt, updatedAt: record.updatedAt };
    const prisma = { generationWorkspace: { findMany: jest.fn().mockResolvedValue([
      { ...workspace, _count: { jobs: 2 }, jobs: [{ ...record, urls: '["/cat.png"]' }] },
      { ...workspace, id: 'workspace-empty', _count: { jobs: 1 }, jobs: [] },
    ]) } };
    const service = new GenerationService(prisma as any, {} as any);

    await expect(service.listWorkspaces()).resolves.toEqual([
      { ...workspace, jobCount: 2, previewUrl: '/cat.png', previewKind: 'image' },
      { ...workspace, id: 'workspace-empty', jobCount: 1, previewUrl: undefined, previewKind: undefined },
    ]);
  });

  it('persists every generated image url', async () => {
    const update = jest.fn().mockResolvedValue(record);
    const prisma = {
      generationJob: {
        findUnique: jest.fn().mockResolvedValue(record),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update,
      },
    };
    const pipeline = {
      image: jest.fn().mockImplementation(async function* () {
        yield {
          type: 'msg_chunk',
          content: {
            status: ChunkStatus.SUCCESS,
            url: '/first.png',
            urls: ['/first.png', '/second.png'],
          },
        };
        yield { type: 'msg_end' };
      }),
    };
    const service = new GenerationService(prisma as any, pipeline as any);

    for await (const _event of service.run(record.id)) {
    }

    expect(update).toHaveBeenLastCalledWith({
      where: { id: record.id },
      data: {
        status: 'succeeded',
        error: null,
        urls: JSON.stringify(['/first.png', '/second.png']),
        updatedAt: expect.any(Date),
      },
    });
  });

  it('marks the record as failed when generation returns an error', async () => {
    const update = jest.fn().mockResolvedValue(record);
    const prisma = {
      generationJob: {
        findUnique: jest.fn().mockResolvedValue(record),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update,
      },
    };
    const pipeline = {
      image: jest.fn().mockImplementation(async function* () {
        yield { type: 'msg_error', error: 'model failed' };
      }),
    };
    const service = new GenerationService(prisma as any, pipeline as any);

    for await (const _event of service.run(record.id)) {
    }

    expect(update).toHaveBeenLastCalledWith({
      where: { id: record.id },
      data: {
        status: 'failed',
        error: 'model failed',
        urls: '[]',
        updatedAt: expect.any(Date),
      },
    });
  });

  it.each(['sequence', 'shot'] as const)('passes %s previz scope and reference images to the pipeline', async (previzScope) => {
    const referencedRecord = {
      ...record,
      referenceUrl: '/character.png',
      config: JSON.stringify({
        ratio: '16:9',
        previzScope,
        referenceUrls: ['/character.png', 'https://cdn/scene.png'],
      }),
    };
    const prisma = {
      generationJob: {
        findUnique: jest.fn().mockResolvedValue(referencedRecord),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue(referencedRecord),
      },
    };
    const pipeline = {
      image: jest.fn().mockImplementation(async function* () {
        yield { type: 'msg_end' };
      }),
    };
    const service = new GenerationService(prisma as any, pipeline as any);

    for await (const _event of service.run(record.id)) {
    }

    expect(pipeline.image).toHaveBeenCalledWith(expect.objectContaining({
      message: [
        { type: 'image_url', image_url: 'http://127.0.0.1:3000/character.png' },
        { type: 'image_url', image_url: 'https://cdn/scene.png' },
        { type: 'text', text: '一只猫' },
      ],
      config: { ratio: '16:9', edit: true, previzScope },
    }));
  });

  it('lets only one concurrent request claim and execute a pending job', async () => {
    let claimed = false;
    const prisma = {
      generationJob: {
        findUnique: jest.fn().mockResolvedValue(record),
        updateMany: jest.fn(async () => {
          if (claimed) return { count: 0 };
          claimed = true;
          return { count: 1 };
        }),
        update: jest.fn().mockResolvedValue(record),
      },
    };
    const pipeline = {
      image: jest.fn(async function* () {
        yield { type: 'msg_chunk', content: { status: ChunkStatus.SUCCESS, url: '/once.png' } };
      }),
    };
    const service = new GenerationService(prisma as any, pipeline as any);
    const consume = async () => { for await (const _event of service.run(record.id)) {} };

    const results = await Promise.allSettled([consume(), consume()]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason.getStatus()).toBe(409);
    expect(pipeline.image).toHaveBeenCalledTimes(1);
    expect(prisma.generationJob.updateMany).toHaveBeenCalledWith({
      where: { id: record.id, status: record.status, updatedAt: record.updatedAt },
      data: { status: 'running', error: null, urls: '[]', updatedAt: expect.any(Date) },
    });
  });

  it('replays a completed job without claiming it or calling the model again', async () => {
    const prisma = {
      generationJob: {
        findUnique: jest.fn().mockResolvedValue({ ...record, status: 'succeeded', urls: '["/saved.png"]' }),
        updateMany: jest.fn(),
      },
    };
    const pipeline = { image: jest.fn() };
    const service = new GenerationService(prisma as any, pipeline as any);
    const events = [];
    for await (const event of service.run(record.id)) events.push(event);

    expect(events).toContainEqual({ type: 'msg_chunk', content: { status: ChunkStatus.SUCCESS, url: '/saved.png', urls: ['/saved.png'] } });
    expect(prisma.generationJob.updateMany).not.toHaveBeenCalled();
    expect(pipeline.image).not.toHaveBeenCalled();
  });

  it.each(['pending', 'failed'])('rejects a stale %s claim even when another attempt fails in the same millisecond', async (status) => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
    let state = { ...record, status, updatedAt: new Date(1000) };
    let releaseSecond!: () => void;
    const secondClaim = new Promise<void>((resolve) => { releaseSecond = resolve; });
    let claims = 0;
    const prisma = {
      generationJob: {
        findUnique: jest.fn(async () => ({ ...state })),
        updateMany: jest.fn(async ({ where, data }) => {
          if (++claims === 2) await secondClaim;
          const matchesStatus = typeof where.status === 'string'
            ? state.status === where.status : where.status.in.includes(state.status);
          if (!matchesStatus || (where.updatedAt && state.updatedAt.getTime() !== where.updatedAt.getTime()))
            return { count: 0 };
          state = { ...state, ...data, updatedAt: data.updatedAt ?? new Date(Date.now()) };
          return { count: 1 };
        }),
        update: jest.fn(async ({ data }) => {
          state = { ...state, ...data, updatedAt: data.updatedAt ?? new Date(Date.now()) };
          return state;
        }),
      },
    };
    const pipeline = {
      image: jest.fn(async function* () { yield { type: 'msg_error', error: 'fails immediately' }; }),
    };
    const service = new GenerationService(prisma as any, pipeline as any);
    const consume = async () => { for await (const _event of service.run(record.id)) {} };
    try {
      const first = consume();
      const second = consume().then(() => undefined, (error) => error);
      await first;
      releaseSecond();
      const conflict = await second;

      expect(conflict?.getStatus()).toBe(409);
      expect(pipeline.image).toHaveBeenCalledTimes(1);
      await consume();
      expect(pipeline.image).toHaveBeenCalledTimes(2);
      expect(state.status).toBe('failed');
    } finally {
      releaseSecond();
      now.mockRestore();
    }
  });
});

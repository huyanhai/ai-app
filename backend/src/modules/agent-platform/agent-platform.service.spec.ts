import { BadRequestException } from '@nestjs/common';
import { ChunkStatus } from '@/common/utils/ai-stream-utils';
import { AgentPlatformService } from './agent-platform.service';
import { RunContext, decodeRunContext } from './platform.types';

const rc: RunContext = {
  run_id: 'run-cuid', user_id: '1', session_id: 'session-uuid', canvas_id: 'canvas-uuid', model_key: 'text-model',
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

const setup = () => {
  const node = {
    id: 'image-node', type: 'imageNode', position: { x: 0, y: 0 },
    data: { title: '关键帧', text: '雨夜街道', url: '', config: { model: 'image-model', count: 1 } },
  };
  const canvas = {
    getState: jest.fn(async () => ({
      revision: 3, nodes: [node], edges: [{ id: 'edge-1', source: 'image-node', target: 'video-node' }],
    })),
    applyOps: jest.fn(async () => ({ success: true, revision: 4, changed: 1 })),
    arrange: jest.fn(async () => ({ success: true, revision: 4, changed: 1 })),
    deleteNodes: jest.fn(async () => ({ success: true, revision: 4, changed: 1 })),
  };
  const models = {
    list: jest.fn(async () => [{
      id: 'text-model', name: '文本模型', category: 'text', enabled: true,
      description: '', params: { supportVision: true, contextWindow: 64, maxTokens: 4096 },
    }]),
    runtime: jest.fn(async (id: string, category: string) => ({
      id: category === 'text' ? 'text-model' : 'image-model', name: category === 'text' ? '文本模型' : '图片模型',
      modelId: 'upstream-model', baseURL: 'http://model', apiKey: 'secret',
      params: JSON.stringify({ supportVision: true, contextWindow: 64, maxTokens: 4096 }),
    })),
  };
  const generation = {
    create: jest.fn(async (input) => ({ id: 'job-cuid', ...input, status: 'pending', urls: [] })),
    get: jest.fn(async () => ({ id: 'job-cuid', kind: 'image', status: 'succeeded', urls: ['https://cdn/image.png'], modelName: '图片模型' })),
    run: jest.fn(async function* () { yield { type: 'done' }; }),
  };
  const prisma: any = {
    generationRecord: { findUnique: jest.fn(), createMany: jest.fn(async () => ({ count: 1 })) },
    agentMessage: { findMany: jest.fn() },
    canvasState: { findUnique: jest.fn(), update: jest.fn(async () => ({})) },
  };
  prisma.$transaction = jest.fn(async (callback) => callback(prisma));
  const runtime = { taskSettled: jest.fn(async () => {}), canUseStageTools: jest.fn(() => true) };
  const stageSettings = { environment: '影棚', backgroundColor: '#111111', groundColor: '#242424', showGround: true, groundOpacity: 50, exposure: 1, showGrid: true, mainLight: { color: '#ffffff', intensity: 3 }, fillLight: { color: '#ffffff', intensity: 2 }, rimLight: { color: '#ffffff', intensity: 1 } };
  const stageCamera = { id: 'camera-1', type: 'camera', name: '机位', position: [0, 2, 5], rotation: [0, 0, 0], scale: [1, 1, 1], locked: false };
  const stageSnapshot = { version: 2, mode: 'static', settings: stageSettings, objects: [stageCamera], staticScene: { settings: stageSettings, objects: [stageCamera] }, dynamicScene: { settings: stageSettings, objects: [{ ...stageCamera, id: 'dynamic-camera' }] }, shots: [], captures: [{ id: 'capture', image: 'data:image/png;base64,AAAA', name: '截图', duration: 3 }], duration: 10, frameRate: 30, preview: 'data:image/png;base64,AAAA' };
  const stages = {
    load: jest.fn(async () => ({ snapshot: stageSnapshot, revision: 7 })),
    save: jest.fn(async (_canvasId, _nodeId, snapshot, revision) => ({ snapshot, revision: revision + 1 })),
    listAssets: jest.fn(async () => [{ id: 'model-asset', name: '模型', type: 'prop', format: 'glb', url: '/stage/assets/model-asset/content' }]),
  };
  const service = new AgentPlatformService(
    prisma as any,
    models as any,
    canvas as any,
    { get: jest.fn(async () => ({ nodes: [], edges: [] })) } as any,
    {} as any,
    {} as any,
    { get: jest.fn(async () => null) } as any,
    { names: jest.fn(async () => new Set(['short-drama-develop'])) } as any,
    generation as any,
    runtime as any,
    stages as any,
  );
  return { service, canvas, models, generation, prisma, node, runtime, stages, stageSnapshot };
};

describe('AgentPlatformService', () => {
  it('decodes UUID/cuid run contexts without numeric ID parsing', () => {
    const header = Buffer.from(JSON.stringify(rc)).toString('base64url');
    expect(decodeRunContext(header)).toEqual(rc);
    expect(() => decodeRunContext(Buffer.from('{}').toString('base64url'))).toThrow(BadRequestException);
  });

  it('prepares the real model, tools and canvas first message', async () => {
    const { service } = setup();
    const result = await service.prepare(rc, { message: '创建镜头', max_steps: 12 });
    expect(result.model).toEqual({ name: '文本模型', api: 'chat', context_window: 65536, max_tokens: 4096, vision: true });
    expect(result.system_prompt).toContain('提示词必须使用中文');
    expect(result.system_prompt).toContain('每段通常持续2-4秒');
    expect(result.system_prompt).toContain('不得按每秒一段机械拆分');
    expect(result.system_prompt).toContain('用“@+资产真实名称”逐一引用本镜角色和场景');
    expect(result.system_prompt).toContain('每个时间段必须单独一行');
    expect(result.system_prompt).toContain('全篇多格草稿→分镜多格草稿');
    expect(result.first_message).toContain('canvas-uuid');
    expect(result.first_message).toContain('最多 12 步');
    expect(result.tools.map((tool) => tool.name)).toContain('canvas_apply_ops');
    expect(result.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['stage_get_state', 'stage_search_motions', 'stage_apply_ops']));
    const stageWrite = result.tools.find((tool) => tool.name === 'stage_apply_ops')!.parameters as any;
    expect(stageWrite.properties.activate.type).toBe('boolean');
    const stageObject = stageWrite.properties.operations.items.properties.object.properties;
    expect(stageObject.cameraMotions.items.required).toContain('duration');
    expect(stageObject.cameraKeyframes.properties.position.items.properties.motionId.type).toBe('string');
    expect(stageObject.pose.required).toContain('rotations');
    expect(result.system_prompt).toContain('mode=dynamic、activate=true');
  });

  it('keeps director-stage scope in system context instead of appending it to the user message', async () => {
    const { service } = setup();
    const stage = { ...rc, stage_node_id: 'stage-node' };
    expect(decodeRunContext(Buffer.from(JSON.stringify(stage)).toString('base64url'))).toEqual(stage);
    for (const stage_node_id of ['', 123, 'a'.repeat(129)]) {
      expect(() => decodeRunContext(Buffer.from(JSON.stringify({ ...rc, stage_node_id })).toString('base64url'))).toThrow(BadRequestException);
    }
    const message = '让角色向前走';
    const result = await service.prepare(stage, { message });
    expect(result.system_prompt).toContain('"nodeId":"stage-node"');
    expect(result.system_prompt).toContain('当前任务范围：编辑该三维导演台，保留未涉及的场景内容。');
    expect(result.first_message).toMatch(new RegExp(`^${message}\\n\\n<画布上下文>`));
    expect(result.first_message).not.toContain('@[导演台]');
    expect(result.first_message).not.toContain('当前任务范围');
    const restored = await service.prepare(stage, {});
    expect(restored.system_prompt).toContain('"nodeId":"stage-node"');
    expect(restored.first_message).toBeUndefined();
    expect((await service.prepare(rc, {})).system_prompt).not.toContain('<导演台上下文>');
  });

  it('reads the referenced director scene without embedding saved captures in model context', async () => {
    const { service, stages, models } = setup();
    const result = await service.tool(rc, 'stage_get_state', { args: { nodeId: 'stage-node', mode: 'dynamic' } }) as any;
    expect(result.is_error).toBe(false);
    expect(stages.load).toHaveBeenCalledWith(rc.canvas_id, 'stage-node');
    expect(result.data).toMatchObject({ nodeId: 'stage-node', revision: 7, activeMode: 'static', mode: 'dynamic', objects: [{ id: 'dynamic-camera' }], captureCount: 1 });
    expect(result.data.assets).toHaveLength(1);
    expect(result.data.motionLibrary).toMatchObject({ presetCount: 6, importedCount: 0, searchTool: 'stage_search_motions' });
    expect(result.content).not.toContain('data:image');
    expect(models.runtime).not.toHaveBeenCalled();
  });

  it('searches the director action presets and binds a returned running animation without requiring an upload', async () => {
    const { service, stages } = setup();
    const search = await service.tool(rc, 'stage_search_motions', { args: { nodeId: 'stage-node', query: '沿路径跑步' } }) as any;
    expect(search.is_error).toBe(false);
    expect(stages.load).toHaveBeenCalledWith(rc.canvas_id, 'stage-node');
    expect(stages.listAssets).toHaveBeenCalledWith('motion');
    const motion = search.data.items[0];
    expect(motion).toMatchObject({ name: '沿路径跑步', source: 'preset' });
    const result = await service.tool(rc, 'stage_apply_ops', { args: {
      nodeId: 'stage-node', mode: 'dynamic', expectedRevision: 7,
      operations: [{ op: 'upsert_object', object: { id: 'runner', type: 'character', name: '男性 · 标准', position: [0, 0, 0], actions: [{ id: 'run-1', name: motion.name, kind: motion.kind, start: 0, duration: motion.duration, motionAssetId: motion.motionAssetId, motionUrl: motion.motionUrl }] } }],
    } }) as any;
    expect(result.is_error).toBe(false);
    const runner = stages.save.mock.calls[0][2].dynamicScene.objects.find((object: any) => object.id === 'runner');
    expect(runner.actions[0]).toMatchObject({ motionAssetId: motion.id, motionUrl: `/api/motions/${motion.id}` });
  });

  it('rejects motion searches for inaccessible stages and invalid pagination', async () => {
    const { service, stages } = setup();
    stages.load.mockRejectedValueOnce(new Error('画布中的导演台不存在'));
    const missing = await service.tool(rc, 'stage_search_motions', { args: { nodeId: 'missing' } }) as any;
    expect(missing.is_error).toBe(true);
    const invalid = await service.tool(rc, 'stage_search_motions', { args: { nodeId: 'stage-node', limit: 5000 } }) as any;
    expect(invalid.is_error).toBe(true);
  });

  it('applies director edits with a scene revision and preserves the other mode and captures', async () => {
    const { service, stages, stageSnapshot } = setup();
    const result = await service.tool(rc, 'stage_apply_ops', { args: { nodeId: 'stage-node', mode: 'dynamic', expectedRevision: 7, operations: [{ op: 'upsert_object', object: { id: 'dynamic-camera', position: [1, 2, 3] } }] } }) as any;
    expect(result.is_error).toBe(false);
    expect(result.data).toMatchObject({ revision: 8, changes: 1, mode: 'dynamic', activeMode: 'static' });
    expect(stages.save).toHaveBeenCalledWith(rc.canvas_id, 'stage-node', expect.objectContaining({ staticScene: stageSnapshot.staticScene, captures: stageSnapshot.captures }), 7, 'Agent 修改场景');
    expect(stages.save.mock.calls[0][2].dynamicScene.objects[0].position).toEqual([1, 2, 3]);
  });

  it('creates a playable camera motion in the dynamic scene and activates its timeline while preserving the static scene', async () => {
    const { service, stages, stageSnapshot } = setup();
    const motion = { id: 'orbit-1', name: '环绕角色', start: 0, duration: 10 };
    const pose = { name: '坐姿', rotations: { hips: [0.2, 0, 0] } };
    const result = await service.tool(rc, 'stage_apply_ops', { args: {
      nodeId: 'stage-node', mode: 'dynamic', activate: true, expectedRevision: 7,
      operations: [
        { op: 'upsert_object', object: { id: 'dynamic-camera', cameraMotions: [motion], cameraKeyframes: { position: [
          { time: 0, value: [0, 1.6, 3.5], motionId: motion.id },
          { time: 5, value: [0, 1.6, -3.5], motionId: motion.id },
          { time: 10, value: [0, 1.6, 3.5], motionId: motion.id },
        ] } } },
        { op: 'upsert_object', object: { id: 'seated-person', type: 'character', name: '男性 · 标准', position: [0, 0, 0], pose } },
      ],
    } }) as any;
    expect(result.is_error).toBe(false);
    expect(result.data).toMatchObject({ mode: 'dynamic', activeMode: 'dynamic', revision: 8 });
    const saved = stages.save.mock.calls[0][2];
    expect(saved.mode).toBe('dynamic');
    expect(saved.objects).toEqual(saved.dynamicScene.objects);
    expect(saved.activeCameraId).toBe('dynamic-camera');
    expect(saved.staticScene).toEqual(stageSnapshot.staticScene);
    expect(saved.captures).toEqual(stageSnapshot.captures);
    expect(saved.objects[0].cameraMotions).toEqual([motion]);
    expect(saved.objects[1].pose).toEqual(pose);
  });

  it('returns a recoverable error instead of reporting unplayable static animation as success', async () => {
    const { service, stages } = setup();
    const result = await service.tool(rc, 'stage_apply_ops', { args: {
      nodeId: 'stage-node', expectedRevision: 7,
      operations: [{ op: 'upsert_object', object: { id: 'camera-1', cameraKeyframes: { position: [{ time: 0, value: [0, 1.6, 4] }] } } }],
    } }) as any;
    expect(result.is_error).toBe(true);
    expect(result.content).toContain('dynamic');
    expect(result.content).toContain('activate');
    expect(stages.save).not.toHaveBeenCalled();
  });

  it('rejects stale director writes and invalid scene operations without saving', async () => {
    const { service, stages } = setup();
    const stale = await service.tool(rc, 'stage_apply_ops', { args: { nodeId: 'stage-node', expectedRevision: 6, operations: [{ op: 'delete_object', id: 'camera-1' }] } }) as any;
    expect(stale.is_error).toBe(true);
    expect(stale.content).toContain('重新读取');
    expect(stale.tool_end.error_message).toBe(stale.content);
    const invalid = await service.tool(rc, 'stage_apply_ops', { args: { nodeId: 'stage-node', expectedRevision: 7, operations: [{ op: 'upsert_object', object: { id: 'camera-1', opacity: 200 } }] } }) as any;
    expect(invalid.is_error).toBe(true);
    expect(stages.save).not.toHaveBeenCalled();
  });

  it('drains every accepted director save before ending a stopped run and fences new tools', async () => {
    const { service, runtime, stages } = setup();
    const started = [deferred(), deferred()];
    const saved = [deferred(), deferred()];
    let nextSave = 0;
    stages.save.mockImplementation(async (_canvasId, _nodeId, snapshot, revision) => {
      const index = nextSave++;
      started[index].resolve();
      await saved[index].promise;
      return { snapshot, revision: revision + 1 };
    });
    const body = { args: { nodeId: 'stage-node', expectedRevision: 7, operations: [{ op: 'upsert_object', object: { id: 'camera-1', position: [1, 2, 3] } }] } };
    const first = service.tool(rc, 'stage_apply_ops', body, 'first');
    const second = service.tool(rc, 'stage_apply_ops', body, 'second');
    await Promise.all(started.map((gate) => gate.promise));
    runtime.canUseStageTools.mockReturnValue(false);
    let ended = false;
    const ending = service.endRun(rc).then(() => { ended = true; });
    for (const name of ['stage_get_state', 'stage_search_motions', 'stage_apply_ops']) {
      expect(await service.tool(rc, name, body)).toMatchObject({ is_error: true });
    }
    expect(stages.load).toHaveBeenCalledTimes(2);
    expect(stages.save).toHaveBeenCalledTimes(2);
    expect(ended).toBe(false);
    saved[0].resolve();
    await first;
    expect(ended).toBe(false);
    saved[1].resolve();
    await Promise.all([second, ending]);
    expect(ended).toBe(true);
    expect(await service.tool(rc, 'stage_apply_ops', body, 'first')).toMatchObject({ is_error: true });
    expect(stages.save).toHaveBeenCalledTimes(2);
  });

  it('releases director tool state after a failed save and permits the same run after resume', async () => {
    const { service, runtime, stages } = setup();
    const started = deferred();
    const settled = deferred();
    stages.save.mockImplementationOnce(async () => {
      started.resolve();
      await settled.promise;
      throw new Error('save failed');
    });
    const body = { args: { nodeId: 'stage-node', expectedRevision: 7, operations: [{ op: 'upsert_object', object: { id: 'camera-1', position: [1, 2, 3] } }] } };
    const saving = service.tool(rc, 'stage_apply_ops', body, 'same-call');
    await started.promise;
    runtime.canUseStageTools.mockReturnValue(false);
    const ending = service.endRun(rc);
    settled.resolve();
    expect(await saving).toMatchObject({ is_error: true, content: 'save failed' });
    await ending;
    expect(await service.tool(rc, 'stage_apply_ops', body, 'same-call')).toMatchObject({ is_error: true });
    runtime.canUseStageTools.mockReturnValue(true);
    expect(await service.tool(rc, 'stage_apply_ops', body, 'same-call')).toMatchObject({ is_error: false });
    expect(stages.save).toHaveBeenCalledTimes(2);
  });

  it('passes the Responses protocol to the agent runtime', async () => {
    const { service, models } = setup();
    models.runtime.mockResolvedValueOnce({
      ...await models.runtime('text-model', 'text'),
      params: JSON.stringify({ api: 'responses', supportVision: true }),
    });
    const result = await service.prepare(rc, {});
    expect(result.model.api).toBe('responses');
  });

  it('converts the model settings context size from K to tokens', async () => {
    const { service, models } = setup();
    const [model] = await models.list();
    for (const [contextWindow, expectedTokens] of [
      [128, 131072],
      [1024, 1048576],
      [10000, 10240000],
    ]) {
      models.list.mockResolvedValueOnce([
        { ...model, params: { ...model.params, contextWindow } },
      ]);
      expect((await service.models())[0].context_window).toBe(expectedTokens);
    }
  });

  it('passes the converted context size into the agent runtime configuration', async () => {
    const { service, models } = setup();
    const runtime = await models.runtime('text-model', 'text');
    models.runtime.mockResolvedValueOnce({
      ...runtime,
      params: JSON.stringify({ contextWindow: 10000, maxTokens: 40960 }),
    });

    const result = await service.prepare(rc, {});

    expect(result.model.context_window).toBe(10240000);
    expect(result.model.max_tokens).toBe(40960);
  });

  it('uses the shared skill directory when checking message references', async () => {
    const { service } = setup();
    await expect(service.checkMessage({
      user_id: '1', canvas_id: 'canvas-uuid', selection: ['image-node', 'deleted-node'],
      message: '@[短剧开发](skill:short-drama-develop)',
    })).resolves.toEqual({ selection: ['image-node'] });
    await expect(service.checkMessage({
      user_id: '1', canvas_id: 'canvas-uuid', message: '@[不存在](skill:missing)',
    })).rejects.toThrow('已不存在或不可用');
  });

  it('replays the same canvas write by idempotency key', async () => {
    const { service, canvas } = setup();
    const body = { tool_call_id: 'call-1', args: { operations: [{ action: 'delete_node', id: 'image-node' }] } };
    const [first, second] = await Promise.all([
      service.tool(rc, 'canvas_apply_ops', body, 'task-1'),
      service.tool(rc, 'canvas_apply_ops', body, 'task-1'),
    ]);
    expect(second).toEqual(first);
    expect(canvas.applyOps).toHaveBeenCalledTimes(1);
    await expect(service.tool(rc, 'canvas_apply_ops', {
      ...body, args: { operations: [{ action: 'delete_node', id: 'other' }] },
    }, 'task-1')).rejects.toThrow('不同参数');
  });

  it('normalizes the layout argument before arranging canvas nodes', async () => {
    const { service, canvas } = setup();
    const result = await service.tool(rc, 'canvas_arrange', {
      tool_call_id: 'arrange-layout',
      args: { layout: 'row', nodeIds: ['image-node'] },
    }) as any;
    expect(result.is_error).toBe(false);
    expect(canvas.arrange).toHaveBeenCalledWith(
      'canvas-uuid',
      'run-cuid',
      { mode: 'row', nodeIds: ['image-node'] },
      undefined,
    );
  });

  it('accepts the reference op protocol and resolves temporary node IDs', async () => {
    const { service, canvas } = setup();
    const result = await service.tool(rc, 'canvas_apply_ops', {
      tool_call_id: 'create-text',
      args: { ops: [
        { op: 'create_node', tempId: 'draft', kind: 'script', label: '剧本', prompt: '第一版', position: { x: 120, y: 160 }, width: 600, height: 400 },
        { op: 'update_node', id: 'draft', prompt: '第二版' },
      ] },
    }) as any;
    const operations = (canvas.applyOps.mock.calls as any[])[0][2];
    expect(operations[0]).toMatchObject({ action: 'create_node', node: { type: 'textNode', position: { x: 120, y: 160 } } });
    expect(operations[0].node.width).toBeUndefined();
    expect(operations[0].node.height).toBeUndefined();
    expect(operations[1]).toEqual({ action: 'update_node', id: operations[0].node.id, data: { text: '第二版' } });
    expect(result.data.id_map.draft).toBe(operations[0].node.id);
    expect(result.data.changes).toBe(1);
    expect(result.tool_end.node_ids).toEqual([operations[0].node.id]);
    expect(result.tool_end.created).toEqual([operations[0].node.id]);
    expect(result.tool_end.updated).toEqual([]);
  });

  it('maps previz scope to reviewable production metadata', async () => {
    const { service, canvas } = setup();
    await service.tool(rc, 'canvas_apply_ops', {
      tool_call_id: 'create-sequence-previz',
      args: { ops: [{ op: 'create_node', tempId: 'sequence', kind: 'image', label: '全篇｜多格草稿', prompt: '黑白铅笔多格故事板总览', previzScope: 'sequence' }] },
    });

    const operations = (canvas.applyOps.mock.calls as any[])[0][2];
    expect(operations[0].node.data.production).toEqual({
      kind: 'storyboardPreviz', previzScope: 'sequence', reviewStatus: 'pending',
    });
  });

  it('validates generation and executes real generation jobs after approval', async () => {
    const { service, generation, canvas, runtime } = setup();
    const proposal = await service.propose(rc, 'generate', { items: [{ node_id: 'image-node' }] });
    expect(proposal.is_error).toBe(false);
    expect(proposal.payload.items[0]).toMatchObject({ node_id: 'image-node', model_key: 'image-model', count: 1 });
    const outcome = service.resolve('generate', proposal.payload, { decision: 'approve' });
    const execution = await service.execute(rc, 'generate', 'approval-cuid', outcome);
    expect(execution.status).toBe('executed');
    expect(execution.result.tasks[0]).toEqual({ node_id: 'image-node', task_id: 'job-cuid', credits: 0 });
    expect(generation.create).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'image', modelId: 'image-model', prompt: '雨夜街道',
    }));
    expect(canvas.applyOps).toHaveBeenCalledWith(rc.canvas_id, rc.run_id, [{
      action: 'update_node', id: 'image-node', data: expect.objectContaining({ status: ChunkStatus.PROCESSING }),
    }]);
    await new Promise(setImmediate);
    expect(canvas.applyOps).toHaveBeenCalledWith(rc.canvas_id, rc.run_id, [{
      action: 'update_node', id: 'image-node', data: expect.objectContaining({ status: ChunkStatus.SUCCESS, url: 'https://cdn/image.png' }),
    }]);
    expect(await service.execute(rc, 'generate', 'approval-cuid', outcome)).toBe(execution);
    expect(generation.create).toHaveBeenCalledTimes(1);
    expect(runtime.taskSettled).toHaveBeenCalledWith(rc.run_id, 'job-cuid', 'succeeded');
  });

  it.each(['succeeded', 'failed'])('notifies the embedded runtime of persisted %s tasks', async (status) => {
    const { service, generation, runtime } = setup();
    generation.get.mockResolvedValueOnce({
      id: 'job-cuid', kind: 'image', status, urls: status === 'succeeded' ? ['https://cdn/image.png'] : [],
      modelName: '图片模型', error: status === 'failed' ? 'generation failed' : null,
    } as any);

    await (service as any).runGeneration(rc, 'job-cuid', 'image-node', 'image');

    expect(runtime.taskSettled).toHaveBeenCalledWith(rc.run_id, 'job-cuid', status);
  });

  it('keeps a successful node successful when the completion notification fails', async () => {
    const { service, canvas, runtime, prisma } = setup();
    runtime.taskSettled.mockRejectedValueOnce(new Error('runtime temporarily unavailable'));

    await (service as any).runGeneration(rc, 'job-cuid', 'image-node', 'image');

    expect(canvas.applyOps).toHaveBeenCalledTimes(1);
    expect(canvas.applyOps).toHaveBeenCalledWith(rc.canvas_id, rc.run_id, [{
      action: 'update_node', id: 'image-node', data: expect.objectContaining({ status: ChunkStatus.SUCCESS }),
    }]);
    expect(prisma.generationRecord.createMany).toHaveBeenCalledTimes(1);
  });

  it('notifies completion even when canvas projection fails', async () => {
    const { service, canvas, runtime } = setup();
    canvas.applyOps.mockRejectedValueOnce(new Error('canvas temporarily unavailable'));

    await (service as any).runGeneration(rc, 'job-cuid', 'image-node', 'image');

    expect(runtime.taskSettled).toHaveBeenCalledWith(rc.run_id, 'job-cuid', 'succeeded');
    expect(canvas.applyOps).toHaveBeenCalledTimes(1);
  });

  it('creates one output per approved generation task regardless of node config count', async () => {
    const { service, generation, node } = setup();
    node.data.config.count = 3;
    const proposal = await service.propose(rc, 'generate', {
      items: [{ node_id: node.id, count: 2 }],
    });
    const outcome = service.resolve('generate', proposal.payload, {
      decision: 'approve',
      items: [{ index: 0, count: 2 }],
    });

    const result = await service.execute(
      rc,
      'generate',
      'approval-count-is-task-quantity',
      outcome,
    );

    expect(result.result.tasks).toHaveLength(2);
    expect(generation.create).toHaveBeenCalledTimes(2);
    expect(generation.create.mock.calls.map(([input]) => input.config.count)).toEqual([
      1,
      1,
    ]);
    expect(node.data.config.count).toBe(3);
  });

  it('shares one in-flight execution when an approval is retried concurrently', async () => {
    const { service, canvas, generation, node } = setup();
    let releaseState!: (state: any) => void;
    canvas.getState.mockImplementationOnce(
      () => new Promise((resolve) => (releaseState = resolve)) as any,
    );
    const outcome = service.resolve(
      'generate',
      { items: [{ node_id: node.id, model_key: 'image-model', count: 1 }] },
      { decision: 'approve' },
    );

    const first = service.execute(rc, 'generate', 'approval-concurrent', outcome);
    const retry = service.execute(rc, 'generate', 'approval-concurrent', outcome);
    await new Promise(setImmediate);
    expect(canvas.getState).toHaveBeenCalledTimes(1);
    releaseState({ revision: 3, nodes: [node], edges: [] });

    const [firstResult, retryResult] = await Promise.all([first, retry]);
    expect(retryResult).toBe(firstResult);
    expect(generation.create).toHaveBeenCalledTimes(1);
  });

  it('creates grouped shot nodes with resolved parent IDs and group dimensions', async () => {
    const { service, canvas } = setup();
    await service.tool(rc, 'canvas_apply_ops', {
      tool_call_id: 'create-shot-group',
      args: { ops: [
        { op: 'create_node', tempId: 'group', kind: 'group', label: '镜头 01｜追逐', position: { x: 800, y: 100 }, width: 1240, height: 560 },
        { op: 'create_node', tempId: 'image', kind: 'image', parentId: 'group', label: '分镜图', prompt: '[倒霉熊]追野餐布', position: { x: 440, y: 72 } },
      ] },
    });
    const operations = (canvas.applyOps.mock.calls as any[])[0][2];
    expect(operations[0].node).toMatchObject({ type: 'group', width: 1240, height: 560 });
    expect(operations[1].node).toMatchObject({
      type: 'imageNode', parentId: operations[0].node.id, position: { x: 440, y: 72 },
    });
  });

  it('passes every connected character and scene image to agent generation', async () => {
    const { service, generation, canvas, node } = setup();
    const character = {
      id: 'character-image', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '倒霉熊 · 角色三视图', url: '/character.png' },
    };
    const scene = {
      id: 'scene-image', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '夏日公园 · 场景参考图', url: 'https://cdn/scene.png' },
    };
    canvas.getState.mockResolvedValue({
      revision: 3,
      nodes: [node, character, scene],
      edges: [
        { id: 'character-edge', source: character.id, target: node.id },
        { id: 'scene-edge', source: scene.id, target: node.id },
      ],
    } as any);
    const proposal = await service.propose(rc, 'generate', { items: [{ node_id: node.id }] });
    const outcome = service.resolve('generate', proposal.payload, { decision: 'approve' });

    await service.execute(rc, 'generate', 'approval-with-references', outcome);

    expect(generation.create).toHaveBeenCalledWith(expect.objectContaining({
      referenceUrl: '/character.png',
      config: expect.objectContaining({ referenceUrls: ['/character.png', 'https://cdn/scene.png'] }),
    }));
    expect(generation.create.mock.calls[0][0].prompt.split('\n').filter((line) => /^图片\d+＝/.test(line))).toEqual([
      expect.stringContaining('图片1＝倒霉熊 · 角色三视图'),
      expect.stringContaining('图片2＝夏日公园 · 场景参考图'),
    ]);
  });

  it.each(['sequence', 'shot'] as const)('preserves %s previz scope and subject identities across duplicate image references', async (previzScope) => {
    const { service, generation, canvas, node } = setup();
    node.data.title = '多格草稿';
    node.data.text = '小企鹅和倒霉熊在夏日公园野餐';
    (node.data as any).production = { kind: 'storyboardPreviz', previzScope, reviewStatus: 'pending' };
    const penguin = {
      id: 'penguin-subject', type: 'subjectNode', position: { x: 0, y: 0 },
      data: { name: '小企鹅', title: '角色设定', url: '/penguin.png' },
    };
    const duplicate = {
      id: 'penguin-image', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '重复角色图', url: '/penguin.png' },
    };
    const bear = {
      id: 'bear-subject', type: 'subjectNode', position: { x: 0, y: 0 },
      data: { name: '倒霉熊', title: '角色设定', url: '/bear.png' },
    };
    const scene = {
      id: 'scene-image', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '夏日公园', url: 'https://cdn/scene.png', production: { kind: 'sceneReference' } },
    };
    const blankSubject = {
      id: 'empty-subject', type: 'subjectNode', position: { x: 0, y: 0 },
      data: { name: '无图片角色', url: ' ' },
    };
    const sequence = {
      id: 'approved-sequence', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '全篇草稿', production: { kind: 'storyboardPreviz', previzScope: 'sequence', reviewStatus: 'approved' } },
    };
    const references = [penguin, duplicate, bear, blankSubject, scene];
    canvas.getState.mockResolvedValue({
      revision: 3, nodes: [node, ...references, sequence],
      edges: references.map((reference) => ({ id: `${reference.id}-edge`, source: reference.id, target: node.id })),
    } as any);
    const proposal = await service.propose(rc, 'generate', { items: [{ node_id: node.id }] });
    const outcome = service.resolve('generate', proposal.payload, { decision: 'approve' });

    const execution = await service.execute(rc, 'generate', `approval-subject-references-${previzScope}`, outcome);

    expect(execution.status).toBe('executed');
    expect(generation.create).toHaveBeenCalledWith(expect.objectContaining({
      referenceUrl: '/penguin.png',
      config: expect.objectContaining({ previzScope, referenceUrls: ['/penguin.png', '/bear.png', 'https://cdn/scene.png'] }),
    }));
    const prompt = generation.create.mock.calls[0][0].prompt;
    expect(prompt.split('\n').filter((line) => /^图片\d+＝/.test(line))).toEqual([
      expect.stringContaining('图片1＝小企鹅（主体身份参考'),
      expect.stringContaining('图片2＝倒霉熊（主体身份参考'),
      expect.stringContaining('图片3＝夏日公园（场景空间布局参考'),
    ]);
    expect(prompt).not.toContain('重复角色图');
    expect(prompt).not.toContain('无图片角色');
    expect(prompt).not.toContain('必须输出单幅、单镜头插画');
    expect(prompt).not.toContain('分镜参考要求：');
    expect(prompt).not.toContain('场景图只参考环境与美术风格');
  });

  it('infers and connects storyboard character references when the model omitted edges', async () => {
    const { service, generation, canvas, node } = setup();
    node.data.title = '分镜-场景2 野餐布被风吹跑';
    node.data.text = '倒霉熊追野餐布，小企鹅在旁边笑';
    const character = {
      id: 'character-image', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '倒霉熊三视图（夏季服装版）', url: '/character.png' },
    };
    canvas.getState.mockResolvedValue({
      revision: 3, nodes: [node, character], edges: [],
    } as any);
    const proposal = await service.propose(rc, 'generate', { items: [{ node_id: node.id }] });
    const outcome = service.resolve('generate', proposal.payload, { decision: 'approve' });

    await service.execute(rc, 'generate', 'approval-inferred-reference', outcome);

    expect(canvas.applyOps).toHaveBeenCalledWith('canvas-uuid', 'run-cuid', [{
      action: 'connect', source: character.id, target: node.id,
    }]);
    expect(generation.create).toHaveBeenCalledWith(expect.objectContaining({
      referenceUrl: '/character.png',
      config: expect.objectContaining({ referenceUrls: ['/character.png'] }),
      prompt: expect.stringContaining('图片1＝倒霉熊三视图（夏季服装版）'),
    }));
  });

  it('infers unconnected subjects from their name without matching unlabeled node IDs', async () => {
    const { service, generation, canvas, node } = setup();
    node.data.title = '分镜图';
    node.data.text = '小企鹅在沙滩上捡起椰子';
    const penguin = {
      id: 'penguin-subject', type: 'subjectNode', position: { x: 0, y: 0 },
      data: { name: '小企鹅', url: '/penguin.png' },
    };
    const unlabeled = {
      id: '小企鹅', type: 'imageNode', position: { x: 0, y: 0 },
      data: { url: '/unlabeled.png' },
    };
    canvas.getState.mockResolvedValue({ revision: 3, nodes: [node, penguin, unlabeled], edges: [] } as any);
    const proposal = await service.propose(rc, 'generate', { items: [{ node_id: node.id }] });
    const outcome = service.resolve('generate', proposal.payload, { decision: 'approve' });

    const execution = await service.execute(rc, 'generate', 'approval-inferred-subject', outcome);

    expect(execution.status).toBe('executed');
    expect(canvas.applyOps).toHaveBeenCalledWith(rc.canvas_id, rc.run_id, [{
      action: 'connect', source: penguin.id, target: node.id,
    }]);
    expect(generation.create).toHaveBeenCalledWith(expect.objectContaining({
      referenceUrl: '/penguin.png',
      config: expect.objectContaining({ referenceUrls: ['/penguin.png'] }),
      prompt: expect.stringContaining('图片1＝小企鹅（主体身份参考'),
    }));
  });

  it('keeps storyboard reference labels aligned when multiple nodes share an image URL', async () => {
    const { service, generation, canvas, node } = setup();
    node.data.title = '镜头 01 · 分镜图';
    node.data.text = '[倒霉熊]和[小企鹅]在公园里争抢野餐布';
    const bear = {
      id: 'bear', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '倒霉熊 · 角色三视图', url: '/shared.png' },
    };
    const duplicate = { ...bear, id: 'bear-duplicate', data: { ...bear.data, title: '重复角色图' } };
    const penguin = {
      id: 'penguin', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '小企鹅 · 角色三视图', url: '/penguin.png' },
    };
    canvas.getState.mockResolvedValue({
      revision: 3, nodes: [node, bear, duplicate, penguin],
      edges: [bear, duplicate, penguin].map((reference) => ({
        id: `${reference.id}-edge`, source: reference.id, target: node.id,
      })),
    } as any);
    const proposal = await service.propose(rc, 'generate', { items: [{ node_id: node.id }] });
    const outcome = service.resolve('generate', proposal.payload, { decision: 'approve' });

    await service.execute(rc, 'generate', 'approval-deduplicated-references', outcome);

    expect(generation.create).toHaveBeenCalledWith(expect.objectContaining({
      referenceUrl: '/shared.png',
      config: expect.objectContaining({ referenceUrls: ['/shared.png', '/penguin.png'] }),
    }));
    expect(generation.create.mock.calls[0][0].prompt.split('\n').filter((line) => /^图片\d+＝/.test(line))).toEqual([
      expect.stringContaining('图片1＝倒霉熊 · 角色三视图'),
      expect.stringContaining('图片2＝小企鹅 · 角色三视图'),
    ]);
    expect(generation.create.mock.calls[0][0].prompt).not.toContain('图片3＝');
    expect(generation.create.mock.calls[0][0].prompt).toContain('禁止复制三视图排版');
    expect(generation.create.mock.calls[0][0].prompt).toContain('必须输出单幅、单镜头插画');
  });

  it('blocks media generation until the required previz is approved', async () => {
    const { service, canvas, generation, node } = setup();
    (node.data as any).production = { kind: 'storyboardPreviz', previzScope: 'shot', reviewStatus: 'pending' };
    const sequence = {
      id: 'sequence', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '全篇｜多格草稿', production: { kind: 'storyboardPreviz', previzScope: 'sequence', reviewStatus: 'pending' } },
    };
    canvas.getState.mockResolvedValue({ revision: 3, nodes: [node, sequence], edges: [] } as any);
    const proposal = await service.propose(rc, 'generate', { items: [{ node_id: node.id }] });
    const outcome = service.resolve('generate', proposal.payload, { decision: 'approve' });

    const execution = await service.execute(rc, 'generate', 'approval-previz-pending', outcome);

    expect(execution.status).toBe('failed');
    expect(execution.result.failed[0].error).toContain('确认全篇草稿');
    expect(generation.create).not.toHaveBeenCalled();
  });

  it('allows legacy storyboard generation while an unrelated sequence draft is pending', async () => {
    const { service, canvas, generation, node } = setup();
    node.data.title = '旧镜头｜分镜图';
    const sequence = {
      id: 'sequence', type: 'imageNode', position: { x: 0, y: 0 },
      data: { title: '全篇｜多格草稿', production: { kind: 'storyboardPreviz', previzScope: 'sequence', reviewStatus: 'pending' } },
    };
    canvas.getState.mockResolvedValue({ revision: 3, nodes: [node, sequence], edges: [] } as any);
    const proposal = await service.propose(rc, 'generate', { items: [{ node_id: node.id }] });
    const outcome = service.resolve('generate', proposal.payload, { decision: 'approve' });

    const execution = await service.execute(rc, 'generate', 'approval-legacy-storyboard', outcome);

    expect(execution.status).toBe('executed');
    expect(generation.create).toHaveBeenCalled();
  });

  it('supports partial delete decisions and rejects empty approvals', async () => {
    const { service } = setup();
    const payload = { node_ids: ['image-node', 'video-node'], edge_ids: ['edge-1'] };
    const outcome = service.resolve('delete', payload, {
      decision: 'approve', items: [{ index: 1, approve: false }],
    });
    expect(outcome).toMatchObject({ status: 'partially_approved', node_ids: ['image-node'] });
    expect(outcome.decision).toEqual({ decision: 'approve', node_ids: ['image-node'] });
    expect(() => service.resolve('delete', payload, {
      decision: 'approve', items: [{ index: 0, approve: false }, { index: 1, approve: false }],
    })).toThrow('至少需要批准一项');
    const execution = await service.execute(rc, 'delete', 'approval-delete', outcome);
    expect(execution.status).toBe('executed');
  });

  it('requires answers to required questions without executing side effects', async () => {
    const { service } = setup();
    const proposal = await service.propose(rc, 'ask', { question: '选择画幅', kind: 'choice', options: ['16:9', '9:16'] });
    expect(proposal.terminate).toBe(true);
    expect(() => service.resolve('ask', proposal.payload, { decision: 'approve', answers: [] })).toThrow('请回答');
    const outcome = service.resolve('ask', proposal.payload, {
      decision: 'approve', answers: [{ id: '1', value: '16:9' }],
    });
    await expect(service.execute(rc, 'ask', 'approval-ask', outcome)).resolves.toMatchObject({
      status: 'none', outcome_text: '选择画幅：16:9',
    });
    expect(proposal.payload.questions[0].options).toEqual([
      { label: '16:9', follow: '' }, { label: '9:16', follow: '' },
    ]);
    expect(proposal.payload.options).toEqual(['16:9', '9:16']);
  });

  it('restores modified node content and reports it as a reverted change', async () => {
    const { service, prisma } = setup();
    prisma.canvasState.findUnique.mockResolvedValue({
      nodes: JSON.stringify([{ id: 'node-1', data: { text: 'new' } }]), edges: '[]', revision: 4,
      past: JSON.stringify([{ agentRunId: rc.run_id, nodes: [{ id: 'node-1', data: { text: 'old' } }], edges: [] }]),
    });
    await expect(service.undo(rc)).resolves.toEqual({ reverted: 1, skipped: [], revision: 5 });
    expect(prisma.canvasState.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ nodes: JSON.stringify([{ id: 'node-1', data: { text: 'old' } }]), past: '[]', revision: 5 }),
    }));
  });

  it('returns missing for unknown tasks and validates the full event batch', async () => {
    const { service, generation } = setup();
    const { NotFoundException } = await import('@nestjs/common');
    generation.get.mockRejectedValueOnce(new NotFoundException());
    await expect(service.taskStates({ user_id: '1', task_ids: ['unknown-cuid'] })).resolves.toEqual({
      items: [{ task_id: 'unknown-cuid', status: 'missing' }],
    });
    expect(service.receiveEvents([{
      user_id: '1', session_id: 'session-uuid', canvas_id: 'canvas-uuid', run_id: 'run-cuid',
      seq: 1, type: 'run.started', data: {}, created_at: new Date().toISOString(),
    }])).toBeNull();
    expect(() => service.receiveEvents([{ user_id: '1' }])).toThrow(BadRequestException);
  });

  it('includes task states in task_get events so watches can settle immediately', async () => {
    const { service } = setup();
    const result = await service.tool(rc, 'task_get', {
      tool_call_id: 'query-task', args: { task_ids: ['job-cuid'] },
    }) as any;

    expect(result.tool_end.task_states).toEqual([
      expect.objectContaining({ task_id: 'job-cuid', status: 'succeeded' }),
    ]);
  });
});

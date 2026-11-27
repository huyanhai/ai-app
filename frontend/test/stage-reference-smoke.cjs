const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'backend/node_modules/typescript'));
function load(filename, requireMock) {
  const code = ts.transpileModule(fs.readFileSync(path.join(root, filename), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(requireMock, module, module.exports);
  return module.exports;
}
const remoteSnapshot = { settings: {}, objects: [{ id: 'cam', type: 'camera', aspectRatio: '16:9' }], shots: [], previewVideo: 'https://cdn.example/previz.mp4', previewDuration: 6, previewRatio: '9:16', activeCameraId: 'cam' };
const Type = { ImageNode: 'imageNode', SubjectNode: 'subjectNode', TextNode: 'textNode', VideoNode: 'videoNode', AudioNode: 'audioNode', StageNode: 'stageNode' };

async function checkReferenceReader() {
  const calls = [];
  let stored = remoteSnapshot;
  const api = {
    load: async (...args) => { calls.push(['load', ...args]); return { snapshot: stored, revision: 0 }; },
    save: async (...args) => { calls.push(['save', ...args]); return { snapshot: args[2], revision: 1 }; },
  };
  const { readStageReference } = load('frontend/components/stage/reference.ts', (name) => {
    assert.equal(name, '@/lib/stage-api'); return { stageApi: api };
  });
  const original = Object.getOwnPropertyDescriptor(global, 'localStorage');
  try {
    Object.defineProperty(global, 'localStorage', { configurable: true, writable: true, value: { getItem: () => { throw Error('Remote scenes must not read stale browser data'); } } });
    assert.deepEqual(await readStageReference('canvas', 'stage', 0), { video: remoteSnapshot.previewVideo, duration: 6, ratio: '9:16' });
    assert.deepEqual(calls[0], ['load', 'canvas', 'stage']);
    stored = null;
    global.localStorage = { getItem: () => JSON.stringify(remoteSnapshot) };
    assert.equal((await readStageReference('canvas', 'legacy', 0)).video, remoteSnapshot.previewVideo);
    assert.deepEqual(calls.find(([method]) => method === 'save').slice(1, 4), ['canvas', 'legacy', remoteSnapshot]);
    stored = { ...remoteSnapshot, previewVideo: undefined };
    await assert.rejects(readStageReference('canvas', 'stage', 0, '镜头'), /导出几何预演/);
    api.load = async () => { throw Error('backend unavailable'); };
    await assert.rejects(readStageReference('canvas', 'stage', 0), /backend unavailable/);
  } finally { if (original) Object.defineProperty(global, 'localStorage', original); else delete global.localStorage; }
}

async function checkSubmit(prompt, extra = [], failure) {
  const stage = { id: 'stage', type: Type.StageNode, data: { title: '导演台' } };
  const target = { id: 'target', type: Type.VideoNode, data: { draftText: prompt, config: { model: 'model', ratio: '16:9', duration: 5 } } };
  let nodes = [stage, ...extra, target];
  let request;
  let refs = 0;
  let stageArgs;
  const hook = load('frontend/components/pipeline/hooks/use-generate.ts', (name) => {
    if (name === 'react') return { useCallback: (fn) => fn, useEffect: () => {}, useMemo: (fn) => fn(), useState: (value) => [value, () => {}], useRef: (value) => ({ current: refs++ === 0 ? { getEditor: async () => [], clear() {} } : value }) };
    if (name === '@xyflow/react') return { useNodes: () => nodes, useNodeConnections: ({ handleType }) => handleType === 'target' ? [stage, ...extra].map((node) => ({ source: node.id, target: 'target' })) : [], useReactFlow: () => ({ getNode: (id) => nodes.find((item) => item.id === id), getEdges: () => [], setNodes: (fn) => { nodes = fn(nodes); } }) };
    if (name === '@/lib/sse') return { sseFetch: async (options) => { request = JSON.parse(options.body); } };
    if (name.includes('ai-stream-utils')) return { ChunkStatus: { SUCCESS: 'success', FAILED: 'failed', PROCESSING: 'processing' } };
    if (name === '@/store/model-store') return { getVideoModel: () => ({ id: 'model' }), isModelReady: () => true };
    if (name === '../types') return { NodeType: Type };
    if (name === '@/store/pipeline-store') return { usePipelineStore: (fn) => fn({}) };
    if (name.endsWith('/image/presets')) return { getImagePreset: () => undefined };
    if (name === '../constants') return { SOURCE_HANDLE: 'source-anchor', TARGET_HANDLE: 'target-anchor' };
    if (name === '@/lib/canvas-history') return { canvasHistoryApi: { recordGeneration: async () => {}, ensureMp4: async (url) => url } };
    if (name === '@/components/stage/reference') return { readStageReference: async (...args) => { stageArgs = args; await Promise.resolve(); if (failure) throw Error(failure); return { video: remoteSnapshot.previewVideo, duration: 6, ratio: '9:16' }; } };
    if (name === '@/components/pipeline/canvas-workspace-context') return { useCanvasId: () => 'canvas' };
    if (name.endsWith('/text-scene')) return { TextScene: {} };
    if (name.endsWith('/storyboard-image')) return { storyboardImageLayoutPrompt: () => '' };
    if (name.endsWith('/previz-rules')) return { previzReviewError: () => null };
    if (name.endsWith('/visual-references')) return { visualReferenceNodes: (items) => items, visualReferenceMessages: (items) => items.map((item) => ({ type: 'image_url', image_url: item.data.url })) };
    throw Error(`Unexpected dependency ${name}`);
  });
  await hook.useGenerate('target', Type.VideoNode, target.data).submit();
  return { request, stageArgs, target: nodes.find((node) => node.id === 'target') };
}

(async () => {
  await checkReferenceReader();
  const plain = await checkSubmit('');
  assert.equal(plain.request, undefined, 'A single stage without prompts retrieves the actual exported preview without calling a model');
  assert.equal(plain.target.data.url, remoteSnapshot.previewVideo);
  assert.deepEqual(plain.stageArgs, ['canvas', 'stage', 0, '导演台']);
  assert.equal(plain.target.data.config.ratio, '9:16');
  const mixed = await checkSubmit('让演员穿蓝色外套', [{ id: 'image', type: Type.ImageNode, data: { url: 'https://cdn.example/actor.png' } }]);
  assert.ok(mixed.request, 'Stage and appearance references submit a real model request');
  assert.ok(mixed.request.message.some((message) => message.type === 'video_url' && message.video_url === remoteSnapshot.previewVideo));
  assert.ok(mixed.request.message.some((message) => message.type === 'image_url'));
  assert.ok(mixed.request.message.some((message) => message.type === 'text' && message.text.includes('让演员穿蓝色外套')));
  assert.equal(mixed.request.config.ratio, '9:16');
  assert.equal(mixed.request.config.duration, 6);
  const failed = await checkSubmit('生成视频', [], '场景读取失败');
  assert.equal(failed.request, undefined);
  assert.equal(failed.target.data.status, 'failed');
  assert.equal(failed.target.data.error, '场景读取失败');
  console.log('Stage reference smoke passed: remote persistence, migration, async references, preview-only retrieval and mixed video generation');
})().catch((error) => { console.error(error); process.exitCode = 1; });

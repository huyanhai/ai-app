const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const ts = require(path.join(root, 'backend/node_modules/typescript'));
const Type = { ImageNode: 'imageNode', SubjectNode: 'subjectNode', TextNode: 'textNode', VideoNode: 'videoNode', AudioNode: 'audioNode', StageNode: 'stageNode' };
const loadPure = (filename) => {
  const source = ts.transpileModule(fs.readFileSync(path.join(root, filename), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', source)(require, mod, mod.exports);
  return mod.exports;
};
const references = loadPure('backend/src/common/utils/visual-references.ts');
const layout = loadPure('backend/src/common/llm/prompts/storyboard-image.ts');
const rules = loadPure('backend/src/common/utils/previz-rules.ts');
const hookSource = ts.transpileModule(fs.readFileSync(path.join(root, 'frontend/components/pipeline/hooks/use-generate.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 } }).outputText;
const node = (id, type, title, url, production) => ({ id, type, data: { title, ...(url ? { url } : {}), ...(production ? { production } : {}) } });
const fixtures = [node('penguin', Type.SubjectNode, '小企鹅', 'image:penguin'), node('bear', Type.SubjectNode, '北极熊', 'image:bear'), node('scene', Type.ImageNode, '海滩场景', 'image:scene', { kind: 'sceneReference' }), node('prop', Type.ImageNode, '唯一椰子', 'image:coconut'), node('gull', Type.ImageNode, '海鸥配角', 'image:gull')];
async function submit({ type = Type.ImageNode, production = { kind: 'storyboardPreviz', previzScope: 'sequence' }, editor = [], extra = [], continuity = false, draftText = '企鹅和北极熊争夺椰子', legacyPrompt, noReferences = false, inspectDisabled = false } = {}) {
  const target = node('target', type, '多格草稿');
  target.data = { ...target.data, production, ...(draftText !== null ? { draftText } : {}), ...(legacyPrompt !== undefined ? { text: legacyPrompt } : {}), config: { model: 'offline-model', ratio: '16:9', toolbox: { style: 'CONFLICT_COLOR_STYLE', palette: 'CONFLICT_PALETTE', camera: { camera: 'keep-camera' } } } };
  const previous = node('previous', Type.VideoNode, '上一镜', 'video:previous');
  previous.data.status = 'success'; previous.data.production = { lastFrameUrl: 'image:tail' };
  const nodes = [...fixtures, ...extra, target, ...(continuity ? [previous] : [])];
  const edges = noReferences ? [] : [...fixtures, ...extra].map((n) => ({ source: n.id, target: 'target' }));
  if (continuity) edges.push({ source: 'previous', target: 'target', data: { kind: 'continuity' } });
  let captured;
  let refs = 0;
  const requireMock = (name) => {
    if (name === 'react') return { useCallback: (fn) => fn, useEffect: () => {}, useMemo: (fn) => fn(), useRef: (value) => ({ current: refs++ === 0 ? { getEditor: async () => editor } : value }), useState: (value) => [value, () => {}] };
    if (name === '@xyflow/react') return { useNodes: () => nodes, useNodeConnections: ({handleType}) => handleType === 'target' ? edges.filter(e => e.target === 'target') : [], useReactFlow: () => ({ getNode: (id) => nodes.find(n => n.id === id), getEdges: () => edges, setNodes: () => {} }) };
    if (name === '@/lib/sse') return { sseFetch: async (options) => { captured = JSON.parse(options.body); } };
    if (name.includes('ai-stream-utils')) return { ChunkStatus: { SUCCESS: 'success', FAILED: 'failed', PROCESSING: 'processing' } };
    if (name === '@/store/model-store') return { getAudioModel: () => ({ id: 'offline-model' }), getImageModel: () => ({ id: 'offline-model' }), getVideoModel: () => ({ id: 'offline-model' }), getTextModel: () => ({ id: 'offline-model' }), isModelReady: () => true };
    if (name === '../types') return { NodeType: Type };
    if (name === '@/store/pipeline-store') return { usePipelineStore: (fn) => fn({}) };
    if (name.endsWith('/image/presets')) return { getImagePreset: () => undefined };
    if (name === '../constants') return { SOURCE_HANDLE: 'source-anchor', TARGET_HANDLE: 'target-anchor' };
    if (name === '@/lib/canvas-history') return { canvasHistoryApi: { recordGeneration: async () => {}, ensureMp4: async (url) => url } };
    if (name === '@/components/stage/reference') return { readStageReference: () => { throw Error('unexpected stage'); } };
    if (name === '@/components/pipeline/canvas-workspace-context') return { useCanvasId: () => 'offline-fixture' };
    if (name.endsWith('/text-scene')) return { TextScene: {} };
    if (name.endsWith('/storyboard-image')) return layout;
    if (name.endsWith('/previz-rules')) return rules;
    if (name.endsWith('/visual-references')) return references;
    throw Error(`Unexpected hook dependency: ${name}`);
  };
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', hookSource)(requireMock, mod, mod.exports);
  const hook = mod.exports.useGenerate('target', type, target.data);
  if (inspectDisabled) return hook.disabled;
  await hook.submit();
  assert.ok(captured, 'must capture an offline request');
  return captured;
}

async function checkParallelGeneration() {
  let nodes = [
    node('image', Type.ImageNode, '图片节点'),
    node('video', Type.VideoNode, '视频节点'),
    node('audio', Type.AudioNode, '音频节点'),
  ].map((item) => ({ ...item, data: { ...item.data, draftText: `生成 ${item.id}`, config: { model: 'offline-model' } } }));
  const requests = [];
  const refs = [];
  let refIndex = 0;
  const generationRecords = [];
  const requireMock = (name) => {
    if (name === 'react') return {
      useCallback: (fn) => fn, useEffect: () => {}, useMemo: (fn) => fn(),
      useRef: (initialValue) => refs[refIndex++] ??= { current: initialValue },
      useState: (initialValue) => [initialValue, () => {}],
    };
    if (name === '@xyflow/react') return {
      useNodes: () => nodes, useNodeConnections: () => [],
      useReactFlow: () => ({ getNode: (id) => nodes.find((item) => item.id === id), getEdges: () => [], setNodes: (update) => { nodes = typeof update === 'function' ? update(nodes) : update; } }),
    };
    if (name === '@/lib/sse') return { sseFetch: (options) => {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      requests.push({ options, resolve, reject });
      return promise;
    } };
    if (name.includes('ai-stream-utils')) return { ChunkStatus: { SUCCESS: 'success', FAILED: 'failed', PROCESSING: 'processing' } };
    if (name === '@/store/model-store') return {
      getAudioModel: () => ({ id: 'offline-model' }), getImageModel: () => ({ id: 'offline-model' }),
      getVideoModel: () => ({ id: 'offline-model' }), getTextModel: () => ({ id: 'offline-model' }), isModelReady: () => true,
    };
    if (name === '../types') return { NodeType: Type };
    if (name === '@/store/pipeline-store') return { usePipelineStore: (fn) => fn({}) };
    if (name.endsWith('/image/presets')) return { getImagePreset: () => undefined };
    if (name === '../constants') return { SOURCE_HANDLE: 'source-anchor', TARGET_HANDLE: 'target-anchor' };
    if (name === '@/lib/canvas-history') return { canvasHistoryApi: {
      recordGeneration: async (canvasId, record) => { generationRecords.push({ canvasId, record }); }, ensureMp4: async (url) => url,
    } };
    if (name === '@/components/stage/reference') return { readStageReference: () => { throw Error('unexpected stage'); } };
    if (name === '@/components/pipeline/canvas-workspace-context') return { useCanvasId: () => 'parallel-fixture' };
    if (name.endsWith('/text-scene')) return { TextScene: {} };
    if (name.endsWith('/storyboard-image')) return layout;
    if (name.endsWith('/previz-rules')) return rules;
    if (name.endsWith('/visual-references')) return references;
    throw Error(`Unexpected hook dependency: ${name}`);
  };
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', hookSource)(requireMock, mod, mod.exports);
  const hookFor = (id) => {
    refIndex = 0;
    const target = nodes.find((item) => item.id === id);
    return mod.exports.useGenerate(id, target.type, target.data);
  };

  const imageHook = hookFor('image');
  const videoHook = hookFor('video');
  const audioHook = hookFor('audio');
  await Promise.all([imageHook.submit(), videoHook.submit(), audioHook.submit()]);
  assert.equal(requests.length, 3, 'Image, video and audio nodes can all start concurrently');
  assert.ok(requests.every(({ options }) => !options.abortController.signal.aborted), 'Starting another node must not abort an active request');
  assert.equal(refs[1].current.size, 3, 'The shared generation controller map tracks each node');
  const requestFor = (type) => requests.find(({ options }) => options.url === `/pipeline/${type}`);
  const imageRequest = requestFor('image');
  const videoRequest = requestFor('video');
  const audioRequest = requestFor('audio');

  audioHook.stop();
  assert.equal(audioRequest.options.abortController.signal.aborted, true, 'Stop aborts the selected node request');
  assert.equal(imageRequest.options.abortController.signal.aborted, false, 'Stopping one node leaves other requests active');

  const replacementHook = hookFor('image');
  await replacementHook.submit();
  assert.equal(requests.length, 4);
  assert.equal(imageRequest.options.abortController.signal.aborted, true, 'Retry aborts the previous request for the same node');
  assert.equal(videoRequest.options.abortController.signal.aborted, false, 'Retry leaves other nodes active');
  imageRequest.options.cb({ type: 'msg_chunk', content: { status: 'success', url: 'image:stale' } });
  assert.equal(nodes.find((item) => item.id === 'image').data.url, undefined, 'A stale response cannot overwrite the replacement node state');
  assert.equal(generationRecords.length, 0, 'A stale response is not recorded as a generation');
  imageRequest.reject(new Error('superseded'));
  await Promise.resolve();
  await Promise.resolve();

  const replacementRequest = requests[3];
  replacementRequest.options.cb({ type: 'msg_chunk', content: { status: 'processing', url: '', urls: ['image:partial'] } });
  assert.equal(generationRecords.length, 0, 'Incomplete batch outputs must not enter result history');
  const batchResult = { type: 'msg_chunk', content: {
    status: 'success', url: 'image:primary',
    urls: ['image:primary', 'image:second', 'image:third', 'image:second', ''],
  } };
  replacementRequest.options.cb(batchResult);
  assert.equal(nodes.find((item) => item.id === 'image').data.url, 'image:primary', 'A batch keeps its primary result selected');
  assert.deepEqual(generationRecords.map(({ record }) => record.url), ['image:primary', 'image:second', 'image:third'],
    'Every distinct successful batch output is recorded, including the primary exactly once');
  assert.ok(generationRecords.every(({ canvasId, record }) =>
    canvasId === 'parallel-fixture' && record.nodeId === 'image' && record.nodeType === Type.ImageNode && record.model === 'offline-model'),
  'All batch history records stay associated with the generating canvas, node and model');
  replacementRequest.options.cb(batchResult);
  assert.equal(generationRecords.length, 3, 'Repeated terminal SSE events must not duplicate the batch history');

  replacementHook.stop();
  assert.equal(requests[3].options.abortController.signal.aborted, true, 'A stale finally cannot remove the replacement controller');
  assert.equal(videoRequest.options.abortController.signal.aborted, false, 'Stopping the replacement still leaves the video request active');
  videoRequest.reject(new Error('test cleanup'));
  audioRequest.reject(new Error('test cleanup'));
  requests.at(-1).reject(new Error('test cleanup'));
  await Promise.resolve();
  await Promise.resolve();
}

const images = (r) => r.message.filter(m => m.type === 'image_url').map(m => m.image_url);
(async () => {
  const legacyPromptDisabled = await submit({
    production: {}, draftText: null, legacyPrompt: 'Agent 创建的提示词',
    noReferences: true, inspectDisabled: true,
  });
  assert.equal(legacyPromptDisabled, false, 'An Agent-created node with only legacy text must enable its send button');

  const r = await submit();
  assert.equal(r.config.previzScope, 'sequence');
  assert.equal(r.config.edit, true);
  assert.deepEqual(new Set(images(r)), new Set(fixtures.map(n => n.data.url)));
  const text = r.message.filter(m => m.type === 'text').map(m => m.text).join('\n');
  for (const name of ['小企鹅', '北极熊', '海鸥配角', '海滩场景', '唯一椰子']) assert.ok(text.includes(name), name);
  assert.ok(!text.includes('CONFLICT_COLOR_STYLE') && !text.includes('CONFLICT_PALETTE'));
  assert.ok(text.includes('keep-camera'));
  const inline = await submit({ editor: [{ type: 'text', text: '主体小企鹅：' }, { type: 'image_url', image_url: 'image:penguin' }] });
  assert.equal(images(inline).filter(url => url === 'image:penguin').length, 1);
  const duplicate = await submit({ extra: [node('duplicate', Type.ImageNode, '小企鹅', 'image:penguin')] });
  assert.equal(images(duplicate).length, 5);
  const video = await submit({ type: Type.VideoNode, production: {}, extra: [node('previz', Type.ImageNode, '分镜草稿', 'image:previz', { previzScope: 'shot' }), node('frame', Type.ImageNode, '正式分镜图', 'image:frame', { kind: 'storyboard' })] });
  assert.deepEqual(images(video).slice(0, 2), ['image:frame', 'image:previz']);
  assert.equal(video.config.previzScope, undefined);
  const scene = await submit({ production: { kind: 'sceneReference' } });
  assert.equal(scene.assetKind, 'sceneReference');
  assert.equal(images(scene).length, 0);
  const continuity = await submit({ type: Type.VideoNode, production: {}, continuity: true });
  assert.equal(continuity.config.firstFrameUrl, 'image:tail');
  assert.equal(images(continuity).length, 0);
  await checkParallelGeneration();
  console.log('Previz submit hook smoke passed: references, continuity isolation, parallel requests and deduplicated batch output history');
})().catch(error => { console.error(error); process.exitCode = 1; });

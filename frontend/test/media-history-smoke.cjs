const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

const NodeType = { ImageNode: 'imageNode', VideoNode: 'videoNode' };
const ChunkStatus = { SUCCESS: 2, FAILED: 3, PROCESSING: 1 };
const source = readFileSync(resolve(__dirname, '../lib/media-history.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const helpers = {};
new Function('require', 'exports', code)((name) => {
  if (name.includes('ai-stream-utils')) return { ChunkStatus };
  if (name === '@/components/pipeline/types') return { NodeType };
  throw new Error(`Unexpected dependency ${name}`);
}, helpers);
const { nodeMediaHistory, applyMediaHistory } = helpers;

const image = {
  id: 'image-1', type: NodeType.ImageNode, position: { x: 20, y: 30 }, selected: true,
  data: { url: '/latest.png', title: '角色', status: ChunkStatus.FAILED, error: '失败',
    config: { model: 'keep-model', ratio: '1:1' }, draftText: '保留输入',
    editMarkers: [{ id: 'marker' }], editPast: [[{ id: 'marker' }]], editFuture: [], editPrompt: '旧图标注',
    production: { previzScope: 'shot', reviewStatus: 'approved', prompt: '保留提示词' },
  },
};
const records = [
  { id: 'latest', nodeId: image.id, nodeType: NodeType.ImageNode, url: '/latest.png' },
  { id: 'other', nodeId: 'other-node', nodeType: NodeType.ImageNode, url: '/other.png' },
  { id: 'old', nodeId: image.id, nodeType: NodeType.ImageNode, url: '/old.png' },
  { id: 'duplicate', nodeId: image.id, nodeType: NodeType.ImageNode, url: '/old.png' },
  { id: 'wrong-type', nodeId: image.id, nodeType: NodeType.VideoNode, url: '/video.mp4' },
];
assert.deepEqual(nodeMediaHistory(records, image).map((item) => item.url), ['/latest.png', '/old.png']);
assert.deepEqual(nodeMediaHistory(records, { ...image, data: { ...image.data, url: '/upload.png' } }).map((item) => item.url),
  ['/upload.png', '/latest.png', '/old.png'], 'Unrecorded current uploads remain selectable');
assert.deepEqual(nodeMediaHistory([], { ...image, data: { url: '' } }), []);

const restored = applyMediaHistory(image, '/old.png');
assert.equal(restored.data.url, '/old.png');
assert.equal(restored.data.status, ChunkStatus.SUCCESS);
assert.equal(restored.data.error, undefined);
assert.deepEqual(restored.data.editMarkers, [], 'Annotations belong to their original image');
assert.deepEqual(restored.data.editPast, []);
assert.equal(restored.data.production.reviewStatus, 'pending', 'Restored previz requires review');
assert.equal(restored.data.production.prompt, image.data.production.prompt);
assert.equal(restored.data.config, image.data.config);
assert.equal(restored.data.draftText, image.data.draftText);
assert.equal(restored.position, image.position);
assert.equal(image.data.url, '/latest.png', 'The original snapshot remains usable by undo');
assert.equal(applyMediaHistory(image, '/latest.png'), image, 'Current selection is a no-op');
assert.equal(applyMediaHistory(image, ''), image);
const generating = { ...image, data: { ...image.data, status: ChunkStatus.PROCESSING } };
assert.equal(applyMediaHistory(generating, '/old.png'), generating, 'Late clicks cannot overwrite an active generation');

const video = { ...image, type: NodeType.VideoNode, data: { url: '/new.mp4',
  production: { lastFrameUrl: '/new-tail.png', continuityError: 'old error', continuity: { previousVideoId: 'upstream' } },
} };
const restoredVideo = applyMediaHistory(video, '/old.mp4');
assert.equal(restoredVideo.data.production.lastFrameUrl, undefined, 'A different video must not reuse the newer video tail frame');
assert.equal(restoredVideo.data.production.continuityError, undefined);
assert.equal(restoredVideo.data.production.continuity, video.data.production.continuity);

const selectSource = readFileSync(resolve(__dirname, '../components/pipeline/media-history-controller.tsx'), 'utf8');
const selectFile = ts.createSourceFile('node-media-history.tsx', selectSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let selectInitializer;
const findSelect = (node) => {
  if (ts.isVariableDeclaration(node) && node.name.getText(selectFile) === 'select') selectInitializer = node.initializer;
  ts.forEachChild(node, findSelect);
};
findSelect(selectFile);
assert.ok(selectInitializer && ts.isArrowFunction(selectInitializer), 'Test must execute the actual history selection handler');
const selectCode = ts.transpileModule(`const select = ${selectInitializer.getText(selectFile)};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const createSelection = new Function('getNode', 'id', 'saving', 'ChunkStatus', 'setSaving', 'setSaveError',
  'records', 'canvasHistoryApi', 'canvasId', 'type', 'setNodes', 'applyMediaHistory', `${selectCode}\nreturn select;`);

const selectionFixture = ({ recorded = false } = {}) => {
  let nodes = [{ ...image, data: { ...image.data, url: '/unrecorded.png', status: ChunkStatus.SUCCESS } }];
  const original = nodes[0];
  const state = { saving: false, error: '', writes: [] };
  let resolveWrite;
  let rejectWrite;
  const pendingWrite = new Promise((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
  const select = createSelection(
    (id) => nodes.find((node) => node.id === id), original.id, false, ChunkStatus,
    (saving) => { state.saving = saving; }, (error) => { state.error = error; },
    recorded ? [{ nodeId: original.id, url: original.data.url }] : [],
    { recordGeneration: (canvasId, record) => { state.writes.push({ canvasId, record }); return pendingWrite; } },
    'canvas-fixture', NodeType.ImageNode,
    (update) => { nodes = update(nodes); }, applyMediaHistory,
  );
  return { select, original, state, resolveWrite, rejectWrite,
    getNode: () => nodes[0],
    replace: (node) => { nodes = [node]; },
  };
};

(async () => {
  const preserving = selectionFixture();
  const pendingSelection = preserving.select({ id: 'old', url: '/old.png' });
  assert.equal(preserving.getNode(), preserving.original, 'Unrecorded current result remains selected until preservation succeeds');
  assert.equal(preserving.state.saving, true);
  assert.deepEqual(preserving.state.writes, [{ canvasId: 'canvas-fixture', record: {
    nodeId: image.id, nodeType: NodeType.ImageNode, title: '角色', model: 'keep-model', url: '/unrecorded.png',
  } }]);
  preserving.resolveWrite();
  await pendingSelection;
  assert.equal(preserving.getNode().data.url, '/old.png');
  assert.equal(preserving.state.saving, false);
  assert.equal(preserving.state.error, '');

  const failed = selectionFixture();
  const failedSelection = failed.select({ id: 'old', url: '/old.png' });
  failed.rejectWrite(new Error('History service unavailable'));
  await failedSelection;
  assert.equal(failed.getNode(), failed.original, 'A failed preservation request must not discard the current result');
  assert.equal(failed.state.error, '当前结果保存失败，请重试后切换');
  assert.equal(failed.state.saving, false);

  const racing = selectionFixture();
  const racingSelection = racing.select({ id: 'old', url: '/old.png' });
  const newerResult = { ...racing.original, data: { ...racing.original.data, url: '/newer-completed.png', status: ChunkStatus.SUCCESS } };
  racing.replace(newerResult);
  racing.resolveWrite();
  await racingSelection;
  assert.equal(racing.getNode(), newerResult, 'A completed result arriving during preservation must not be overwritten by the stale selection');
  assert.equal(racing.state.error, '当前结果已更新，请重新选择历史版本');
  assert.equal(racing.state.saving, false);

  const recorded = selectionFixture({ recorded: true });
  await recorded.select({ id: 'old', url: '/old.png' });
  assert.equal(recorded.getNode().data.url, '/old.png');
  assert.equal(recorded.state.writes.length, 0, 'An already recorded current result needs no duplicate preservation request');

  console.log('Media history smoke passed: isolated records, deduplication, immutable restore, annotations, review, continuity and async preservation races');
})().catch((error) => { console.error(error); process.exitCode = 1; });

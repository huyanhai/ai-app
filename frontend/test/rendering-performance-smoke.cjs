const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require(path.resolve(__dirname, '../../backend/node_modules/typescript'));
const frontend = path.resolve(__dirname, '..');
const cache = new Map();
function load(filename) {
  filename = path.resolve(filename);
  if (cache.has(filename)) return cache.get(filename).exports;
  const module = { exports: {} };
  cache.set(filename, module);
  const source = fs.readFileSync(filename, 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('require', 'module', 'exports', code)(specifier => {
    if (specifier.startsWith('.')) return load(path.resolve(path.dirname(filename), specifier + '.ts'));
    if (specifier.startsWith('@/')) return load(path.resolve(frontend, specifier.slice(2) + '.ts'));
    return require(specifier);
  }, module, module.exports);
  return module.exports;
}
const { emptySession, applyAgentEvent } = load(path.join(frontend, 'lib/agent/session-state.ts'));
const { buildTimeline, buildTimelineBase, withTimelineStream } = load(path.join(frontend, 'lib/agent/timeline.ts'));
let state = emptySession();
const event = (seq, type, data) => ({ session_id: 's', canvas_id: 'c', run_id: 'r', seq, type, data, created_at: '2026-11-19T00:00:00Z' });
for (const e of [
  event(1, 'run.status', { status: 'running' }),
  event(2, 'message.user', { text: '故事' }),
  event(3, 'message.done', { text: '**历史回复**', thinking: '思考过程' }),
  event(4, 'message.user', { text: '排队插话', steer: true, id: 'steer' }),
]) state = applyAgentEvent(state, e);
const base = buildTimelineBase(state);
const oldAssistant = base.items.find(item => item.type === 'assistant');
for (let n = 1; n <= 50; n++) {
  state = applyAgentEvent(state, event(0, 'message.delta', { text: '新' }));
  const timeline = withTimelineStream(base, state.stream);
  assert.equal(timeline.find(item => item === oldAssistant), oldAssistant, 'stream chunks reuse completed message objects');
  assert.equal(timeline.at(-2).key, 'a:r:1', 'stream uses the next completed-message key');
  assert.equal(timeline.at(-2).text, '新'.repeat(n));
  assert.equal(timeline.at(-1).steerId, 'steer', 'pending interjection stays after the live reply');
  assert.deepEqual(timeline, buildTimeline(state), 'cached history preserves full timeline behavior');
}
const liveKey = withTimelineStream(base, state.stream).at(-2).key;
state = applyAgentEvent(state, event(5, 'message.done', { text: state.stream.text }));
assert.equal(buildTimeline(state).filter(item => item.type === 'assistant').at(-1).key, liveKey, 'persisting a reply preserves its React key');
assert.equal(base.items.find(item => item === oldAssistant).text, '**历史回复**', 'streaming never mutates cached history');

let optimisticState = emptySession();
optimisticState.optimisticUsers.push({
  id: 'optimistic-1',
  text: '立即显示',
  steer: false,
  attachments: [],
});
assert.equal(
  buildTimeline(optimisticState).at(-1).text,
  '立即显示',
  'optimistic user message renders before the server event',
);
optimisticState = applyAgentEvent(optimisticState, event(1, 'message.user', { text: '立即显示' }));
assert.equal(
  buildTimeline(optimisticState).filter(item => item.type === 'user').length,
  1,
  'server event replaces the optimistic message',
);

let scriptState = emptySession();
for (const e of [
  event(1, 'tool.start', { id: 'script-1', name: 'codemode', script_code: "return 'hello';", script_code_truncated: true }),
  event(2, 'tool.end', { id: 'script-1', name: 'codemode', summary: '脚本调用了 0 次工具', is_error: false, script_output: 'hello' }),
]) scriptState = applyAgentEvent(scriptState, e);
const scriptTool = buildTimeline(scriptState).find(item => item.type === 'activity')?.tools[0];
assert.equal(scriptTool.scriptCode, "return 'hello';", 'timeline retains executed script code');
assert.equal(scriptTool.scriptCodeTruncated, true, 'timeline retains code truncation state');
assert.equal(scriptTool.scriptOutput, 'hello', 'timeline retains script output');

function componentSource(relative, name) {
  const filename = path.join(frontend, relative);
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = source.statements.find(statement => ts.isVariableStatement(statement) && statement.declarationList.declarations.some(d => d.name.getText(source) === name));
  return { source, body: declaration.declarationList.declarations.find(d => d.name.getText(source) === name).initializer.body };
}
const group = componentSource('components/pipeline/nodes/node/group.tsx', 'GroupNode');
const boundsDeclaration = group.body.statements.find(statement => ts.isVariableStatement(statement) && statement.declarationList.declarations.some(d => d.name.getText(group.source) === 'contentBounds'));
const groupCode = ts.transpileModule(boundsDeclaration.getText(group.source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const child = { position: { x: -20, y: 40 }, measured: { width: 150, height: 100 } };
const lookup = new Map([['group', new Map([['child', child]])]]);
const context = { id: 'group', useCallback: fn => fn, useStore: selector => selector({ parentLookup: lookup, get nodes() { throw new Error('must not scan the whole canvas'); } }), shallow: () => {} };
const bounds = () => new Function('context', `with(context){${groupCode};return contentBounds;}`)(context);
assert.deepEqual(bounds(), { left: -20, top: 40, right: 130, bottom: 140 });
lookup.set('other-group', new Map([['other', { position: { x: 999, y: 999 } }]]));
assert.deepEqual(bounds(), { left: -20, top: 40, right: 130, bottom: 140 }, 'unrelated groups do not affect resize bounds');
child.position.x = 50;
assert.equal(bounds().right, 200, 'moving a child updates its own group');

const video = componentSource('components/pipeline/nodes/node/video.tsx', 'VideoNode');
const effectStatement = video.body.statements.find(statement => ts.isExpressionStatement(statement) && statement.expression.expression?.getText(video.source) === 'useEffect');
const effect = ts.transpileModule(`(${effectStatement.expression.arguments[0].getText(video.source)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
let played = 0, paused = 0, visibility;
const element = { play: () => { played++; return Promise.resolve(); }, pause: () => { paused++; } };
const document = { hidden: false, addEventListener: (_, fn) => { visibility = fn; }, removeEventListener: (_, fn) => { assert.equal(fn, visibility); visibility = undefined; } };
const playback = (selected, hovered) => new Function('videoRef', 'document', 'selected', 'hovered', `return ${effect}`)({ current: element }, document, selected, hovered)();
let cleanup = playback(false, false);
assert.equal(played, 0, 'idle visible videos stay paused');
cleanup();
cleanup = playback(false, true);
assert.equal(played, 1, 'hover starts only the active video');
document.hidden = true;
visibility();
assert.ok(paused >= 3, 'hidden tabs pause playback');
document.hidden = false;
visibility();
assert.equal(played, 2, 'active video resumes when visible');
cleanup();
assert.equal(visibility, undefined, 'unmounted nodes remove their listener');
cleanup = playback(true, false);
assert.equal(played, 3, 'selected videos support keyboard selection');
cleanup();
console.log('Rendering performance smoke passed: cached timeline, streaming keys, interjection order, indexed group bounds and active-only video playback');

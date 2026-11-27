const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));
const superjson = require('superjson').default;

const source = ts.createSourceFile('generator-card.tsx', readFileSync(
  resolve(__dirname, '../components/pipeline/nodes/node/generator-card.tsx'), 'utf8',
), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const descendants = (node, predicate) => {
  const found = [];
  const visit = (child) => { if (predicate(child)) found.push(child); ts.forEachChild(child, visit); };
  visit(node);
  return found;
};
const component = descendants(source, (node) => ts.isVariableDeclaration(node)
  && node.name.getText(source) === 'GeneratorCard')[0].initializer;
// Execute the source callbacks and JSX expressions without mounting unrelated UI dependencies.
function evaluate(node, scope) {
  const code = ts.transpileModule(`const extracted = ${node.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  return new Function('require', 'exports', ...Object.keys(scope), `${code}\nreturn extracted;`)(require, {}, ...Object.values(scope));
}
const editor = descendants(component, (node) => ts.isJsxSelfClosingElement(node)
  && node.tagName.getText(source) === 'Editor')[0];
const attribute = (name) => editor.attributes.properties.find((node) => node.name?.getText(source) === name).initializer.expression;
const syncEffect = descendants(component, (node) => ts.isCallExpression(node)
  && node.expression.getText(source) === 'useEffect'
  && ts.isArrayLiteralExpression(node.arguments[1])
  && node.arguments[1].elements.some((element) => element.getText(source) === 'id')
  && node.arguments[1].elements.some((element) => element.getText(source) === 'initialPrompt'))[0];
assert.ok(syncEffect, 'Find the actual node prompt synchronization effect');

const replacements = [];
const editorRef = { current: { replaceText: (text) => replacements.push(text) } };
const editorValueRef = { current: '企鹅 A' };
const editorNodeIdRef = { current: 'a' };
let displayedText;
const synchronize = (id, initialPrompt) => evaluate(syncEffect.arguments[0], {
  id, initialPrompt, editorRef, editorValueRef, editorNodeIdRef,
  setEditorText: (text) => { displayedText = text; },
})();
synchronize('a', '企鹅 A');
synchronize('b', '北极熊 B');
assert.deepEqual(replacements, [], 'Switching nodes must retain the new editor rich state');
assert.equal(displayedText, '北极熊 B');
assert.equal(editorValueRef.current, '北极熊 B');
synchronize('b', '外部更新后的北极熊 B');
assert.deepEqual(replacements, ['外部更新后的北极熊 B'], 'External changes to the same node still reach its editor');

const a = { id: 'a', data: { draftText: '企鹅 A', draftState: 'rich-state-a' } };
const b = { id: 'b', data: { draftText: '北极熊 B', draftState: 'rich-state-b', production: { previzScope: 'shot', reviewStatus: 'approved' } } };
const initial = (node) => ({ id: node.id, data: node.data, initialPrompt: node.data.draftText, legacyPrompt: '', superjson });
assert.equal(evaluate(attribute('initialState'), initial(b)), 'rich-state-b');
assert.notEqual(evaluate(attribute('key'), initial(a)), evaluate(attribute('key'), initial(b)), 'Each node gets its own editor state');
const initialPrompt = descendants(component, (node) => ts.isVariableDeclaration(node)
  && node.name.getText(source) === 'initialPrompt')[0].initializer;
assert.equal(evaluate(initialPrompt, {
  data: { draftText: '', production: { prompt: '原始提示词' } }, legacyPrompt: '原始提示词',
}), '', 'Clearing the full draft must not restore the submitted prompt');

let nodes = [a, b];
const callbacks = {
  id: 'b', editorValueRef,
  setNodes: (update) => { nodes = update(nodes); },
  setEditorText() {}, setReferenceQuery() {}, setReferenceMenuPosition() {},
};
const onStateChange = evaluate(attribute('onStateChange'), callbacks);
const onTextChange = evaluate(attribute('onTextChange'), callbacks);
const unchanged = nodes;
onStateChange('rich-state-b');
onTextChange('北极熊 B', null);
assert.equal(nodes, unchanged, 'Selection/focus notifications must not rewrite the whole canvas');
assert.equal(nodes[1].data.production.reviewStatus, 'approved', 'Opening the editor must preserve review approval');
onTextChange('北极熊 B 新动作', null);
assert.notEqual(nodes, unchanged);
assert.equal(nodes[0], a, 'Edits must not alter another node');
assert.equal(nodes[1].data.draftText, '北极熊 B 新动作');
assert.equal(nodes[1].data.production.reviewStatus, 'pending');
onStateChange('new-rich-state-b');
assert.equal(nodes[1].data.draftState, 'new-rich-state-b');
nodes = [a];
onTextChange('已移除节点的迟到回调', null);
assert.deepEqual(nodes, [a], 'Late callbacks must not recreate a removed node');

const modals = ['CameraModal', 'MovementModal', 'PaletteModal', 'StyleModal'];
const modalElements = descendants(component, (node) => ts.isJsxSelfClosingElement(node)
  && modals.includes(node.tagName.getText(source)));
assert.equal(modalElements.length, 4);
for (const element of modalElements) {
  assert.ok(ts.isBinaryExpression(element.parent), 'Toolboxes are created only when selected');
  const name = element.tagName.getText(source);
  const Modal = () => null;
  const scope = { toolboxOpen: null, data: { config: {} }, setToolboxOpen() {}, confirmToolbox() {}, [name]: Modal };
  assert.equal(evaluate(element.parent, scope), false, `${name} must not mount during node selection`);
  scope.toolboxOpen = name.replace('Modal', '').toLowerCase();
  const opened = evaluate(element.parent, scope);
  assert.equal(opened.type, Modal);
  assert.equal(opened.props.open, true, `${name} remains available when opened`);
}
console.log('Generator card smoke passed: rich state on switch, external updates, no-op notifications, isolated edits, lazy toolboxes');

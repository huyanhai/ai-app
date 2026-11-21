const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require(path.resolve(__dirname, '../../backend/node_modules/typescript'));

const filename = path.resolve(__dirname, '../components/pipeline/pipeline-page.tsx');
const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const flow = source.statements.find(statement => ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => declaration.name.getText(source) === 'Flow'));
const body = flow.declarationList.declarations[0].initializer.body;
const names = new Set(['centerGeneratorNode', 'onNodeClick', 'onSelectionChange']);
const callbacks = body.statements.filter(statement => ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration => names.has(declaration.name.getText(source))));
assert.equal(callbacks.length, names.size, 'load the actual selection and centering callbacks');
const code = ts.transpileModule(callbacks.map(statement => statement.getText(source)).join('\n'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText;

const a = { id: 'a', type: 'imageNode', selected: false };
const b = { id: 'b', type: 'videoNode', selected: true };
const internal = new Map([['a', { selected: true }], ['b', { selected: false }]]);
const selections = [];
const centers = [];
const events = [];
const queries = [];
const frames = new Map();
const cancelled = [];
let frameId = 0;
let toolbarBottom = 1100;
const context = {
  useCallback: callback => callback,
  centerGeneratorFrameRef: { current: null },
  getNodes: () => [a, b],
  getInternalNode: id => internal.get(id),
  setCurrentSelectNode: node => selections.push(node),
  GENERATOR_TYPES: ['imageNode', 'videoNode', 'audioNode', 'textNode'],
  requestAnimationFrame: callback => { frames.set(++frameId, callback); return frameId; },
  cancelAnimationFrame: id => { cancelled.push(id); frames.delete(id); },
  document: { querySelector: selector => {
    queries.push(selector);
    return { getBoundingClientRect: () => selector.includes('node-toolbar') ? { top: 870, bottom: toolbarBottom } : { top: 600, bottom: 850 } };
  } },
  window: { innerWidth: 1440, innerHeight: 900, dispatchEvent: event => events.push(event.type) },
  getZoom: () => 0.64,
  screenToFlowPosition: position => position,
  setCenter: (...args) => centers.push(args),
};
const callbacksUnderTest = new Function('context', `with (context) { ${code}; return { centerGeneratorNode, onNodeClick, onSelectionChange }; }`)(context);
const click = modifiers => callbacksUnderTest.onNodeClick({ ctrlKey: false, metaKey: false, shiftKey: false, ...modifiers });
const flushFrame = () => {
  const pending = [...frames.values()];
  frames.clear();
  pending.forEach(callback => callback());
};

click();
assert.equal(selections.at(-1), a, 'show the actual current single selection before passive selection effects');
assert.equal(centers.length, 0, 'measure after the next committed frame');
internal.set('a', { selected: false });
internal.set('b', { selected: true });
click();
assert.equal(selections.at(-1), b);
assert.equal(frames.size, 1, 'rapid clicks leave one centering task');
assert.deepEqual(cancelled, [1]);
flushFrame();
assert.ok(queries.every(selector => selector.includes('"b"')), 'never measure the previous clicked node');
assert.deepEqual(centers, [[720, 850, { zoom: 0.64, duration: 0 }]], 'keep horizontal center and zoom without a 300ms slide');
assert.equal(frames.size, 0, 'centering takes one animation frame');

toolbarBottom = 870;
click();
flushFrame();
assert.equal(centers.length, 1, 'leave an input that already fits in place');
internal.set('a', { selected: true });
click();
assert.equal(selections.at(-1), null, 'a plain click on an already selected multi-selection keeps the panel hidden');
assert.equal(frames.size, 0);
for (const key of ['ctrlKey', 'metaKey', 'shiftKey']) {
  const count = selections.length;
  click({ [key]: true });
  assert.equal(selections.length, count, `${key} selection stays with React Flow`);
  assert.equal(frames.size, 0);
}
callbacksUnderTest.onSelectionChange({ nodes: [b] });
assert.equal(selections.at(-1), b, 'keyboard and modifier selection still use the existing callback');
assert.ok(events.every(type => type === 'agent:canvas-node-click'));
console.log('Node selection smoke passed: immediate selection, modifiers, multi-selection, latest-node centering and one-frame positioning');

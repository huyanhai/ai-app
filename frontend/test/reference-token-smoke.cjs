const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const workspace = resolve(__dirname, '../..');
const frontend = resolve(workspace, 'frontend');
require(resolve(workspace, 'backend/node_modules/ts-node')).register({
  transpileOnly: true,
  project: resolve(workspace, 'backend/tsconfig.json'),
  compilerOptions: { jsx: 'react-jsx', module: 'commonjs', moduleResolution: 'node' },
});
require(resolve(workspace, 'backend/node_modules/tsconfig-paths')).register({
  baseUrl: frontend,
  paths: { '@/*': ['./*'] },
});

const React = require('react');
const lexical = require('lexical');
const superjson = require('superjson').default;
const { OnChangePlugin } = require('@lexical/react/LexicalOnChangePlugin');
const { InlineTokenNode } = require('../components/pipeline/editor/nodes/inline-token');
const Editor = require('../components/pipeline/editor').default;
const { NodeType } = require('../components/pipeline/types');
const ts = require(resolve(workspace, 'backend/node_modules/typescript'));

const generatorSource = ts.createSourceFile(
  'generator-card.tsx',
  readFileSync(resolve(frontend, 'components/pipeline/nodes/node/generator-card.tsx'), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const helperNames = ['cleanReferenceLabel', 'promptReferenceLabel', 'promptReferenceAliases'];
const helpers = generatorSource.statements.filter((statement) => ts.isVariableStatement(statement)
  && statement.declarationList.declarations.some((declaration) => ts.isIdentifier(declaration.name)
    && helperNames.includes(declaration.name.text)));
assert.equal(helpers.length, helperNames.length, 'Load the actual reference helpers');
const helperCode = ts.transpileModule(helpers.map((statement) => statement.getText(generatorSource)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS },
}).outputText;
const { promptReferenceAliases } = new Function('NodeType', `${helperCode}\nreturn { promptReferenceAliases };`)(NodeType);

for (const [type, title, base, descriptions] of [
  [NodeType.SubjectNode, '北极熊（夏威夷T恤·浅黄短裤）', '北极熊', ['夏威夷T恤', '浅黄短裤']],
  [NodeType.SubjectNode, '小企鹅（蓝白配色·花衬衫版）', '小企鹅', ['蓝白配色', '花衬衫版']],
  [NodeType.ImageNode, '场景参考图｜热带阳光沙滩（3D电影质感）', '热带阳光沙滩', ['3D电影质感']],
]) {
  const aliases = promptReferenceAliases({ id: base, type, data: { title, ...(type === NodeType.SubjectNode ? { name: title } : {}) } });
  assert.ok(aliases.includes(base), 'Keep the main asset name');
  assert.ok(aliases.includes(title.replace(/^场景参考图｜/, '')), 'Keep the full asset name');
  for (const description of descriptions) assert.ok(!aliases.includes(description), `${description} is descriptive text, not an asset alias`);
}
assert.deepEqual(promptReferenceAliases({ id: 'shorts', type: NodeType.ImageNode, data: { title: '浅黄短裤' } }), ['浅黄短裤']);

const createEditor = () => lexical.createEditor({
  namespace: 'reference-token-smoke',
  nodes: [InlineTokenNode],
  onError(error) { throw error; },
});

function changeHandler(editor, options) {
  const useRef = React.useRef;
  const useImperativeHandle = React.useImperativeHandle;
  let refIndex = 0;
  const ref = { current: null };
  let tree;
  try {
    // Render only the real Editor event handlers; Lexical below uses its actual state engine.
    React.useRef = () => ({ current: refIndex++ === 0 ? editor : null });
    React.useImperativeHandle = (target, create) => { target.current = create(); };
    tree = Editor.render({ onSubmit() {}, images: [], initialState: '', ...options }, ref);
  } finally {
    React.useRef = useRef;
    React.useImperativeHandle = useImperativeHandle;
  }
  const find = (element) => {
    if (!element || typeof element !== 'object') return;
    if (element.type === OnChangePlugin) return element.props.onChange;
    for (const child of React.Children.toArray(element.props?.children)) {
      const handler = find(child);
      if (handler) return handler;
    }
  };
  const onChange = find(tree);
  assert.equal(typeof onChange, 'function');
  return { onChange: () => onChange(editor.getEditorState()), ref };
}

const editor = createEditor();
editor.update(() => {
  lexical.$getRoot().append(lexical.$createParagraphNode().append(
    lexical.$createTextNode('主角：'),
    new InlineTokenNode({ id: 'penguin', kind: 'subject', label: '企鹅', referenceKind: 'subject', url: '/penguin.png' }, { current: null }),
    lexical.$createTextNode(' 和 '),
    new InlineTokenNode({ id: 'bear', kind: 'subject', label: '北极熊', referenceKind: 'subject', url: '/bear.png' }, { current: null }),
    lexical.$createTextNode('争夺椰子'),
  ));
}, { discrete: true });

let text;
let state;
const options = {
  serializeToken: (token) => `[${token.label}]`,
  onTextChange(value) { text = value; },
  onStateChange(value) { state = value; },
};
const handlers = changeHandler(editor, options);
handlers.onChange();
assert.equal(text, '主角：[企鹅] 和 [北极熊]争夺椰子');
assert.equal(handlers.ref.current.getSerializedText(), text);
assert.equal(handlers.ref.current.getContent().tokens.length, 2);

const reopened = createEditor();
reopened.setEditorState(reopened.parseEditorState(superjson.parse(state)));
const reopenedHandlers = changeHandler(reopened, options);
reopenedHandlers.onChange();
assert.equal(text, '主角：[企鹅] 和 [北极熊]争夺椰子');
assert.equal(reopenedHandlers.ref.current.getSerializedText(), text);
assert.equal(reopenedHandlers.ref.current.getContent().tokens.length, 2);

reopened.update(() => {
  lexical.$getRoot().getFirstChild().getLastChild().setTextContent('共同争夺椰子');
}, { discrete: true });
reopenedHandlers.onChange();
assert.equal(text, '主角：[企鹅] 和 [北极熊]共同争夺椰子');
assert.equal(reopenedHandlers.ref.current.getContent().tokens.length, 2);

changeHandler(reopened, { onTextChange(value) { text = value; } }).onChange();
assert.equal(text, '主角： 和 共同争夺椰子', 'Editors without a token serializer retain their plain-text behavior');
console.log('Reference token smoke passed: aliases, names, saved state, reopen, edits, plain-text compatibility');

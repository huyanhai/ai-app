const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));
const { Component, Fragment } = require('react');

function parse(file) {
  return ts.createSourceFile(file, readFileSync(resolve(__dirname, '..', file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function find(node, predicate) {
  if (predicate(node)) return node;
  let match;
  ts.forEachChild(node, child => { match ??= find(child, predicate); });
  return match;
}
function evaluate(node, source, context) {
  const code = ts.transpileModule(`const extracted = ${node.getText(source).replace(/^export\s+/, '')};`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  return new Function('context', 'require', 'exports', `with (context) { ${code}; return extracted; }`)(context, require, {});
}

const source = parse('components/stage/scene.tsx');
const pending = new Promise(() => {});
const failed = new Error('Motion endpoint responded with 503');
const base = { animations: [] };
const motion = { animations: [{ duration: 2 }] };
const loaded = new Map([
  ['/model.fbx', base], ['/model.glb', { scene: base }],
  ['/failed.fbx', failed], ['/pending.fbx', pending], ['/working.fbx', motion],
]);
const frames = [];
let invalidations = 0;
const context = {
  Component, Fragment, Suspense: Symbol('suspense'), Html: 'html', Canvas: 'canvas',
  NormalizedModel: props => ({ renderedModel: props }), World: () => ({ world: true }),
  useFBX: Object.assign(url => {
    const resource = loaded.get(url);
    if (resource instanceof Error || resource instanceof Promise) throw resource;
    assert.ok(resource, `Unexpected resource: ${url}`);
    return resource;
  }, { preload() {} }),
  useGLTF: url => loaded.get(url),
  useRef: current => ({ current }), useState: initial => [initial, () => {}],
  useMemo: create => create(), useCallback: callback => callback, useEffect: effect => effect(),
  useProgress: () => ({ active: false }), useFrame: frame => frames.push(frame),
  useThree: selector => selector({ invalidate: () => { invalidations++; } }),
  THREE: { ACESFilmicToneMapping: 4 },
};
for (const name of ['SceneResourceBoundary', 'ResourceWarning', 'FBXMotionModel', 'FBXImportedModel', 'GLTFImportedModel', 'PreloadFBX', 'PreloadGLTF', 'SceneReady', 'StageScene']) {
  const declaration = source.statements.find(node => node.name?.text === name);
  assert.ok(declaration, `Find the actual ${name}`);
  context[name] = evaluate(declaration, source, context);
}

// Render the actual resource wrappers; substitute WebGL and React scheduling only.
function render(node) {
  if (Array.isArray(node)) return node.flatMap(render);
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node !== 'object' || !node.type) return [node];
  if (node.type === context.SceneResourceBoundary) {
    const boundary = new node.type(node.props);
    try { return render(boundary.render()); }
    catch (error) {
      if (error instanceof Promise) throw error;
      boundary.state = node.type.getDerivedStateFromError(error);
      boundary.componentDidCatch(error);
      return render(boundary.render());
    }
  }
  if (node.type === context.Suspense) {
    try { return render(node.props.children); }
    catch (error) {
      if (!(error instanceof Promise)) throw error;
      return render(node.props.fallback);
    }
  }
  return typeof node.type === 'function' ? render(node.type(node.props)) : render(node.props.children);
}

for (const [name, url] of [['FBXImportedModel', '/model.fbx'], ['GLTFImportedModel', '/model.glb']]) {
  const props = { url, name: '角色', motionUrl: '/failed.fbx', motionTime: 1, appearance: { opacity: 70 } };
  const failedTree = context[name](props);
  const fallback = render(failedTree);
  assert.equal(fallback.find(item => item.renderedModel)?.renderedModel.model, base, `${name} keeps the loaded character after an unavailable motion`);
  assert.ok(fallback.some(item => typeof item === 'string' && item.includes('动作无法加载')), `${name} explains the static fallback`);
  assert.equal(fallback.find(item => item.renderedModel).renderedModel.appearance.opacity, 70);
  const waiting = render(context[name]({ ...props, motionUrl: '/pending.fbx' }));
  assert.equal(waiting.find(item => item.renderedModel).renderedModel.motion, undefined);
  assert.equal(waiting.some(item => typeof item === 'string' && item.includes('无法加载')), false, 'Pending resources do not show a failure warning');
  const recoveredTree = context[name]({ ...props, motionUrl: '/working.fbx' });
  assert.notEqual(recoveredTree.key, failedTree.key, 'Changing the resource URL remounts a failed boundary');
  assert.equal(render(recoveredTree).find(item => item.renderedModel).renderedModel.motion, motion, `${name} resumes animation for a valid replacement`);
}

const stage = parse('components/stage/director-stage.tsx');
const readyPromise = find(stage, node => ts.isVariableDeclaration(node) && node.name.getText(stage) === 'ready').initializer;
const exportScene = find(stage, node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(stage) === 'StageScene'
  && node.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'canvasClassName' && attribute.initializer?.text === 'stage-export-canvas'));
const exportCallback = (name, scope) => evaluate(exportScene.attributes.properties.find(attribute => attribute.name?.getText(stage) === name).initializer.expression, stage, scope);

async function checkExport(motionUrl, shouldFail) {
  frames.length = 0;
  const exportReady = { current: null };
  const timers = new Set();
  const scope = {
    exportReady,
    window: { setTimeout: callback => { timers.add(callback); return callback; } },
    clearTimeout: timer => timers.delete(timer),
  };
  const ready = evaluate(readyPromise, stage, scope);
  let readyCalls = 0, errorCalls = 0;
  const onReady = exportCallback('onReady', scope);
  const onError = exportCallback('onError', scope);
  const result = render(context.StageScene({
    settings: {}, objects: [{ id: 'character', type: 'character', modelUrl: '/model.fbx', modelFormat: 'fbx', actions: [{ motionUrl }] }],
    selectedId: '', tool: 'select', preview: true,
    onReady: () => { readyCalls++; onReady(); }, onError: error => { errorCalls++; onError(error); },
  }));
  assert.ok(result.some(item => item.world), 'The editable scene survives preload failure');
  if (shouldFail) {
    await assert.rejects(ready, /导出资源加载失败/);
    assert.equal(readyCalls, 0, 'Failed preload cannot start a partial recording');
    assert.equal(errorCalls, 1, 'Preload failure rejects export immediately');
    assert.equal(frames.length, 0, 'Readiness tracking is inside the preload error boundary');
  } else {
    assert.equal(frames.length, 1);
    frames[0](); frames[0]();
    assert.equal(readyCalls, 0, 'Export waits until the loaded scene has drawn three frames');
    frames[0](); frames[0]();
    await ready;
    assert.equal(readyCalls, 1, 'Successful readiness is reported only once');
    assert.equal(errorCalls, 0);
  }
  assert.equal(exportReady.current, null);
  assert.equal(timers.size, 0, 'Settling export clears the resource timeout');
}

(async () => {
  await checkExport('/failed.fbx', true);
  await checkExport('/working.fbx', false);
  assert.ok(invalidations > 0);
  console.log('Stage resource fallback and export readiness smoke checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });

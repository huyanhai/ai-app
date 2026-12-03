const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));
const THREE = require('three');

function loadModule(relative) {
  const source = readFileSync(resolve(__dirname, '..', relative), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(require, module, module.exports);
  return module.exports;
}
function parse(relative) {
  const filename = resolve(__dirname, '..', relative);
  return ts.createSourceFile(filename, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function descendants(node, predicate) {
  const found = [];
  const visit = child => { if (predicate(child)) found.push(child); ts.forEachChild(child, visit); };
  visit(node);
  return found;
}
function evaluate(node, source, context) {
  const code = ts.transpileModule(`const extracted = ${node.getText(source)};`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  return new Function('context', 'require', 'exports', `with (context) { ${code}; return extracted; }`)(context, require, {});
}
function callbacks(source, componentName, names, context) {
  const component = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === componentName);
  assert.ok(component, `Find ${componentName}`);
  const declarations = component.body.statements.filter(statement => ts.isVariableStatement(statement)
    && statement.declarationList.declarations.some(declaration => names.includes(declaration.name.getText(source))));
  assert.equal(declarations.length, names.length, `Load the actual ${componentName} callbacks`);
  const code = ts.transpileModule(declarations.map(node => node.getText(source)).join('\n'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function('context', `with (context) { ${code}; return { ${names.join(', ')} }; }`)(context);
}
function pointClose(actual, expected, message) {
  assert.ok(actual && actual.length === expected.length && actual.every((value, axis) => Math.abs(value - expected[axis]) < 0.000001), `${message}: ${JSON.stringify(actual)}`);
}
const object = (id, type = 'prop', patch = {}) => ({ id, type, name: id, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], locked: false, ...patch });
const { CAMERA_SHOTS, getSubjectCameraView, getAssetDropPosition, readDraggedAsset } = loadModule('components/stage/camera-shots.ts');

for (const type of ['character', 'prop', 'camera']) {
  assert.deepEqual(readDraggedAsset(JSON.stringify({ type, name: '素材', modelUrl: 'untrusted', locked: true })), { type, name: '素材' }, 'Drag payloads retain only supported fields');
}
for (const value of ['', 'null', '{}', '[]', 'invalid json', JSON.stringify({ type: 'script', name: '素材' }), JSON.stringify({ type: 'prop', name: 12 }), JSON.stringify({ type: 'prop', name: '  ' }), JSON.stringify({ type: 'prop', name: 'a'.repeat(129) })]) {
  assert.equal(readDraggedAsset(value), null, `Reject an invalid drag payload: ${value.slice(0, 60)}`);
}
assert.equal(readDraggedAsset(JSON.stringify({ type: 'prop', name: 'a'.repeat(128) })).name.length, 128);

const view = { position: [0, 5, 5], target: [0, 0, 0], fov: 50 };
const originalView = structuredClone(view);
pointClose(getAssetDropPosition(view, 800, 600, 400, 300), [0, 0, 0], 'The center drop ray reaches the ground target');
const right = getAssetDropPosition(view, 800, 600, 600, 300);
assert.ok(right && right[0] > 0 && Math.abs(right[1]) < 0.000001, 'A right-side drop stays on the ground to the right');
for (const [width, height] of [[0, 600], [800, 0], [-1, 600], [800, -1]]) assert.equal(getAssetDropPosition(view, width, height, 0, 0), null);
assert.equal(getAssetDropPosition({ position: [0, 1, 0], target: [0, 1, -1], fov: 50 }, 800, 600, 400, 300), null, 'A horizon ray cannot place a ground asset');
assert.equal(getAssetDropPosition({ position: [0, 5, 205], target: [0, 0, 200], fov: 50 }, 800, 600, 400, 300), null, 'Drops outside the scene range are rejected');
assert.deepEqual(view, originalView, 'Ray projection does not mutate the director view');

const subject = object('subject', 'character', { position: [10, 2, 20], rotation: [0, Math.PI / 2, 0], scale: [-2, 1, 0.5] });
const originalSubject = structuredClone(subject);
const front = getSubjectCameraView(subject, '正面中景');
pointClose(front.target, [10, 4, 20], 'Scaled character framing aims at the torso');
pointClose(front.position, [17.2, 4.6, 20], 'Front framing follows subject rotation and absolute scale');
assert.equal(front.fov, 50);
const back = getSubjectCameraView(subject, '背面中景');
assert.ok(back.position[0] < back.target[0], 'Back framing uses the opposite side of the rotated subject');
const overhead = getSubjectCameraView(subject, '俯拍全景');
assert.ok(overhead.position[1] > front.position[1], 'Overhead framing raises the camera');
const low = getSubjectCameraView(object('small', 'prop', { scale: [0.01, 0.01, 0.01] }), '低角度仰拍');
assert.ok(low.position[1] >= 0.1, 'Low-angle framing keeps the camera above ground');
for (const shot of CAMERA_SHOTS) assert.ok(getSubjectCameraView(subject, shot.name).position.every(Number.isFinite), `${shot.name} produces a finite view`);
assert.deepEqual(getSubjectCameraView(subject, 'unknown'), front, 'Unknown persisted shot names retain a usable default');
assert.deepEqual(subject, originalSubject, 'Shot framing never mutates its subject');

const stage = parse('components/stage/director-stage.tsx');
for (const [name, label] of [['agentDocked', 'The Director opens in floating mode'], ['agentExpanded', 'The default floating Agent opens as the compact composer']]) {
  const state = descendants(stage, node => ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name)
    && node.name.elements[0]?.name.getText(stage) === name)[0];
  assert.equal(state.initializer.getText(stage), 'useState(false)', label);
}
const stageAgent = descendants(stage, node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(stage) === 'StageAgentPanel')[0];
const onDockedChange = stageAgent.attributes.properties.find(attribute => attribute.name?.getText(stage) === 'onDockedChange').initializer.expression;
const agentMode = { docked: null, expanded: null };
agentMode.setAgentDocked = value => { agentMode.docked = value; };
agentMode.setAgentExpanded = value => { agentMode.expanded = value; };
const changeAgentMode = evaluate(onDockedChange, stage, agentMode);
changeAgentMode(false);
assert.equal(agentMode.docked, false);
assert.equal(agentMode.expanded, false, 'Floating mode returns to the compact composer');
changeAgentMode(true);
assert.equal(agentMode.docked, true);
assert.equal(agentMode.expanded, true, 'Docked sidebar mode opens the full conversation');
const state = {
  objects: [object('camera-a', 'camera'), object('subject', 'character'), object('prop')],
  selectedId: '', activeCameraId: 'camera-a', mainCameraId: 'camera-a', storyboardPreview: true, cameraShot: null, pendingAsset: null,
  pathDraft: { points: [] }, cameraPresetDraft: {}, previewOpen: false, splitPreview: false, cameraMenuOpen: true, dirty: false, currentTime: 2,
  directorView: { current: view }, crypto: { randomUUID: (() => { let id = 0; return () => `test-${++id}`; })() },
  getSubjectCameraView, getCharacterPosition: () => [3, 0, 4],
  get selectedObject() { return this.objects.find(item => item.id === this.selectedId); },
};
for (const key of ['objects', 'selectedId', 'activeCameraId', 'cameraShot', 'pendingAsset', 'pathDraft', 'cameraPresetDraft', 'previewOpen', 'splitPreview', 'cameraMenuOpen', 'dirty', 'toast', 'storyboardPreview']) {
  state[`set${key[0].toUpperCase()}${key.slice(1)}`] = value => { state[key] = typeof value === 'function' ? value(state[key]) : value; };
}
const actions = callbacks(stage, 'DirectorStage', ['addCamera', 'beginAddAsset', 'selectObject', 'confirmCameraShot', 'closePreview', 'toggleSplitPreview'], state);
Object.assign(state, actions);
actions.beginAddAsset('camera', '当前视角');
const currentCamera = state.objects.at(-1);
assert.equal(currentCamera.type, 'camera');
assert.equal(currentCamera.name, '机位 2');
assert.deepEqual(currentCamera.position, view.position);
assert.deepEqual(currentCamera.target, view.target);
assert.equal(state.selectedId, currentCamera.id);
assert.equal(state.activeCameraId, currentCamera.id);
assert.equal(state.previewOpen, true);
assert.equal(state.dirty, true);
assert.equal(state.pendingAsset, null);
assert.equal(state.pathDraft, null);
assert.equal(state.cameraPresetDraft, null);

state.mainCameraId = currentCamera.id;
actions.selectObject('prop');
assert.equal(state.selectedId, 'prop');
assert.equal(state.activeCameraId, currentCamera.id, 'Selecting a subject does not change the active preview camera');
const previewCamera = descendants(stage, node => ts.isVariableDeclaration(node) && node.name.getText(stage) === 'previewCamera')[0].initializer;
assert.equal(evaluate(previewCamera, stage, state).id, currentCamera.id, 'The rendered preview uses the independent active camera');
actions.selectObject('camera-a');
assert.equal(state.activeCameraId, 'camera-a', 'Selecting a camera explicitly changes the preview camera');
assert.equal(state.mainCameraId, currentCamera.id, 'Object selection retains the independently selected main viewpoint');
const beforePreset = state.objects.length;
actions.beginAddAsset('camera', '正面特写');
assert.equal(state.cameraShot, '正面特写');
assert.equal(state.selectedId, '');
actions.confirmCameraShot();
assert.equal(state.objects.length, beforePreset, 'A preset waits for a subject');
actions.selectObject('camera-a');
assert.equal(state.selectedId, '', 'A camera cannot become another camera preset subject');
actions.selectObject('subject');
actions.confirmCameraShot();
const presetCamera = state.objects.at(-1);
assert.equal(state.objects.length, beforePreset + 1);
assert.equal(presetCamera.name, '正面特写');
pointClose(presetCamera.target, [3, 1, 4], 'Preset creation frames the subject at the current animated position');
assert.equal(state.activeCameraId, presetCamera.id);
assert.equal(state.cameraShot, null);
const cancel = descendants(stage, node => ts.isJsxAttribute(node) && node.name.getText(stage) === 'aria-label'
  && node.initializer && ts.isStringLiteral(node.initializer) && node.initializer.text === '取消添加机位')[0].parent.properties.find(node => node.name?.getText(stage) === 'onClick').initializer.expression;
actions.beginAddAsset('camera', '背面中景');
evaluate(cancel, stage, state)();
assert.equal(state.cameraShot, null);
assert.equal(state.objects.length, beforePreset + 1, 'Cancelling a shot never creates a camera');
actions.beginAddAsset('prop', '立方体');
assert.deepEqual(state.pendingAsset, { type: 'prop', name: '立方体' });
assert.equal(state.cameraShot, null, 'Beginning ordinary asset placement clears the shot workflow');
actions.toggleSplitPreview();
assert.equal(state.splitPreview, true);
assert.equal(state.cameraMenuOpen, false);
actions.toggleSplitPreview();
assert.equal(state.splitPreview, false, 'A second toggle exits split preview');
actions.toggleSplitPreview();
actions.closePreview();
assert.equal(state.previewOpen, false);
assert.equal(state.splitPreview, false, 'Collapsing preview also exits split mode');
state.objects = [];
state.activeCameraId = '';
actions.beginAddAsset('camera', '机位');
assert.equal(state.objects.length, 1, 'A current-view camera can be created without a subject or existing camera');
assert.equal(state.objects[0].name, '机位 1');

const cameraA = object('camera-a', 'camera', { position: [0, 1.6, 4], target: [0, 1, 0] });
const cameraB = object('camera-b', 'camera', { position: [6, 2, 5], target: [0, 1, 0], cameraPath: [[4, 2, 5]] });
const exportState = { objects: [cameraA, cameraB, object('prop')], selectedId: 'prop', activeCameraId: cameraB.id };
const exportScene = descendants(stage, node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(stage) === 'StageScene'
  && node.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'canvasClassName'
    && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === 'stage-export-canvas'))[0];
assert.ok(exportScene, 'Find the actual recording scene');
const exportCameraSelection = exportScene.attributes.properties.find(node => node.name?.getText(stage) === 'selectedId').initializer.expression;
assert.equal(evaluate(exportCameraSelection, stage, { ...exportState, exportCamera: evaluate(descendants(stage, node => ts.isVariableDeclaration(node) && node.name.getText(stage) === "exportCamera")[0].initializer, stage, { ...exportState, exportConfig: null, previewCamera: evaluate(previewCamera, stage, exportState) }) }), cameraB.id,
  'Recording keeps camera B active while a prop is selected');

const stateModule = parse('components/stage/state.ts');
const aspectValue = evaluate(descendants(stateModule, node => ts.isVariableDeclaration(node) && node.name.getText(stateModule) === 'aspectValue')[0].initializer, stateModule, {});
const hiddenCamera = { ...cameraB, visible: false, aspectRatio: '9:16', fov: 72.36 };
const mainViewState = {
  objects: [cameraA, hiddenCamera, object('prop')], sceneObjects: [cameraA, hiddenCamera, object('prop')],
  selectedId: 'prop', activeCameraId: cameraA.id, mainCameraId: null, search: 'no matching objects', sceneTime: 1.5,
  viewportSize: { width: 1200, height: 800 }, pendingAsset: null, cameraShot: null, pathDraft: null, cameraPresetDraft: null,
  aspectValue, getAnimatedStageObject: (camera, time) => ({ ...camera, fov: camera.fov + time }),
};
mainViewState.setMainCameraId = value => { mainViewState.mainCameraId = value; };
const mainViewValues = (patch = {}) => callbacks(stage, 'DirectorStage', ['mainCamera', 'animatedMainCamera', 'mainCameraAspect', 'viewfinderWidth', 'viewfinderSize'], { ...mainViewState, ...patch });
const mainViewContent = descendants(stage, node => ts.isJsxElement(node) && node.openingElement.tagName.getText(stage) === 'DropdownMenuContent'
  && node.openingElement.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'aria-label'
    && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === '主视角'))[0];
assert.ok(mainViewContent, 'Find the actual main-view dropdown');
const mainViewGroup = descendants(mainViewContent, node => ts.isJsxElement(node) && node.openingElement.tagName.getText(stage) === 'DropdownMenuRadioGroup')[0];
const mainViewAttribute = (name, scope) => evaluate(mainViewGroup.openingElement.attributes.properties.find(attribute => attribute.name?.getText(stage) === name).initializer.expression, stage, scope);
const chooseMainView = mainViewAttribute('onValueChange', mainViewState);
chooseMainView(cameraB.id);
assert.equal(mainViewState.mainCameraId, cameraB.id);
assert.equal(mainViewState.selectedId, 'prop', 'Changing the main viewpoint preserves the selected object');
assert.equal(mainViewState.activeCameraId, cameraA.id, 'Changing the main viewpoint preserves the floating preview camera');
const mainView = mainViewValues();
assert.equal(mainView.mainCamera, hiddenCamera, 'Main-view selection includes a camera whose model is hidden');
assert.equal(mainView.animatedMainCamera.fov, hiddenCamera.fov + mainViewState.sceneTime, 'The main viewpoint evaluates its camera at the scene playback time');
assert.equal(mainViewAttribute('value', mainView), cameraB.id);
const cameraOptions = mainViewGroup.children.find(child => ts.isJsxExpression(child) && child.expression && ts.isCallExpression(child.expression)).expression;
const options = evaluate(cameraOptions, stage, { ...mainViewState, DropdownMenuRadioItem: 'camera-option', Camera: 'camera-icon' });
assert.deepEqual(options.map(option => option.props.value), [cameraA.id, cameraB.id], 'The main-view dropdown lists every camera regardless of object search or model visibility');
const viewfinder = descendants(stage, node => ts.isJsxElement(node)
  && node.openingElement.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'data-testid'
    && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === 'camera-viewfinder'))[0];
assert.ok(viewfinder, 'Find the actual main camera framing overlay');
const viewfinderStyle = evaluate(viewfinder.openingElement.attributes.properties.find(attribute => attribute.name?.getText(stage) === 'style').initializer.expression, stage, mainView);
pointClose([viewfinderStyle.width, viewfinderStyle.height], [mainView.viewfinderSize.width, mainView.viewfinderSize.height], 'The visible framing overlay matches the camera viewfinder dimensions');
const mainFovLabel = descendants(viewfinder, node => ts.isJsxElement(node)
  && node.openingElement.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'data-testid'
    && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === 'camera-view-fov'))[0];
const mainFovValue = mainFovLabel.children.find(child => ts.isJsxExpression(child)).expression;
assert.equal(evaluate(mainFovValue, stage, mainView), 73.9, 'The visible FOV follows the animated main camera value');
const exitMainPreview = descendants(viewfinder, node => ts.isJsxElement(node) && node.openingElement.tagName.getText(stage) === 'button'
  && node.children.some(child => ts.isJsxText(child) && child.text.trim() === '退出预览'))[0];
evaluate(exitMainPreview.openingElement.attributes.properties.find(attribute => attribute.name?.getText(stage) === 'onClick').initializer.expression, stage, mainViewState)();
assert.equal(mainViewState.mainCameraId, null, 'Exiting the framing overlay returns to the director viewpoint');
chooseMainView(cameraB.id);

const mainScene = descendants(stage, node => ts.isVariableDeclaration(node) && node.name.getText(stage) === 'scene')[0];
const mainSceneElement = descendants(mainScene, node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(stage) === 'StageScene')[0];
const selectMainObject = () => {}, transformMainObject = () => {};
const mainSceneScope = {
  ...mainViewState, ...mainView, directorView: { current: structuredClone(view) }, selectObject: selectMainObject,
  transformObject: transformMainObject, mode: 'static',
};
const mainSceneAttribute = (name, scope = mainSceneScope) => evaluate(mainSceneElement.attributes.properties.find(attribute => attribute.name?.getText(stage) === name).initializer.expression, stage, scope);
assert.equal(mainSceneAttribute('selectedId'), cameraB.id, 'The main scene renders the explicitly selected camera rather than the selected prop');
assert.equal(mainSceneAttribute('preview'), true);
assert.deepEqual(mainSceneAttribute('viewfinder'), mainView.viewfinderSize);
assert.equal(mainSceneAttribute('directorView'), mainSceneScope.directorView.current, 'The main scene receives the saved director viewpoint for restoration');
assert.equal(mainSceneAttribute('currentTime'), mainViewState.sceneTime, 'The main camera continues following scene playback');
for (const name of ['onViewChange', 'onSelect', 'onTransform']) assert.equal(mainSceneAttribute(name), undefined, `${name} cannot edit the scene or director viewpoint in camera mode`);
assert.equal(mainSceneAttribute('poseMode'), false, 'Camera preview does not enable pose editing');
chooseMainView('director');
assert.equal(mainViewState.mainCameraId, null);
const directorSceneScope = { ...mainSceneScope, ...mainViewValues() };
assert.equal(mainSceneAttribute('preview', directorSceneScope), false);
assert.equal(mainSceneAttribute('viewfinder', directorSceneScope), undefined);
assert.equal(mainSceneAttribute('selectedId', directorSceneScope), 'prop');
assert.equal(mainSceneAttribute('onSelect', directorSceneScope), selectMainObject);
assert.equal(mainSceneAttribute('onTransform', directorSceneScope), transformMainObject);
const restoredView = { position: [3, 4, 5], target: [1, 2, 3], fov: 63 };
mainSceneAttribute('onViewChange', directorSceneScope)(restoredView);
assert.equal(directorSceneScope.directorView.current, restoredView, 'Director navigation resumes updating only its saved viewpoint');

for (const aspectRatio of ['16:9', '9:16']) {
  for (const [width, height] of [[1200, 800], [420, 300], [220, 180]]) {
    const framing = mainViewValues({ mainCameraId: cameraB.id, sceneObjects: [{ ...hiddenCamera, aspectRatio }], viewportSize: { width, height } });
    const frame = framing.viewfinderSize;
    assert.ok(frame.width > 0 && frame.height > 0 && Number.isFinite(frame.width + frame.height), 'Viewfinder dimensions remain positive and finite');
    pointClose([frame.width / frame.height], [aspectValue(aspectRatio)], `${aspectRatio} retains its exact framing in a ${width}×${height} viewport`);
    assert.ok((width - frame.width) / 2 >= 80 - 0.000001 && (height - frame.height) / 2 >= 72 - 0.000001,
      'Wide, narrow and short viewports retain space for the surrounding controls');
  }
}
chooseMainView(cameraB.id);
mainViewState.focusKey = 3;
mainViewState.setFocusKey = value => { mainViewState.focusKey = value(mainViewState.focusKey); };
mainViewState.selectObject = id => { mainViewState.selectedId = id; };
const focusObject = descendants(stage, node => ts.isJsxOpeningElement(node) && node.tagName.getText(stage) === 'IconButton'
  && node.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'label'
    && ts.isJsxExpression(attribute.initializer) && ts.isTemplateExpression(attribute.initializer.expression)
    && attribute.initializer.expression.head.text === '聚焦选中对象 '))[0];
evaluate(focusObject.attributes.properties.find(attribute => attribute.name?.getText(stage) === 'onClick').initializer.expression, stage, { ...mainViewState, object: object('focus-prop') })();
assert.equal(mainViewState.mainCameraId, null, 'Focusing an object leaves camera preview before moving the director viewpoint');
assert.equal(mainViewState.selectedId, 'focus-prop');
assert.equal(mainViewState.focusKey, 4);

const { getCameraPathOrigin, getCameraValue } = loadModule('components/stage/camera.ts');
const keydownCallbacks = descendants(stage, node => ts.isVariableDeclaration(node) && node.name.getText(stage) === 'onKeyDown').map(node => node.initializer);
assert.equal(keydownCallbacks.length, 3, 'Exercise all actual stage keyboard handlers');
const keyboardEdits = { transforms: [], updates: [], deletions: 0 };
const keyboardState = {
  mainCamera: hiddenCamera, mainCameraId: hiddenCamera.id, selectedObject: hiddenCamera, objects: [cameraA, hiddenCamera],
  currentTime: 0, mode: 'dynamic', shots: [{ cameraId: hiddenCamera.id }], playing: false, storyboardPreview: false, tool: 'translate',
  historyOpen: false, agentBusy: false, exporting: false, documentState: { loaded: true }, timelineSelectionActive: false,
  rotationLocked: false, hasCharacterActions: false, hasCameraMovement: true, getCameraValue,
  document: { querySelector: () => null },
  TOOL_ITEMS: evaluate(descendants(stage, node => ts.isVariableDeclaration(node) && node.name.getText(stage) === 'TOOL_ITEMS')[0].initializer, stage,
    { MousePointer2: null, Move3D: null, Rotate3D: null, Scaling: null }),
  updateObject: (id, value) => keyboardEdits.updates.push({ id, value }),
  transformObject: (id, value) => keyboardEdits.transforms.push({ id, value }),
  deleteObject: () => { keyboardEdits.deletions++; },
  useCallback: callback => callback,
};
for (const key of ['tool', 'playing', 'storyboardPreview', 'viewMenuOpen', 'mainCameraId', 'pendingAsset', 'cameraShot', 'cameraMenuOpen', 'splitPreview', 'pathDraft', 'pathActionOpen', 'actionObjectId', 'freeCameraMovement', 'cameraPresetDraft', 'cameraPresetCameraId']) {
  keyboardState[`set${key[0].toUpperCase()}${key.slice(1)}`] = value => { keyboardState[key] = typeof value === 'function' ? value(keyboardState[key]) : value; };
}
const dispatchStageKey = key => {
  const scope = { ...keyboardState, ...callbacks(stage, 'DirectorStage', ['dropToGround'], keyboardState) };
  const event = { key, code: key === ' ' ? 'Space' : '', shiftKey: false, ctrlKey: false, metaKey: false,
    target: { tagName: 'DIV', isContentEditable: false, closest: () => null }, prevented: false,
    preventDefault() { this.prevented = true; } };
  keydownCallbacks.forEach(callback => evaluate(callback, stage, scope)(event));
  return event;
};
const originalKeyboardCamera = structuredClone(hiddenCamera);
for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'g', 'G', 'Delete', 'Backspace', '0', '1', '2', '3']) dispatchStageKey(key);
callbacks(stage, 'DirectorStage', ['dropToGround'], keyboardState).dropToGround();
assert.deepEqual(keyboardEdits, { transforms: [], updates: [], deletions: 0 }, 'Camera preview blocks movement, grounding and deletion shortcuts, including direct grounding actions');
assert.equal(keyboardState.tool, 'translate', 'Camera preview ignores object tool shortcuts');
assert.deepEqual(hiddenCamera, originalKeyboardCamera, 'Preview keyboard commands preserve the stored camera');
assert.equal(dispatchStageKey(' ').prevented, true);
assert.equal(keyboardState.playing, true, 'Space still starts playback while previewing a camera');
assert.equal(keyboardState.storyboardPreview, true);
dispatchStageKey(' ');
assert.equal(keyboardState.playing, false, 'Space still pauses camera preview playback');
dispatchStageKey('Escape');
assert.equal(keyboardState.mainCameraId, null, 'Escape still exits the main camera preview');
keyboardState.mainCamera = undefined;
dispatchStageKey('ArrowRight');
assert.equal(keyboardEdits.transforms.length, 1, 'Director mode restores object movement shortcuts');
pointClose(keyboardEdits.transforms[0].value.position, [6.1, 2, 5], 'Restored movement changes the selected object by one normal step');
dispatchStageKey('g');
assert.equal(keyboardEdits.updates.length, 1, 'Director mode restores grounding shortcuts');
assert.equal(keyboardEdits.updates[0].value.position[1], 0.85);
dispatchStageKey('2');
assert.equal(keyboardState.tool, 'rotate', 'Director mode restores object tool shortcuts');
dispatchStageKey('Delete');
dispatchStageKey('Backspace');
assert.equal(keyboardEdits.deletions, 2, 'Director mode restores both object deletion shortcuts');

const curveState = {
  objects: [object('curve-camera', 'camera', { cameraKeyframes: {
    position: [{ time: 0, value: [0, 1, 4], easing: 'ease-in', motionId: 'move' }, { time: 2, value: [2, 1, 4] }],
    target: [{ time: 0, value: [0, 1, 0] }, { time: 2, value: [1, 1, 0] }],
  } })], keyframeTime: 0,
  get selectedObject() { return this.objects[0]; },
};
curveState.updateObject = (id, next) => { curveState.objects = curveState.objects.map(item => item.id === id ? next : item); };
const curveActions = callbacks(stage, 'DirectorStage', ['changeCameraEasing', 'changeCameraValue', 'transformObject'], curveState);
curveActions.changeCameraEasing('curve-camera', 'target', 0, [0.65, 0, 0.35, 1]);
assert.deepEqual(curveState.objects[0].cameraKeyframes.target[0].easing, [0.65, 0, 0.35, 1]);
assert.equal(curveState.objects[0].cameraKeyframes.position[0].easing, 'ease-in', 'Target curve leaves position curve intact');
curveActions.changeCameraValue('position', [1, 2, 3]);
assert.equal(curveState.objects[0].cameraKeyframes.position[0].easing, 'ease-in');
assert.equal(curveState.objects[0].cameraKeyframes.position[0].motionId, 'move');
curveActions.transformObject('curve-camera', { ...curveState.objects[0], position: [2, 3, 4] });
assert.equal(curveState.objects[0].cameraKeyframes.position[0].easing, 'ease-in', 'Dragging preserves the curve');
assert.equal(curveState.objects[0].cameraKeyframes.position[0].motionId, 'move');
const unchanged = structuredClone(curveState.objects);
curveActions.changeCameraEasing('curve-camera', 'position', 2, 'hold');
assert.deepEqual(curveState.objects, unchanged, 'Last keys have no outgoing curve');
curveState.objects[0].locked = true;
curveActions.changeCameraEasing('curve-camera', 'position', 0, 'hold');
assert.equal(curveState.objects[0].cameraKeyframes.position[0].easing, 'ease-in', 'Locked cameras reject curve edits');

const characterCurveObject = (id, type) => object(id, type, {
  path: [[2, 0, 0]], pathOrigin: [0, 0, 0], pathActionId: 'path-action',
  actions: [{ id: 'path-action', name: '路径', kind: 'walk', start: 0, duration: 2 }],
  characterKeyframes: Object.fromEntries(['position', 'rotation', 'scale'].map(property => [property, [
    { time: 2, value: [2, 3, 4], actionId: 'path-action' },
    { time: 0, value: [0, 1, 2], easing: 'linear', actionId: 'path-action' },
  ]])),
});
const characterCurveState = {
  objects: [characterCurveObject('curve-actor', 'character'), characterCurveObject('curve-prop', 'prop'), object('other-camera', 'camera')],
  keyframeTime: 0, updates: [],
};
characterCurveState.updateObject = (id, next) => {
  characterCurveState.updates.push(id);
  characterCurveState.objects = characterCurveState.objects.map(item => item.id === id ? next : item);
};
characterCurveState.withCharacterPositionKeyframes = evaluate(descendants(stage, node => ts.isVariableDeclaration(node)
  && node.name.getText(stage) === 'withCharacterPositionKeyframes')[0].initializer, stage, {});
const characterCurveActions = callbacks(stage, 'DirectorStage', ['changeCharacterEasing', 'transformObject'], characterCurveState);
for (const [id, easing] of [['curve-actor', [0.65, 0, 0.35, 1]], ['curve-prop', 'ease-out']]) {
  for (const property of ['position', 'rotation', 'scale']) {
    const before = structuredClone(characterCurveState.objects);
    characterCurveActions.changeCharacterEasing(id, property, 0, easing);
    const edited = characterCurveState.objects.find(item => item.id === id);
    const previous = before.find(item => item.id === id);
    assert.deepEqual(edited.characterKeyframes[property].map(frame => frame.time), [0, 2], 'Editing a character curve orders its keys');
    assert.deepEqual(edited.characterKeyframes[property][0], { ...previous.characterKeyframes[property].find(frame => frame.time === 0), easing },
      'Curve edits preserve values and action membership on both characters and props');
    assert.deepEqual(edited.path, previous.path, 'A timing curve never rewrites the spatial path');
    assert.deepEqual(edited.pathOrigin, previous.pathOrigin);
    assert.equal(edited.pathActionId, 'path-action');
    assert.deepEqual(edited.actions, previous.actions);
    for (const otherProperty of ['position', 'rotation', 'scale'].filter(item => item !== property)) {
      assert.deepEqual(edited.characterKeyframes[otherProperty], previous.characterKeyframes[otherProperty], 'Other transform tracks retain independent curves');
    }
    for (const other of before.filter(item => item.id !== id)) {
      assert.deepEqual(characterCurveState.objects.find(item => item.id === other.id), other, 'Curve edits affect only the requested object');
    }
  }
  for (const property of ['position', 'rotation', 'scale']) {
    const current = characterCurveState.objects.find(item => item.id === id);
    characterCurveActions.transformObject(id, { ...current, [property]: [3, 4, 5] });
    const frame = characterCurveState.objects.find(item => item.id === id).characterKeyframes[property][0];
    assert.deepEqual(frame.easing, easing, 'Changing transform values preserves the outgoing curve');
    assert.equal(frame.actionId, 'path-action', 'Changing transform values preserves action membership');
    assert.deepEqual(frame.value, [3, 4, 5]);
  }
}
const ignoredCharacterCurves = structuredClone(characterCurveState.objects);
const updatesBeforeIgnoredCurves = characterCurveState.updates.length;
characterCurveActions.changeCharacterEasing('curve-actor', 'position', 2, 'hold');
characterCurveActions.changeCharacterEasing('curve-actor', 'position', 1, 'hold');
characterCurveActions.changeCharacterEasing('missing-object', 'position', 0, 'hold');
characterCurveActions.changeCharacterEasing('other-camera', 'position', 0, 'hold');
assert.deepEqual(characterCurveState.objects, ignoredCharacterCurves, 'A final key, absent key, missing object or camera rejects character curve edits');
assert.equal(characterCurveState.updates.length, updatesBeforeIgnoredCurves);
characterCurveState.objects[0].locked = true;
characterCurveActions.changeCharacterEasing('curve-actor', 'position', 0, 'hold');
assert.equal(characterCurveState.updates.length, updatesBeforeIgnoredCurves, 'Locked objects reject character curve edits');
characterCurveState.objects[0].locked = false;
characterCurveState.objects[0].pathAutoRotate = true;
characterCurveActions.changeCharacterEasing('curve-actor', 'rotation', 0, 'hold');
assert.equal(characterCurveState.updates.length, updatesBeforeIgnoredCurves, 'Path-driven rotation rejects an unused rotation curve');
characterCurveActions.changeCharacterEasing('curve-actor', 'position', 0, 'hold');
assert.equal(characterCurveState.updates.length, updatesBeforeIgnoredCurves + 1, 'Path-driven rotation still permits position curves');
const { CAMERA_PRESETS, createCameraPresetResult, applyCameraPresetResult } = loadModule('components/stage/camera-presets.ts');
const motionState = {
  objects: [cameraA, cameraB, object('prop')], selectedId: 'prop', activeCameraId: cameraA.id,
  freeCameraMovement: true, pathDraft: null, showPath: false, cameraPresetCameraId: null,
  previewOpen: false, playing: true, currentTime: 2, duration: 3, dirty: false,
  mode: 'dynamic', shots: [], actionObjectId: null,
  getCameraPathOrigin,
  get selectedObject() { return this.objects.find(item => item.id === this.selectedId); },
};
for (const key of ['objects', 'selectedId', 'activeCameraId', 'freeCameraMovement', 'pathDraft', 'showPath', 'cameraPresetCameraId', 'previewOpen', 'playing', 'currentTime', 'duration', 'cameraPresetDraft', 'shots', 'actionObjectId', 'dirty', 'toast']) {
  motionState[`set${key[0].toUpperCase()}${key.slice(1)}`] = value => { motionState[key] = typeof value === 'function' ? value(motionState[key]) : value; };
}
const motionActions = callbacks(stage, 'DirectorStage', ['startCameraPath', 'openCameraPresets', 'duplicateObject'], motionState);
motionActions.startCameraPath(cameraB.id, 'camera');
assert.equal(motionState.selectedId, cameraB.id);
assert.equal(motionState.activeCameraId, cameraB.id, 'Editing a camera path previews that camera');
assert.equal(motionState.freeCameraMovement, false);
assert.equal(motionState.showPath, true);
assert.deepEqual(motionState.pathDraft, { objectId: cameraB.id, kind: 'camera', origin: cameraB.position, points: cameraB.cameraPath, redo: [] });
motionActions.startCameraPath('prop', 'camera');
assert.equal(motionState.pathDraft.objectId, cameraB.id, 'A prop cannot start a camera path');
motionActions.openCameraPresets(cameraA.id);
assert.equal(motionState.selectedId, cameraA.id);
assert.equal(motionState.activeCameraId, cameraA.id, 'Opening presets switches to the camera being edited');
assert.equal(motionState.cameraPresetCameraId, cameraA.id);
assert.equal(motionState.previewOpen, true);
assert.equal(motionState.playing, false);

const motionDraft = { cameraId: cameraB.id, preset: CAMERA_PRESETS[0], step: 3, position: cameraB.position, target: cameraB.target, angle: 0, distance: 5, start: 4, duration: 3, amplitude: 1, placingTarget: false };
const motionResult = createCameraPresetResult(cameraB, motionDraft, 30);
const applyScope = {
  ...motionState, cameraPresetCamera: cameraB, cameraPresetDraft: motionDraft, cameraPresetResult: motionResult, applyCameraPresetResult,
  updateObject: (id, next) => { motionState.objects = motionState.objects.map(item => item.id === id ? next : item); },
};
callbacks(stage, 'DirectorStage', ['applyCameraPreset'], applyScope).applyCameraPreset();
assert.equal(motionState.selectedId, cameraB.id);
assert.equal(motionState.activeCameraId, cameraB.id, 'Applying a preset keeps its camera active for preview and recording');
assert.equal(motionState.duration, 7);
assert.equal(motionState.currentTime, 4);
assert.equal(motionState.cameraPresetDraft, null);
assert.equal(motionState.objects.find(item => item.id === cameraB.id).cameraMotions.at(-1).name, CAMERA_PRESETS[0].name);
motionActions.duplicateObject();
const cameraCopy = motionState.objects.at(-1);
assert.equal(cameraCopy.type, 'camera');
assert.notEqual(cameraCopy.id, cameraB.id);
assert.equal(motionState.selectedId, cameraCopy.id);
assert.equal(motionState.activeCameraId, cameraCopy.id, 'Duplicating a camera previews the new copy');
motionState.selectedId = 'prop';
motionActions.duplicateObject();
assert.equal(motionState.objects.at(-1).type, 'prop');
assert.equal(motionState.activeCameraId, cameraCopy.id, 'Duplicating another object retains the active preview camera');
const propCopyId = motionState.objects.at(-1).id;
const deleteSelectedObject = () => callbacks(stage, 'DirectorStage', ['deleteObject'], { ...motionState, selectedObject: motionState.selectedObject }).deleteObject();
deleteSelectedObject();
assert.equal(motionState.objects.some(item => item.id === propCopyId), false, 'Deleting the selected prop removes only that copy');
assert.equal(motionState.activeCameraId, cameraCopy.id, 'Deleting a prop preserves the active preview camera');
motionState.selectedId = cameraCopy.id;
motionState.shots = [{ cameraId: cameraCopy.id }, { cameraId: cameraA.id }];
motionState.pathDraft = { objectId: cameraCopy.id };
motionState.actionObjectId = cameraCopy.id;
deleteSelectedObject();
assert.equal(motionState.objects.some(item => item.id === cameraCopy.id), false, 'Deleting a camera removes its selected copy');
assert.deepEqual(motionState.shots, [{ cameraId: cameraA.id }], 'Deleting a camera removes only its storyboard shots');
assert.equal(motionState.activeCameraId, cameraA.id, 'Deleting the active camera falls back to a remaining camera');
assert.equal(motionState.pathDraft, null);
assert.equal(motionState.actionObjectId, null);
motionState.objects = [cameraA];
motionState.selectedId = cameraA.id;
motionState.dirty = false;
deleteSelectedObject();
assert.deepEqual(motionState.objects, [cameraA], 'The final scene object cannot be deleted');
assert.equal(motionState.dirty, false);

const previewCaptures = new Set();
const previewState = {
  splitPreview: false, previewSize: 320, previewHeightRatio: 1 / (16 / 9) + 0.03, previewPosition: null, previewDrag: { current: null },
  previewRef: { current: { offsetLeft: 468, offsetTop: 16, parentElement: { clientWidth: 800, clientHeight: 600 } } },
  setPreviewSize: width => { previewState.previewSize = width; },
  setPreviewPosition: position => { previewState.previewPosition = position; },
};
const previewEvents = callbacks(stage, 'DirectorStage', ['startPreviewDrag', 'updatePreviewDrag', 'stopPreviewDrag'], previewState);
const previewEvent = (x, y) => ({ clientX: x, clientY: y, pointerId: 5, preventDefault() {}, currentTarget: {
  setPointerCapture: id => previewCaptures.add(id), hasPointerCapture: id => previewCaptures.has(id), releasePointerCapture: id => previewCaptures.delete(id),
} });
previewEvents.startPreviewDrag(previewEvent(100, 100), 'move');
previewEvents.updatePreviewDrag(previewEvent(10000, 10000));
pointClose([previewState.previewPosition.right, previewState.previewPosition.top], [12, 600 - 320 * previewState.previewHeightRatio - 12], 'Preview movement stays within the viewport');
previewEvents.stopPreviewDrag(previewEvent(10000, 10000));
assert.equal(previewState.previewDrag.current, null);
assert.equal(previewCaptures.size, 0, 'Stopping preview movement releases pointer capture');
const previewWindow = descendants(stage, node => ts.isJsxOpeningElement(node)
  && node.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'data-testid'
    && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === 'camera-preview'))[0];
assert.ok(previewWindow, 'Find the actual floating preview window');
const previewStyle = previewWindow.attributes.properties.find(attribute => attribute.name?.getText(stage) === 'style').initializer.expression;
const movedPreviewStyle = evaluate(previewStyle, stage, previewState);
assert.equal(movedPreviewStyle.right, 12, 'A moved preview keeps its right-side inset in the rendered style');
assert.equal(Object.hasOwn(movedPreviewStyle, 'left'), false, 'Dragging never leaves a fixed left position in the rendered style');
const previewViewport = previewState.previewRef.current.parentElement;
const movedPreviewLeft = previewViewport.clientWidth - movedPreviewStyle.right - movedPreviewStyle.width;
previewViewport.clientWidth = 1200;
const expandedPreviewStyle = evaluate(previewStyle, stage, previewState);
assert.equal(expandedPreviewStyle.right, movedPreviewStyle.right, 'Expanding the viewport preserves the moved preview right-side inset');
assert.equal(previewViewport.clientWidth - expandedPreviewStyle.right - expandedPreviewStyle.width, movedPreviewLeft + 400,
  'A moved preview follows the viewport right edge when the viewport expands');
previewViewport.clientWidth = 800;
previewState.splitPreview = true;
previewEvents.startPreviewDrag(previewEvent(100, 100), 'move');
assert.equal(previewState.previewDrag.current, null, 'Split preview does not start a floating-window drag');
previewState.splitPreview = false;
previewEvents.startPreviewDrag(previewEvent(500, 100), 'resize');
previewEvents.updatePreviewDrag(previewEvent(1000, 100));
assert.equal(previewState.previewSize, 240, 'Resizing retains a usable minimum width');
previewEvents.updatePreviewDrag(previewEvent(-1000, 100));
assert.equal(previewState.previewSize, 640, 'Resizing caps preview width');
assert.equal(previewState.previewPosition.right, 12, 'Resizing preserves the right edge');
previewState.previewRef.current.parentElement.clientHeight = 200;
previewEvents.updatePreviewDrag(previewEvent(-1000, 100));
assert.ok(previewState.previewPosition.top + previewState.previewSize * previewState.previewHeightRatio <= 188.000001, 'Resizing fits short viewports');
previewEvents.stopPreviewDrag(previewEvent(-1000, 100));
assert.equal(previewCaptures.size, 0);

const panelCaptures = new Set();
const panelState = {
  objectPanelRatio: 0.38, objectPanelResize: { current: null },
  setObjectPanelRatio: ratio => { panelState.objectPanelRatio = ratio; },
};
const panelSeparator = {
  parentElement: { clientHeight: 805 }, offsetHeight: 5,
  previousElementSibling: { getBoundingClientRect: () => ({ height: 300 }) },
  focused: false, focus() { this.focused = true; },
  setPointerCapture: id => panelCaptures.add(id), hasPointerCapture: id => panelCaptures.has(id), releasePointerCapture: id => panelCaptures.delete(id),
};
const panelEvents = callbacks(stage, 'DirectorStage', ['resizeObjectPanel', 'startObjectPanelResize', 'updateObjectPanelResize', 'stopObjectPanelResize'], panelState);
Object.assign(panelState, panelEvents);
const panelEvent = (y, extra = {}) => ({ button: 0, clientY: y, pointerId: 6, currentTarget: panelSeparator, prevented: false,
  preventDefault() { this.prevented = true; }, ...extra });
panelEvents.updateObjectPanelResize(panelEvent(130));
assert.equal(panelState.objectPanelRatio, 0.38, 'Pointer movement without a drag does not resize the panels');
panelEvents.startObjectPanelResize(panelEvent(100, { button: 2 }));
assert.equal(panelState.objectPanelResize.current, null, 'Right-click does not start panel resizing');
assert.equal(panelCaptures.size, 0);
assert.equal(panelSeparator.focused, false);
const panelStart = panelEvent(100);
panelEvents.startObjectPanelResize(panelStart);
assert.equal(panelStart.prevented, true);
assert.equal(panelSeparator.focused, true, 'Dragging focuses the keyboard-accessible separator');
assert.ok(panelCaptures.has(6));
panelEvents.updateObjectPanelResize(panelEvent(180));
assert.equal(panelState.objectPanelRatio, 380 / 800, 'Dragging downward grows the object list by the pointer delta');
panelEvents.updateObjectPanelResize(panelEvent(-10000));
assert.equal(panelState.objectPanelRatio, 205 / 800, 'Dragging upward preserves the minimum object-list height');
panelEvents.updateObjectPanelResize(panelEvent(10000));
assert.equal(panelState.objectPanelRatio, 595 / 800, 'Dragging downward preserves the minimum property-panel height');
panelEvents.stopObjectPanelResize(panelEvent(10000));
assert.equal(panelState.objectPanelResize.current, null);
assert.equal(panelCaptures.size, 0, 'Stopping panel resizing releases pointer capture');
panelSeparator.parentElement.clientHeight = 305;
for (const height of [-10000, 10000]) {
  panelEvents.resizeObjectPanel(panelSeparator, height);
  assert.equal(panelState.objectPanelRatio, 0.5, 'A short container retains both panels at half the available height');
}
panelSeparator.parentElement.clientHeight = 3;
panelEvents.resizeObjectPanel(panelSeparator, 100);
assert.equal(panelState.objectPanelRatio, 0.5, 'A container shorter than its divider never stores an invalid ratio');
panelSeparator.parentElement.clientHeight = 805;
const panelDivider = descendants(stage, node => ts.isJsxOpeningElement(node)
  && node.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'aria-label'
    && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === '调整对象与属性区域高度'))[0];
assert.ok(panelDivider, 'Find the actual object/property separator');
const panelHandler = name => evaluate(panelDivider.attributes.properties.find(attribute => attribute.name?.getText(stage) === name).initializer.expression, stage, panelState);
for (const finish of ['onPointerCancel', 'onLostPointerCapture']) {
  panelEvents.startObjectPanelResize(panelEvent(100));
  panelHandler(finish)(panelEvent(100));
  assert.equal(panelState.objectPanelResize.current, null, `${finish} clears panel resizing`);
  assert.equal(panelCaptures.size, 0, `${finish} releases pointer capture`);
}
for (const [key, height] of [['ArrowUp', 284], ['ArrowDown', 316]]) {
  const event = panelEvent(0, { key });
  panelHandler('onKeyDown')(event);
  assert.equal(panelState.objectPanelRatio, height / 800, `${key} adjusts the split by 16 pixels`);
  assert.equal(event.prevented, true);
}
const unchangedRatio = panelState.objectPanelRatio;
const ignoredPanelKey = panelEvent(0, { key: 'Tab' });
panelHandler('onKeyDown')(ignoredPanelKey);
assert.equal(panelState.objectPanelRatio, unchangedRatio, 'Other keys do not resize the panels');
assert.equal(ignoredPanelKey.prevented, false, 'Tab retains normal keyboard navigation');

const viewMenuEffect = descendants(stage, node => ts.isCallExpression(node) && node.expression.getText(stage) === 'useEffect'
  && node.arguments[1]?.getText(stage) === '[viewMenuOpen]')[0];
assert.ok(viewMenuEffect, 'Find the actual view-menu outside-click effect');
const menuInside = { closest: () => null };
const menuTrigger = { closest: selector => selector === '[data-view-menu-trigger]' ? menuTrigger : null };
const menuListeners = [], removedMenuListeners = [];
const viewMenuState = {
  viewMenuOpen: true, viewMenuRef: { current: { contains: target => target === menuInside } },
  setViewMenuOpen: open => { viewMenuState.viewMenuOpen = open; },
  document: {
    addEventListener: (...args) => menuListeners.push(args),
    removeEventListener: (...args) => removedMenuListeners.push(args),
  },
};
const cleanupViewMenu = evaluate(viewMenuEffect.arguments[0], stage, viewMenuState)();
assert.equal(menuListeners.length, 1, 'Opening view settings installs one outside-click listener');
const [menuEventName, closeViewMenu, menuCapture] = menuListeners[0];
assert.equal(menuEventName, 'pointerdown');
assert.equal(menuCapture, true, 'Outside clicks are captured before scene controls stop propagation');
closeViewMenu({ target: menuInside });
assert.equal(viewMenuState.viewMenuOpen, true, 'Clicking a setting leaves the menu open');
closeViewMenu({ target: menuTrigger });
assert.equal(viewMenuState.viewMenuOpen, true, 'Clicking the trigger does not close then reopen the menu');
closeViewMenu({ target: { closest: () => null } });
assert.equal(viewMenuState.viewMenuOpen, false, 'Clicking outside view settings closes the menu');
cleanupViewMenu();
assert.equal(removedMenuListeners.length, 1);
assert.deepEqual(removedMenuListeners[0], menuListeners[0], 'Cleanup removes the same listener with the same capture flag');
assert.equal(evaluate(viewMenuEffect.arguments[0], stage, viewMenuState)(), undefined);
assert.equal(menuListeners.length, 1, 'A closed view menu installs no document listener');
assert.equal(descendants(stage, node => ts.isJsxAttribute(node) && node.name.getText(stage) === 'data-view-menu-trigger').length, 1,
  'The real view-settings button is marked as the menu trigger');
const viewMenuRegion = descendants(stage, node => ts.isJsxOpeningElement(node) && node.tagName.getText(stage) === 'div'
  && node.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'aria-label'
    && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === '视图设置'))[0];
assert.equal(viewMenuRegion.attributes.properties.find(attribute => attribute.name?.getText(stage) === 'ref').initializer.expression.getText(stage), 'viewMenuRef',
  'The actual view-settings popup supplies the outside-click containment ref');
assert.equal(stage.text.includes('重置导演视角'), false, 'The removed reset item is absent from the view menu');
const escapeMenuClose = descendants(stage, node => ts.isIfStatement(node) && node.expression.getText(stage) === 'event.key === "Escape"')
  .flatMap(node => descendants(node.thenStatement, child => ts.isCallExpression(child) && child.expression.getText(stage) === 'setViewMenuOpen'))[0];
assert.ok(escapeMenuClose, 'The global Escape handler also closes view settings');
viewMenuState.viewMenuOpen = true;
evaluate(escapeMenuClose, stage, viewMenuState);
assert.equal(viewMenuState.viewMenuOpen, false);

const timeline = parse('components/stage/timeline.tsx');
const actionObject = object('actor', 'character', { actions: [
  { id: 'walk', name: '跑步', kind: 'run', start: 1, duration: 2, loop: true },
  { id: 'idle', name: '待机', kind: 'action', start: 3, duration: 1, loop: false },
] });
const actionLoopState = { objects: [actionObject], dirty: false, updates: [] };
actionLoopState.updateObject = (id, value) => { actionLoopState.updates.push([id, value]); actionLoopState.objects = actionLoopState.objects.map(item => item.id === id ? value : item); actionLoopState.setDirty(true); };
actionLoopState.setDirty = value => { actionLoopState.dirty = value; };
const { changeActionLoop } = callbacks(stage, 'DirectorStage', ['changeActionLoop'], actionLoopState);
changeActionLoop('actor', 'walk', false);
assert.equal(actionLoopState.objects[0].actions[0].loop, false, 'The action setting updates only the requested clip');
assert.equal(actionLoopState.objects[0].actions[1].loop, false, 'Other clips retain their own loop settings');
assert.equal(actionLoopState.dirty, true, 'Changing a clip marks the stage document dirty');
const lockedActions = object('locked-actor', 'character', { locked: true, actions: [{ id: 'walk', loop: true }] });
actionLoopState.objects = [lockedActions]; actionLoopState.updates.length = 0; actionLoopState.dirty = false;
changeActionLoop('locked-actor', 'walk', false);
assert.equal(actionLoopState.updates.length, 0, 'Locked characters cannot change their action settings');
assert.equal(actionLoopState.dirty, false);
const actionUi = { duration: 8, selectedAction: null, actionSettings: null, menuRef: { current: null }, toggles: [], selected: [], times: [] };
actionUi.Popover = Object.fromEntries(['Root', 'Trigger', 'Portal', 'Positioner', 'Popup'].map(name => [name, `Popover.${name}`]));
actionUi.Settings2 = () => ({ type: 'settings-icon' }); actionUi.Toggle = props => ({ type: { name: 'Toggle' }, props });
actionUi.setSelectedAction = value => { actionUi.selectedAction = typeof value === 'function' ? value(actionUi.selectedAction) : value; };
actionUi.setActionSettings = value => { actionUi.actionSettings = typeof value === 'function' ? value(actionUi.actionSettings) : value; };
actionUi.setCameraMenu = () => {}; actionUi.setCharacterMenu = () => {};
actionUi.onActionLoopChange = (...args) => actionUi.toggles.push(args);
actionUi.onCharacterSelect = id => actionUi.selected.push(id); actionUi.onTimeChange = time => actionUi.times.push(time);
actionUi.startResize = () => {}; actionUi.updateResize = () => {}; actionUi.stopResize = () => {};
const renderActionSegmentsDeclaration = descendants(timeline, node => ts.isVariableDeclaration(node) && node.name.getText(timeline) === 'renderActionSegments')[0];
actionUi.renderActionSegments = evaluate(renderActionSegmentsDeclaration.initializer, timeline, actionUi);
const { renderActionSegments } = actionUi;
const actionSegment = renderActionSegments(actionObject)[0];
const visitActionTree = (node, predicate) => {
  if (Array.isArray(node)) return node.flatMap(child => visitActionTree(child, predicate));
  if (!node || typeof node !== 'object') return [];
  return [...(predicate(node) ? [node] : []), ...visitActionTree(node.props?.children, predicate)];
};
const actionPopover = visitActionTree(actionSegment, node => node.type === 'Popover.Root')[0];
assert.ok(actionPopover, 'Each settings trigger is managed by a Base UI Popover');
assert.equal(actionPopover.props.open, false, 'Action settings start closed');
const loopButton = visitActionTree(actionSegment, node => node.props?.['aria-label'] === '跑步设置')[0];
assert.ok(loopButton, 'Each action clip exposes its settings control');
actionPopover.props.onOpenChange(true);
assert.deepEqual(actionUi.actionSettings, { objectId: 'actor', actionId: 'walk' });
const openActionSegment = renderActionSegments(actionObject)[0];
const openPopover = visitActionTree(openActionSegment, node => node.type === 'Popover.Root')[0];
assert.equal(openPopover.props.open, true, 'The selected action controls its popover state');
const portal = visitActionTree(openActionSegment, node => node.type === 'Popover.Portal')[0];
const positioner = visitActionTree(portal, node => node.type === 'Popover.Positioner')[0];
const popup = visitActionTree(portal, node => node.type === 'Popover.Popup')[0];
assert.ok(portal && positioner && popup, 'Action settings render through a viewport-level portal');
assert.equal(positioner.props.side, 'top');
assert.equal(positioner.props.align, 'end');
assert.equal(positioner.props.collisionPadding, 12, 'The popup avoids viewport edges');
assert.ok(positioner.props.className.includes('z-[100]'), 'The portal stays above the stage and timeline');
const loopSwitch = visitActionTree(openActionSegment, node => node.props?.label === '循环片段')[0];
assert.ok(loopSwitch);
assert.equal(loopSwitch.props.checked, true, 'Existing actions default to looping for compatibility');
loopSwitch.props.onChange(false);
assert.deepEqual(actionUi.toggles, [['actor', 'walk', false]], 'The clip switch saves to its own action id');
openPopover.props.onOpenChange(false);
assert.equal(actionUi.actionSettings, null, 'Base UI close events clear the selected settings popover');
const actionButton = visitActionTree(actionSegment, node => node.type === 'button' && node.props?.['aria-pressed'] !== undefined)[0];
actionButton.props.onClick();
assert.deepEqual(actionUi.selected, ['actor']);
assert.deepEqual(actionUi.times, [1]);
assert.deepEqual(actionUi.selectedAction, { objectId: 'actor', actionId: 'walk' });
assert.equal(visitActionTree(renderActionSegments(actionObject, false), node => node.props?.['aria-label'] === '跑步设置').length, 0,
  'The duplicated action lane does not render a second settings popover');
const selectedCharacterTrack = descendants(timeline, node => ts.isJsxOpeningElement(node) && node.tagName.getText(timeline) === 'div'
  && node.attributes.properties.some(attribute => attribute.name?.getText(timeline) === 'data-selected'))[0];
assert.ok(selectedCharacterTrack, 'The character track row exposes its selected state');
assert.ok(selectedCharacterTrack.getText(timeline).includes('bg-white/[0.06]'), 'Selected character tracks receive a visible row highlight');
const directorViewWrapper = descendants(stage, node => ts.isJsxOpeningElement(node) && node.tagName.getText(stage) === 'div'
  && node.attributes.properties.some(attribute => attribute.name?.getText(stage) === 'className' && attribute.initializer?.getText(stage).includes('left-4'))
  && node.parent.getText(stage).includes('选择主视角'))[0];
assert.ok(directorViewWrapper, 'The Director View selector sits at the left of the scene');

const characterCurveUi = { playing: true, selectedId: '', editingCurve: null, events: [] };
characterCurveUi.onPlayingChange = value => { characterCurveUi.playing = value; characterCurveUi.events.push('pause'); };
characterCurveUi.onCharacterSelect = id => { characterCurveUi.selectedId = id; characterCurveUi.events.push('select'); };
characterCurveUi.setEditingCurve = value => { characterCurveUi.editingCurve = value; characterCurveUi.events.push('edit'); };
const { editCharacterCurve } = callbacks(timeline, 'StageTimeline', ['editCharacterCurve'], characterCurveUi);
for (const type of ['character', 'prop']) for (const property of ['position', 'rotation', 'scale']) {
  editCharacterCurve(object(`ui-${type}`, type), property, 1, 2);
  assert.equal(characterCurveUi.playing, false, 'Opening a transform curve pauses playback');
  assert.equal(characterCurveUi.selectedId, `ui-${type}`);
  assert.deepEqual(characterCurveUi.editingCurve, { characterId: `ui-${type}`, property, from: 1, to: 2 });
}
const uiEventsBeforeRejectedCurves = characterCurveUi.events.length;
editCharacterCurve(object('locked', 'prop', { locked: true }), 'position', 1, 2);
editCharacterCurve(object('auto', 'character', { pathAutoRotate: true }), 'rotation', 1, 2);
editCharacterCurve(object('empty'), 'scale', 2, 2);
editCharacterCurve(object('reversed'), 'position', 2, 1);
assert.equal(characterCurveUi.events.length, uiEventsBeforeRejectedCurves, 'Unavailable curve segments do not change selection or pause state');
const characterCurveBinding = descendants(stage, node => ts.isJsxAttribute(node) && node.name.getText(stage) === 'onCharacterCurveChange')[0];
assert.equal(characterCurveBinding.initializer.expression.getText(stage), 'changeCharacterEasing', 'Timeline character curves reach the real scene update callback');
const curveEditor = descendants(timeline, node => ts.isJsxSelfClosingElement(node) && node.tagName.getText(timeline) === 'CameraCurveEditor')[0];
const curveEditorChange = curveEditor.attributes.properties.find(attribute => attribute.name?.getText(timeline) === 'onChange').initializer.expression;
const curveEditorChanges = [];
for (const [kind, property] of [['characterId', 'rotation'], ['cameraId', 'target']]) {
  const curveEditorContext = {
    editingCurve: { [kind]: 'edited', property }, curveObject: { id: 'edited' }, curveFrom: { time: 1 },
    onCharacterCurveChange: (...args) => curveEditorChanges.push(['character', ...args]),
    onCameraCurveChange: (...args) => curveEditorChanges.push(['camera', ...args]),
  };
  evaluate(curveEditorChange, timeline, curveEditorContext)('ease-in');
}
assert.deepEqual(curveEditorChanges, [['character', 'edited', 'rotation', 1, 'ease-in'], ['camera', 'edited', 'target', 1, 'ease-in']],
  'The shared curve editor saves to the selected object kind and track');
const characterKeyframeRenderer = descendants(timeline, node => ts.isVariableDeclaration(node) && node.name.getText(timeline) === 'renderCharacterKeyframes')[0];
assert.ok(descendants(characterKeyframeRenderer, node => ts.isCallExpression(node) && node.expression.getText(timeline) === 'renderCurveSegments').length,
  'Character transform tracks render the shared segment editing controls');
const curveSegmentRenderer = descendants(timeline, node => ts.isVariableDeclaration(node) && node.name.getText(timeline) === 'renderCurveSegments')[0];
const curveButtonKeyDown = descendants(curveSegmentRenderer, node => ts.isJsxAttribute(node) && node.name.getText(timeline) === 'onKeyDown')[0];
assert.ok(curveButtonKeyDown, 'Curve buttons handle activation keys before global playback shortcuts');
for (const key of [' ', 'Enter', 'ArrowRight']) {
  let stopped = false;
  evaluate(curveButtonKeyDown.initializer.expression, timeline, {})({ key,
    stopPropagation() { stopped = true; },
    preventDefault() { assert.fail('Curve buttons retain native keyboard activation'); },
  });
  assert.equal(stopped, key === ' ' || key === 'Enter', 'Activation stays on the curve button while other keys retain their behavior');
}
const characterDoubleClick = descendants(characterKeyframeRenderer, node => ts.isJsxAttribute(node) && node.name.getText(timeline) === 'onDoubleClick')[0].initializer.expression;
const doubleClickEdits = [];
const doubleClickState = { frames: [{ time: 1 }, { time: 2 }], index: 0, frame: { time: 1 }, object: { id: 'actor' }, property: 'scale',
  editCharacterCurve: (...args) => doubleClickEdits.push(args) };
evaluate(characterDoubleClick, timeline, doubleClickState)();
assert.deepEqual(doubleClickEdits, [[{ id: 'actor' }, 'scale', 1, 2]], 'Double-click opens the outgoing character curve');
doubleClickState.index = 1;
evaluate(characterDoubleClick, timeline, doubleClickState)();
assert.equal(doubleClickEdits.length, 1, 'Double-click on a final key has no outgoing curve');
const zoomReset = descendants(timeline, node => ts.isJsxElement(node)
  && node.openingElement.attributes.properties.some(attribute => attribute.name?.getText(timeline) === 'aria-label'
    && ts.isStringLiteral(attribute.initializer) && attribute.initializer.text === '重置时间轴缩放'))[0];
assert.ok(zoomReset, 'Find the actual timeline zoom readout/reset button');
const zoomState = { zoom: 1, onZoomChange: value => { zoomState.zoom = value; } };
for (const zoom of [0.5, 1, 1.25, 2, 3]) {
  zoomState.zoom = zoom;
  const label = zoomReset.children.map(child => ts.isJsxExpression(child)
    ? evaluate(child.expression, timeline, zoomState) : ts.isJsxText(child) ? child.text.trim() : '').join('');
  assert.equal(label, `${zoom}×`, 'The visible zoom readout follows the controlled slider value');
}
evaluate(zoomReset.openingElement.attributes.properties.find(attribute => attribute.name?.getText(timeline) === 'onClick').initializer.expression, timeline, zoomState)();
assert.equal(zoomState.zoom, 1, 'Clicking the zoom readout resets the timeline to 1×');

const scrollRefNames = ['rulerScrollRef', 'trackScrollRef', 'shotScrollRef', 'horizontalScrollRef'];
for (let sourceIndex = 0; sourceIndex < scrollRefNames.length; sourceIndex++) {
  const expected = 123 + sourceIndex;
  const scrollTargets = scrollRefNames.map((_, index) => {
    let position = index === sourceIndex ? expected : 0;
    return { writes: [], get scrollLeft() { return position; }, set scrollLeft(value) { this.writes.push(value); position = value; } };
  });
  const scrollState = Object.fromEntries(scrollRefNames.map((name, index) => [name, { current: scrollTargets[index] }]));
  scrollState.setScrollLeft = value => { scrollState.scrollLeft = value; };
  const { syncHorizontalScroll } = callbacks(timeline, 'StageTimeline', ['syncHorizontalScroll'], scrollState);
  syncHorizontalScroll(scrollTargets[sourceIndex]);
  scrollTargets.forEach((target, index) => {
    assert.equal(target.scrollLeft, expected, 'Ruler, tracks, shots and the bottom scrollbar stay horizontally aligned');
    assert.deepEqual(target.writes, index === sourceIndex ? [] : [expected], 'Scroll synchronization never writes back to its source');
  });
  assert.equal(scrollState.scrollLeft, expected, 'Scrolling updates the shared playhead overlay offset');
  syncHorizontalScroll(scrollTargets[sourceIndex]);
  assert.ok(scrollTargets.every(target => target.writes.length <= 1), 'Already aligned scroll areas do not trigger redundant writes');
}
const playheads = descendants(timeline, node => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
  && node.attributes.properties.some(attribute => attribute.name?.getText(timeline) === 'data-timeline-playhead'));
assert.equal(playheads.length, 1, 'The timeline renders one shared playhead');
const playheadClass = playheads[0].attributes.properties.find(attribute => attribute.name?.getText(timeline) === 'className').initializer.text;
assert.ok(playheadClass.split(/\s+/).includes('bg-white'), 'The shared playhead is white');
assert.equal(timeline.text.includes('bg-red-400'), false, 'The old separate red playheads are removed');
const overlayStyle = descendants(timeline, node => ts.isJsxAttribute(node) && node.name.getText(timeline) === 'style'
  && node.getText(timeline).includes('translateX(-${scrollLeft}px)'))[0];
assert.ok(overlayStyle, 'Find the shared playhead overlay scroll transform');
assert.equal(evaluate(overlayStyle.initializer.expression, timeline, { zoom: 2, scrollLeft: 126 }).transform, 'translateX(-126px)',
  'The single playhead overlay follows horizontal scrolling');

const scene = parse('components/stage/scene.tsx');
const normalizedModel = scene.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'NormalizedModel');
const motionFrame = descendants(normalizedModel, node => ts.isCallExpression(node) && node.expression.getText(scene) === 'useFrame'
  && node.getText(scene).includes('clipAction.time'))[0].arguments[0];
for (const [motionLoop, expected] of [[true, 0.5], [false, 1.5]]) {
  const clipAction = { enabled: false, paused: true, time: 0, getClip: () => ({ duration: 1.5 }) };
  let updated = false;
  evaluate(motionFrame, scene, { mixer: { update: delta => { assert.equal(delta, 0); updated = true; } }, clipAction, motionTime: 3.5, motionLoop })();
  assert.equal(clipAction.time, expected, motionLoop ? 'Looping clips wrap at their source duration' : 'Non-looping clips stop at the final source frame');
  assert.equal(clipAction.enabled, true);
  assert.equal(clipAction.paused, false, 'Scrubbing can resume a clip after reaching its end');
  assert.equal(updated, true);
}
const selectable = scene.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'SelectableObject');
const model = descendants(selectable, node => ts.isVariableDeclaration(node) && node.name.getText(scene) === 'model')[0];
const modelGroup = descendants(model, node => ts.isJsxOpeningElement(node) && node.tagName.getText(scene) === 'group')[0];
const eventHandler = (name, context) => evaluate(modelGroup.attributes.properties.find(node => node.name?.getText(scene) === name).initializer.expression, scene, context);
function dragHarness() {
  const committed = [], selected = [], captures = new Set();
  const target = { setPointerCapture: id => captures.add(id), hasPointerCapture: id => captures.has(id), releasePointerCapture: id => captures.delete(id) };
  const group = new THREE.Group();
  group.position.set(2, 1, 3);
  const context = {
    THREE, object: object('dragged', 'prop', { position: [2, 1, 3] }), tool: 'translate', preview: false, pathEditing: false, placing: false, boneEditing: false,
    group: { current: group }, gizmoDragging: { current: false }, drag: { current: null }, orbit: { enabled: true },
    onSelect: id => selected.push(id), onTransform: (id, value) => committed.push({ id, value }), invalidate() {},
  };
  Object.assign(context, callbacks(scene, 'SelectableObject', ['finishDrag'], context));
  const handlers = Object.fromEntries(['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel', 'onLostPointerCapture'].map(name => [name, eventHandler(name, context)]));
  const event = (x, z, extra = {}) => ({ button: 0, pointerId: 1, clientX: x * 10, clientY: z * 10, target, stopPropagation() {}, ray: new THREE.Ray(new THREE.Vector3(x, 10, z), new THREE.Vector3(0, -1, 0)), ...extra });
  return { context, handlers, event, committed, selected, captures };
}
const moved = dragHarness();
moved.handlers.onPointerDown(moved.event(2, 3));
assert.equal(moved.context.orbit.enabled, false, 'Object dragging suspends orbit navigation');
assert.deepEqual(moved.selected, ['dragged']);
assert.ok(moved.captures.has(1));
moved.handlers.onPointerMove(moved.event(5, 7));
pointClose(moved.context.group.current.position.toArray(), [5, 1, 7], 'Dragging follows the horizontal plane at the object height');
moved.handlers.onPointerUp(moved.event(5, 7));
assert.equal(moved.context.orbit.enabled, true);
assert.equal(moved.context.drag.current, null);
assert.equal(moved.captures.size, 0);
assert.equal(moved.committed.length, 1);
assert.deepEqual(moved.committed[0].value.position, [5, 1, 7]);
assert.deepEqual(moved.context.object.position, [2, 1, 3], 'Pointer motion does not mutate React object state');
for (const finish of ['onPointerCancel', 'onLostPointerCapture']) {
  const cancelled = dragHarness();
  cancelled.handlers.onPointerDown(cancelled.event(2, 3));
  cancelled.handlers.onPointerMove(cancelled.event(5, 7));
  cancelled.handlers[finish](cancelled.event(5, 7));
  assert.deepEqual(cancelled.context.group.current.position.toArray(), [2, 1, 3], `${finish} restores the original position`);
  assert.equal(cancelled.context.orbit.enabled, true);
  assert.equal(cancelled.captures.size, 0);
  assert.equal(cancelled.committed.length, 0);
}
const clicked = dragHarness();
clicked.handlers.onPointerDown(clicked.event(2, 3));
clicked.handlers.onPointerMove(clicked.event(2.1, 3.1));
clicked.handlers.onPointerUp(clicked.event(2.1, 3.1));
assert.equal(clicked.committed.length, 0, 'Ordinary clicks do not create transform commits');
const locked = dragHarness();
locked.context.object.locked = true;
locked.handlers.onPointerDown(locked.event(2, 3));
assert.equal(locked.context.drag.current, null);
assert.equal(locked.context.orbit.enabled, true, 'Locked objects leave navigation enabled');
const disabledOrbit = dragHarness();
disabledOrbit.context.orbit.enabled = false;
disabledOrbit.handlers.onPointerDown(disabledOrbit.event(2, 3));
disabledOrbit.handlers.onPointerCancel(disabledOrbit.event(2, 3));
assert.equal(disabledOrbit.context.orbit.enabled, false, 'Pointer cleanup preserves an already-disabled orbit control');

console.log('Stage interaction smoke passed: trusted drops, camera workflows, independent main views, viewfinder framing, split exit and pointer cleanup');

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
const state = {
  objects: [object('camera-a', 'camera'), object('subject', 'character'), object('prop')],
  selectedId: '', activeCameraId: 'camera-a', storyboardPreview: true, cameraShot: null, pendingAsset: null,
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

actions.selectObject('prop');
assert.equal(state.selectedId, 'prop');
assert.equal(state.activeCameraId, currentCamera.id, 'Selecting a subject does not change the active preview camera');
const previewCamera = descendants(stage, node => ts.isVariableDeclaration(node) && node.name.getText(stage) === 'previewCamera')[0].initializer;
assert.equal(evaluate(previewCamera, stage, state).id, currentCamera.id, 'The rendered preview uses the independent active camera');
actions.selectObject('camera-a');
assert.equal(state.activeCameraId, 'camera-a', 'Selecting a camera explicitly changes the preview camera');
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

const { getCameraPathOrigin } = loadModule('components/stage/camera.ts');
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
const { CAMERA_PRESETS, createCameraPresetResult, applyCameraPresetResult } = loadModule('components/stage/camera-presets.ts');
const motionState = {
  objects: [cameraA, cameraB, object('prop')], selectedId: 'prop', activeCameraId: cameraA.id,
  freeCameraMovement: true, pathDraft: null, showPath: false, cameraPresetCameraId: null,
  previewOpen: false, playing: true, currentTime: 2, duration: 3, objectMenuOpen: true, dirty: false,
  getCameraPathOrigin,
  get selectedObject() { return this.objects.find(item => item.id === this.selectedId); },
};
for (const key of ['objects', 'selectedId', 'activeCameraId', 'freeCameraMovement', 'pathDraft', 'showPath', 'cameraPresetCameraId', 'previewOpen', 'playing', 'currentTime', 'duration', 'cameraPresetDraft', 'objectMenuOpen', 'dirty', 'toast']) {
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
assert.equal(motionState.objectMenuOpen, false);
motionState.selectedId = 'prop';
motionActions.duplicateObject();
assert.equal(motionState.objects.at(-1).type, 'prop');
assert.equal(motionState.activeCameraId, cameraCopy.id, 'Duplicating another object retains the active preview camera');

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
pointClose([previewState.previewPosition.left, previewState.previewPosition.top], [468, 600 - 320 * previewState.previewHeightRatio - 12], 'Preview movement stays within the viewport');
previewEvents.stopPreviewDrag(previewEvent(10000, 10000));
assert.equal(previewState.previewDrag.current, null);
assert.equal(previewCaptures.size, 0, 'Stopping preview movement releases pointer capture');
previewState.splitPreview = true;
previewEvents.startPreviewDrag(previewEvent(100, 100), 'move');
assert.equal(previewState.previewDrag.current, null, 'Split preview does not start a floating-window drag');
previewState.splitPreview = false;
previewEvents.startPreviewDrag(previewEvent(500, 100), 'resize');
previewEvents.updatePreviewDrag(previewEvent(1000, 100));
assert.equal(previewState.previewSize, 240, 'Resizing retains a usable minimum width');
previewEvents.updatePreviewDrag(previewEvent(-1000, 100));
assert.equal(previewState.previewSize, 640, 'Resizing caps preview width');
assert.equal(previewState.previewPosition.left + previewState.previewSize, 788, 'Resizing preserves the right edge');
previewState.previewRef.current.parentElement.clientHeight = 200;
previewEvents.updatePreviewDrag(previewEvent(-1000, 100));
assert.ok(previewState.previewPosition.top + previewState.previewSize * previewState.previewHeightRatio <= 188.000001, 'Resizing fits short viewports');
previewEvents.stopPreviewDrag(previewEvent(-1000, 100));
assert.equal(previewCaptures.size, 0);

const scene = parse('components/stage/scene.tsx');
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

console.log('Stage interaction smoke passed: trusted drops, framing, camera workflows, independent preview, split exit and pointer cleanup');

const assert = require('node:assert/strict');
const { readFileSync, realpathSync } = require('node:fs');
const { createRequire } = require('node:module');
const { resolve, dirname } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));
const THREE = require('three');
const modules = new Map();
function loadModule(file) {
  const filename = resolve(__dirname, '..', file);
  if (modules.has(filename)) return modules.get(filename);
  const code = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  const localRequire = name => name.endsWith('.json') ? require(resolve(dirname(filename), name)) : name.startsWith('.') ? loadModule(resolve(dirname(filename), `${name}.ts`)) : require(name);
  new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
  modules.set(filename, module.exports);
  return module.exports;
}
const { getDimensionScale, getPropBaseDimensions, getLocalModelBounds, getAnimatedStageObject, isolateModelMaterials, applyObjectAppearance, applyPreviewCamera, restoreDirectorCamera, navigateDirectorCamera, getAspectRatio } = loadModule('components/stage/scene-properties.ts');
const object = patch => ({ id: 'prop', type: 'prop', name: '立方体', position: [0, 0, 0], rotation: [0, 0, 0], scale: [2, 2, 2], locked: false, ...patch });
const close = (value, expected) => assert.ok(value.every((item, axis) => Math.abs(item - expected[axis]) < 1e-6), `${value} matches ${expected}`);

assert.deepEqual(getPropBaseDimensions(object({ name: '长方体' })), [1.6, 1, 0.8]);
assert.deepEqual(getDimensionScale([2, 1, 4], [4, 3, 2]), [2, 3, 0.5]);
assert.deepEqual(getDimensionScale([2, 0, 4], undefined), [1, 1, 1]);
const scaledParent = new THREE.Group(); scaledParent.scale.set(2, 3, 4); scaledParent.rotation.y = Math.PI / 4;
const content = new THREE.Group(); content.scale.set(3, 2, 4); content.add(new THREE.Mesh(new THREE.BoxGeometry(2, 1, 4))); scaledParent.add(content);
close(getLocalModelBounds(content).getSize(new THREE.Vector3()).toArray(), [2, 1, 4]);
const prop = object({ characterKeyframes: { position: [{ time: 0, value: [0, 1, 0] }, { time: 4, value: [4, 1, 8] }], scale: [{ time: 0, value: [1, 1, 1] }, { time: 4, value: [3, 3, 3] }] }, dimensions: [4, 3, 2] });
const original = structuredClone(prop);
const animated = getAnimatedStageObject(prop, 2);
close(animated.position, [2, 1, 4]);
close(animated.scale, [2, 2, 2]);
assert.deepEqual(animated.dimensions, [4, 3, 2], 'Model dimensions stay separate from animated scale');
assert.deepEqual(prop, original, 'Evaluating an object never changes its persisted data');
const path = object({ pathOrigin: [0, 2, 0], path: [[0, 2, 4]], pathAutoRotate: true, actions: [{ id: 'path', name: '移动路径', kind: 'walk', start: 0, duration: 4 }] });
close(getAnimatedStageObject(path, 2).position, [0, 2, 2]);
assert.equal(getAnimatedStageObject(path, 2).position[1], 2, 'Props do not receive character walking bounce');

const shared = new THREE.MeshStandardMaterial({ color: '#397a61', opacity: 0.4, transparent: true });
const first = new THREE.Group(); first.add(new THREE.Mesh(new THREE.BoxGeometry(), shared));
const second = new THREE.Group(); second.add(new THREE.Mesh(new THREE.BoxGeometry(), shared));
const firstRelease = isolateModelMaterials(first);
const secondRelease = isolateModelMaterials(second);
applyObjectAppearance(first, '#ff0000', 50);
assert.equal(first.children[0].material.color.getHexString(), 'ff0000');
assert.equal(second.children[0].material.color.getHexString(), '397a61', 'One object cannot recolor another cached model instance');
assert.equal(shared.color.getHexString(), '397a61');
assert.equal(first.children[0].material.opacity, 0.2, 'Object opacity preserves source material transparency');
applyObjectAppearance(first, undefined, 100);
assert.equal(first.children[0].material.color.getHexString(), '397a61', 'Restore original color after overriding it');
assert.equal(first.children[0].material.opacity, 0.4);
firstRelease(); secondRelease();

const camera = new THREE.PerspectiveCamera(50, 16 / 9); camera.position.set(0, 1, 5); camera.lookAt(0, 1, 0);
const target = new THREE.Vector3(0, 1, 0);
assert.equal(navigateDirectorCamera(camera, target, new Set(['w']), 1), true);
close(camera.position.toArray(), [0, 1, 0.5]);
close(target.toArray(), [0, 1, -4.5]);
const prior = camera.position.y;
navigateDirectorCamera(camera, target, new Set(['e', 'shift']), 1);
assert.equal(camera.position.y - prior, 13.5, 'Shift accelerates navigation');
const distance = camera.position.distanceTo(target);
navigateDirectorCamera(camera, target, new Set(['i', 'j', '=']), 0.1);
assert.ok(Math.abs(camera.position.distanceTo(target) - distance) < 1e-6, 'Rotating the view retains the focus distance');
assert.ok(camera.fov < 50, 'Zoom keys adjust the lens field of view');
assert.equal(navigateDirectorCamera(camera, target, new Set(), 1), false);
assert.equal(getAspectRatio('9:16'), 9 / 16);
assert.equal(getAspectRatio('2.39:1'), 2.39);
assert.equal(getAspectRatio(undefined), 16 / 9);
for (const [width, height, frameWidth, frameHeight, aspectRatio] of [
  [1280, 720, 960, 540, '16:9'], [720, 1280, 540, 960, '9:16'],
  [1200, 800, 360, 640, '9:16'], [800, 1200, 640, 360, '16:9'],
  [1100, 700, 800, 800 / 2.39, '2.39:1'], [900, 1200, 700, 700, '1:1'],
]) {
  for (const fov of [24, 50, 95]) for (const roll of [0, 27]) {
    const source = object({ type: 'camera', position: [3, 2, 7], target: [-1, 1, 0], fov, roll, aspectRatio });
    const standard = new THREE.PerspectiveCamera();
    const viewfinderCamera = new THREE.PerspectiveCamera();
    const frame = { width: frameWidth, height: frameHeight };
    applyPreviewCamera(standard, source, frame);
    applyPreviewCamera(viewfinderCamera, source, { width, height }, frame);
    standard.updateMatrixWorld(); viewfinderCamera.updateMatrixWorld();
    assert.equal(viewfinderCamera.fov, fov, 'Viewfinder expansion preserves the actual lens field of view');
    for (const [x, y] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1]]) {
      const projected = new THREE.Vector3(x, y, 0.5).unproject(standard).project(viewfinderCamera);
      close([(projected.x + 1) * width / 2, (1 - projected.y) * height / 2], [
        (width - frameWidth) / 2 + (x + 1) * frameWidth / 2,
        (height - frameHeight) / 2 + (1 - y) * frameHeight / 2,
      ]);
    }
    const rotation = viewfinderCamera.quaternion.clone();
    applyPreviewCamera(viewfinderCamera, source, { width, height }, frame);
    assert.ok(viewfinderCamera.quaternion.angleTo(rotation) < 1e-7, 'Reapplying a viewfinder never accumulates camera roll');
    applyPreviewCamera(viewfinderCamera, source, { width, height });
    assert.equal(viewfinderCamera.view.enabled, false, 'Floating preview and export clear a former view offset');
    assert.equal(viewfinderCamera.aspect, getAspectRatio(aspectRatio), 'Floating preview and export retain the camera aspect ratio');
    applyPreviewCamera(viewfinderCamera, source, { width: 0, height }, frame);
    assert.ok(viewfinderCamera.projectionMatrix.elements.every(Number.isFinite), 'Unmeasured canvases keep a finite projection');
  }
}
const snapshot = { position: [11, 6, 9], target: [2, 1, -3], fov: 67 };
const snapshotBefore = structuredClone(snapshot);
const restored = new THREE.PerspectiveCamera();
const restoredTarget = new THREE.Vector3();
applyPreviewCamera(restored, object({ type: 'camera', roll: 31, fov: 90 }), { width: 1000, height: 700 }, { width: 500, height: 500 });
restored.up.set(1, 0, 0);
restoreDirectorCamera(restored, restoredTarget, { width: 600, height: 900 }, snapshot);
close(restored.position.toArray(), snapshot.position);
close(restoredTarget.toArray(), snapshot.target);
close(restored.up.toArray(), [0, 1, 0]);
assert.equal(restored.fov, 67);
assert.equal(restored.aspect, 2 / 3);
assert.equal(restored.view.enabled, false);
const expectedDirector = new THREE.PerspectiveCamera(67, 2 / 3); expectedDirector.position.set(...snapshot.position); expectedDirector.lookAt(...snapshot.target);
close(restored.quaternion.toArray(), expectedDirector.quaternion.toArray());
assert.deepEqual(snapshot, snapshotBefore, 'Restoring a director view never mutates the saved snapshot');

const sceneFile = resolve(__dirname, '../components/stage/scene.tsx');
const sceneSource = ts.createSourceFile(sceneFile, readFileSync(sceneFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const sceneFunction = name => sceneSource.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
function evaluateSceneNode(node, context) {
  const code = ts.transpileModule(`const extracted = ${node.getText(sceneSource)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function('context', `with (context) { ${code}; return extracted; }`)(context);
}
const dreiRequire = createRequire(realpathSync(require.resolve('@react-three/drei')));
const { SkeletonUtils } = dreiRequire('three-stdlib');
const importedSource = new THREE.Group();
const importedNested = new THREE.Group(); importedNested.name = 'nested';
const importedMaterial = new THREE.MeshStandardMaterial({ color: '#2f596c', opacity: 0.65, transparent: true });
const importedMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), importedMaterial);
importedMesh.name = 'static'; importedMesh.position.set(1, 0.2, 0); importedMesh.receiveShadow = true;
const importedGeometry = new THREE.BoxGeometry(1, 2, 1).translate(0, 1, 0);
const vertexCount = importedGeometry.getAttribute('position').count;
importedGeometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(vertexCount * 4), 4));
importedGeometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: vertexCount * 4 }, (_, index) => index % 4 === 0 ? 1 : 0), 4));
const importedSkin = new THREE.SkinnedMesh(importedGeometry, importedMaterial); importedSkin.name = 'skinned';
const importedBone = new THREE.Bone(); importedBone.name = 'rootBone'; importedBone.position.set(0, 0.25, 0);
importedSkin.add(importedBone); importedSkin.bind(new THREE.Skeleton([importedBone]));
importedNested.add(importedMesh, importedSkin); importedSource.add(importedNested);
const normalizedFactory = sceneFunction('NormalizedModel').body.statements.filter(ts.isVariableStatement)
  .flatMap(node => [...node.declarationList.declarations]).find(node => node.name.getText(sceneSource) === 'normalized').initializer.arguments[0];
const importedNormalized = evaluateSceneNode(normalizedFactory, {
  THREE, model: importedSource, name: '男性 · 标准', mannequin: false, cloneSkeleton: SkeletonUtils.clone, isolateModelMaterials,
})();
const normalizedMesh = importedNormalized.instance.getObjectByName('static');
const normalizedSkin = importedNormalized.instance.getObjectByName('skinned');
for (const mesh of [normalizedMesh, normalizedSkin]) {
  assert.equal(mesh.castShadow, true, 'Every nested imported mesh, including skinned characters, casts shadows');
  assert.equal(mesh.receiveShadow, true, 'Imported meshes also receive scene shadows');
  assert.equal(mesh.material.color.getHexString(), '2f596c', 'Shadow initialization preserves model appearance');
  assert.equal(mesh.material.opacity, 0.65);
  assert.notEqual(mesh.material, importedMaterial, 'Imported instance materials stay isolated');
}
assert.equal(importedMesh.castShadow, false, 'Shadow initialization does not mutate cached source meshes');
assert.equal(importedMesh.receiveShadow, true);
assert.equal(importedSkin.castShadow, false);
assert.equal(importedSkin.receiveShadow, false);
assert.equal(importedNormalized.instance.getObjectByName('nested').castShadow, false, 'Non-mesh nodes retain their shadow flags');
assert.equal(importedNormalized.instance.getObjectByName('rootBone').receiveShadow, false);
assert.equal(normalizedSkin.skeleton.bones[0], importedNormalized.instance.getObjectByName('rootBone'), 'Cloned skinning keeps the cloned bone binding');
assert.notEqual(normalizedSkin.skeleton.bones[0], importedBone);
assert.deepEqual(importedNormalized.restPositions.rootBone, [0, 0.25, 0]);
assert.equal(importedNormalized.pickMeshes.length, 2);
close(importedNormalized.dimensions, [1.53, 1.8, 0.9]);
close([importedNormalized.bottom], [0]);
importedNormalized.disposeMaterials();
const { OrbitControls: DirectorOrbitControls } = dreiRequire('three-stdlib');
const directorControlsElement = sceneFunction('DirectorControls').body.statements.find(ts.isReturnStatement).expression;
const directorOrbitProps = Object.fromEntries(directorControlsElement.attributes.properties
  .filter(attribute => ['minPolarAngle', 'maxPolarAngle', 'enableDamping', 'dampingFactor'].includes(attribute.name?.getText(sceneSource)))
  .map(attribute => [attribute.name.getText(sceneSource), attribute.initializer ? evaluateSceneNode(attribute.initializer.expression, {}) : true]));
for (const [axis, direction] of [
  ['-Y', [0, -1, 0]], ['+Y', [0, 1, 0]], ['+X', [1, 0, 0]],
  ['-X', [-1, 0, 0]], ['+Z', [0, 0, 1]], ['-Z', [0, 0, -1]],
]) {
  const axisCamera = new THREE.PerspectiveCamera(50, 16 / 9);
  axisCamera.position.set(7, 5, 8);
  const axisControls = new DirectorOrbitControls(axisCamera);
  Object.assign(axisControls, directorOrbitProps);
  axisControls.target.set(3, 2, -4);
  const gizmoOrientation = new THREE.Object3D();
  gizmoOrientation.lookAt(new THREE.Vector3(...direction));
  axisCamera.position.set(0, 0, 1).applyQuaternion(gizmoOrientation.quaternion).multiplyScalar(10).add(axisControls.target);
  axisCamera.up.set(0, 1, 0).applyQuaternion(gizmoOrientation.quaternion).normalize();
  axisCamera.quaternion.copy(gizmoOrientation.quaternion);
  axisControls.update();
  axisCamera.up.set(0, 1, 0);
  for (let frame = 0; frame < 120; frame++) axisControls.update();
  const offset = axisCamera.position.clone().sub(axisControls.target);
  assert.ok(offset.clone().normalize().dot(new THREE.Vector3(...direction)) > 1 - 1e-8,
    `${axis} gizmo view survives restoring world-up and subsequent OrbitControls updates`);
  assert.ok(Math.abs(offset.length() - 10) < 1e-6, 'Axis switching preserves the orbit distance');
  close(axisControls.target.toArray(), [3, 2, -4]);
  axisControls.dispose();
}
const world = sceneFunction('World');
const worldVariable = name => world.body.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => node.name.getText(sceneSource) === name).initializer;
const hiddenCamera = object({ id: 'hidden-camera', type: 'camera', visible: false, cameraKeyframes: { position: [{ time: 0, value: [0, 1, 4] }, { time: 2, value: [4, 1, 4] }] } });
const cameraContext = { objects: [object({ id: 'visible-camera', type: 'camera' }), hiddenCamera], selectedId: hiddenCamera.id, preview: true, currentTime: 1, getAnimatedStageObject };
cameraContext.sourceCamera = evaluateSceneNode(worldVariable('sourceCamera'), cameraContext);
assert.equal(cameraContext.sourceCamera.id, hiddenCamera.id, 'A hidden camera remains selectable as the preview viewpoint');
close(evaluateSceneNode(worldVariable('previewCamera'), cameraContext).position, [2, 1, 4]);

const directorEffects = sceneFunction('DirectorControls').body.statements.filter(ts.isExpressionStatement).map(node => node.expression).filter(ts.isCallExpression);
const restoreEffect = directorEffects.find(node => node.expression.getText(sceneSource) === 'useLayoutEffect').arguments[0];
const focusEffect = directorEffects.find(node => node.expression.getText(sceneSource) === 'useEffect' && node.arguments[0].getText(sceneSource).includes('handledViewKeys.current.focus')).arguments[0];
const directorState = {
  camera: restored, controls: { current: { target: restoredTarget, update() {} } }, size: { width: 900, height: 600 },
  directorView: snapshot, handledViewKeys: { current: { reset: 2, focus: 4 } }, resetKey: 2, focusKey: 4,
  restoredCamera: { current: null }, selectedRef: { current: object({ position: [5, 2, 3] }) }, restoreDirectorCamera,
  emitView() {}, invalidate() {},
};
const restoreEffectRun = () => evaluateSceneNode(restoreEffect, directorState)();
const focusEffectRun = () => evaluateSceneNode(focusEffect, directorState)();
restoreEffectRun(); focusEffectRun();
close(restored.position.toArray(), snapshot.position);
assert.equal(restored.aspect, 1.5, 'Director restoration uses the current canvas aspect');
restored.position.set(12, 7, 10); restoreEffectRun();
close(restored.position.toArray(), [12, 7, 10]);
directorState.restoredCamera.current = null; restoreEffectRun(); focusEffectRun();
close(restored.position.toArray(), snapshot.position);
directorState.restoredCamera.current = null; directorState.focusKey = 5; restoreEffectRun(); focusEffectRun();
close(restored.position.toArray(), [8, 4, 7]);
close(restoredTarget.toArray(), [5, 2, 3]);
assert.equal(directorState.handledViewKeys.current.focus, 5, 'A new focus request still runs when leaving camera preview');
directorState.focusKey = 6; directorState.selectedRef.current = undefined; focusEffectRun();
directorState.selectedRef.current = object({ position: [20, 0, 0] }); directorState.restoredCamera.current = null; restoreEffectRun(); focusEffectRun();
close(restored.position.toArray(), snapshot.position);
assert.equal(directorState.handledViewKeys.current.focus, 6, 'A missing focus subject cannot replay a stale request on another object');
directorState.restoredCamera.current = null; directorState.resetKey = 3; restoreEffectRun();
close(restored.position.toArray(), [7, 5, 8]);
close(restoredTarget.toArray(), [0, 0.8, 0]);
assert.equal(restored.fov, 50, 'Only a changed reset key restores the default lens and view');
const { getCameraValue, getCameraEasingProgress, getCameraTrackFrames, isCameraEasing } = loadModule('components/stage/camera.ts');
const animatedCamera = object({ type: 'camera', cameraKeyframes: {
  position: [{ time: 2, value: [8, 4, 0] }, { time: 0, value: [0, 0, 0], easing: 'ease-in', motionId: 'move' }],
  target: [{ time: 0, value: [0, 1, 0], easing: 'ease-out' }, { time: 2, value: [4, 1, 0] }],
} });
const cameraBefore = structuredClone(animatedCamera);
close(getCameraValue(animatedCamera, 'position', -1), [0, 0, 0]);
close(getCameraValue(animatedCamera, 'position', 3), [8, 4, 0]);
assert.ok(getCameraValue(animatedCamera, 'position', 1)[0] < 4, 'Ease-in starts more slowly');
assert.ok(getCameraValue(animatedCamera, 'target', 1)[0] > 2, 'Target track eases independently');
close(getAnimatedStageObject(animatedCamera, 1).position, getCameraValue(animatedCamera, 'position', 1));
close(getAnimatedStageObject(animatedCamera, 1).target, getCameraValue(animatedCamera, 'target', 1));
assert.deepEqual(animatedCamera, cameraBefore, 'Sorting, drawing and evaluating never mutate persisted keys');
assert.deepEqual(getCameraTrackFrames(animatedCamera, 'position').map(frame => frame.time), [0, 2]);
assert.equal(getCameraTrackFrames(object({ cameraKeyframes: { position: [] }, cameraPath: [[1, 2, 3]] }), 'position').length, 0, 'Deleted keys never resurrect a stale path');
assert.equal(getCameraTrackFrames(object({ cameraPath: [[1, 2, 3]] }), 'position').length, 2, 'Legacy path-only scenes retain their reference line');
assert.ok(Math.abs(getCameraEasingProgress([0, 0, 0, 1], 0.125) - 0.5) < 1e-6, 'Cubic easing inverts x before evaluating y');
for (const easing of ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold', [0, 0, 0, 1], [1, 0, 1, 1]]) {
  assert.equal(getCameraEasingProgress(easing, 0), 0);
  assert.equal(getCameraEasingProgress(easing, 1), 1);
  for (const progress of [0.0001, 0.2, 0.5, 0.9, 0.9999]) assert.ok(Number.isFinite(getCameraEasingProgress(easing, progress)));
}
for (const invalid of ['unknown', null, [], [0, 1, 2], [0, 0, NaN, 1], [-1, 0, 1, 1], [0, 0, 1, Infinity]]) assert.equal(isCameraEasing(invalid), false);
const holdCamera = object({ type: 'camera', cameraKeyframes: { position: [
  { time: 0, value: [0, 0, 0], easing: 'hold' }, { time: 1, value: [5, 0, 0] }, { time: 2, value: [10, 0, 0] },
] } });
close(getCameraValue(holdCamera, 'position', 0.999), [0, 0, 0]);
close(getCameraValue(holdCamera, 'position', 1), [5, 0, 0]);
close(getCameraValue(holdCamera, 'position', 1.5), [7.5, 0, 0]);
const { getCharacterValue } = loadModule('components/stage/character.ts');
for (const type of ['character', 'prop']) for (const property of ['position', 'rotation', 'scale']) {
  for (const easing of [undefined, 'linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold', [0, 0, 0, 1]]) {
    const curveObject = object({ type, characterKeyframes: { [property]: [
      { time: 4, value: [10, 20, 30] }, { time: 0, value: [2, 4, 6], easing, actionId: 'path' },
    ] } });
    const originalCurveObject = structuredClone(curveObject);
    const progress = getCameraEasingProgress(easing, 0.125);
    const expected = [2, 4, 6].map((value, axis) => value + ([10, 20, 30][axis] - value) * progress);
    close(getCharacterValue(curveObject, property, 0.5), expected);
    close(getAnimatedStageObject(curveObject, 0.5)[property], expected);
    close(getCharacterValue(curveObject, property, -1), [2, 4, 6]);
    close(getCharacterValue(curveObject, property, 5), [10, 20, 30]);
    assert.deepEqual(curveObject, originalCurveObject, 'Evaluating character and prop curves never mutates their frames');
  }
  const heldObject = object({ type, characterKeyframes: { [property]: [
    { time: 0, value: [0, 0, 0], easing: 'hold' },
    { time: 1, value: [5, 10, 15], easing: 'hold' }, { time: 2, value: [10, 20, 30] },
  ] } });
  close(getCharacterValue(heldObject, property, 0.5), [0, 0, 0]);
  close(getCharacterValue(heldObject, property, 1), [5, 10, 15]);
  close(getCharacterValue(heldObject, property, 1.5), [5, 10, 15]);
  close(getCharacterValue(heldObject, property, 2), [10, 20, 30]);
}
const { createBezierPath } = loadModule('components/stage/camera.ts');
const pathPoints = [[0, 0, 0], [4, 0, 1], [4, 0, 6]];
const motionCurve = createBezierPath(pathPoints);
for (const type of ['character', 'prop']) for (const easing of [undefined, 'ease-in', [0, 0, 0, 1], 'hold']) {
  const pathObject = object({ type, position: pathPoints[0], pathOrigin: pathPoints[0], path: pathPoints.slice(1), pathActionId: 'move', pathAutoRotate: true,
    actions: [{ id: 'move', name: '移动路径', kind: 'walk', start: 2, duration: 4 }],
    characterKeyframes: { position: pathPoints.map((value, index) => ({ time: 2 + index * 2, value, easing, actionId: 'move' })) },
  });
  const beforePath = structuredClone(pathObject);
  for (const time of [2, 3, 4, 5, 6]) {
    const segmentStart = time < 4 ? 2 : 4;
    const easedTime = easing === undefined || time === 6 ? time : segmentStart + 2 * getCameraEasingProgress(easing, (time - segmentStart) / 2);
    const progress = (easedTime - 2) / 4;
    const point = motionCurve.getPoint(progress);
    const tangent = motionCurve.getTangent(progress);
    const evaluated = getAnimatedStageObject(pathObject, time);
    const bounce = type === 'character' ? Math.abs(Math.sin(time * 7)) * 0.035 : 0;
    close(evaluated.position, [point.x, point.y + bounce, point.z]);
    close(evaluated.rotation, [0, Math.atan2(tangent.x, tangent.z), 0]);
  }
  assert.deepEqual(pathObject, beforePath, 'Path easing preserves the persisted path, action and keyframes');
  const unbound = { ...pathObject, pathActionId: undefined, characterKeyframes: { position: pathObject.characterKeyframes.position.map(({ actionId, ...frame }) => frame) } };
  close(getAnimatedStageObject(unbound, 3).position, getAnimatedStageObject(pathObject, 3).position);
  const unrelated = { ...pathObject, characterKeyframes: { position: pathObject.characterKeyframes.position.map(frame => ({ ...frame, actionId: 'other' })) } };
  const linearPoint = motionCurve.getPoint(0.25);
  close(getAnimatedStageObject(unrelated, 3).position, [linearPoint.x, linearPoint.y + (type === 'character' ? Math.abs(Math.sin(21)) * 0.035 : 0), linearPoint.z]);
  close(getAnimatedStageObject({ ...pathObject, pathActionId: 'other' }, 3).position, getAnimatedStageObject(unrelated, 3).position);
}
console.log('stage rendering parity passed');

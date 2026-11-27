const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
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
const { getDimensionScale, getPropBaseDimensions, getLocalModelBounds, getAnimatedStageObject, isolateModelMaterials, applyObjectAppearance, navigateDirectorCamera, getAspectRatio } = loadModule('components/stage/scene-properties.ts');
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
console.log('stage rendering parity passed');

import * as THREE from "three";
import { createBezierPath, getCameraEasingProgress, getCameraValue } from "./camera";
import { getCharacterValue } from "./character";
import { PROCEDURAL_BY_NAME } from "./procedural-catalog";
import type { AspectRatio, StageObject, StagePoint } from "./types";
import type { DirectorView } from "./camera-shots";

const GEOMETRY_DIMENSIONS: Record<string, StagePoint> = {
  简化人体: [0.46, 1.7, 0.42], 立方体: [1, 1, 1], 球体: [1, 1, 1], 长方体: [1.6, 1, 0.8],
  圆柱体: [1, 1, 1], 圆锥体: [1, 1, 1], 四棱锥: [0.99, 1, 0.99], 圆环体: [1.48, 0.32, 1.48],
  基础平面: [2, 0.001, 2], 胶囊体: [0.8, 2, 0.8], 圆盘: [1, 0.04, 1], 半圆弧: [1, 0.56, 0.12], 半圆柱: [1, 1, 1],
};

export function getPropBaseDimensions(object: StageObject): StagePoint {
  return [...(PROCEDURAL_BY_NAME.get(object.name)?.dimensions ?? GEOMETRY_DIMENSIONS[object.name] ?? (object.modelUrl ? [1, 1.8, 1] : [1, 1, 1]))] as StagePoint;
}

export function getDimensionScale(base: StagePoint, dimensions?: StagePoint): StagePoint {
  return base.map((value, axis) => dimensions && Number.isFinite(dimensions[axis]) && dimensions[axis] > 0
    ? dimensions[axis] / Math.max(0.001, value) : 1) as StagePoint;
}

export function getLocalModelBounds(model: THREE.Object3D): THREE.Box3 {
  model.updateWorldMatrix(true, true);
  const inverse = model.matrixWorld.clone().invert();
  const bounds = new THREE.Box3();
  model.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry.computeBoundingBox();
    if (!child.geometry.boundingBox) return;
    const transform = new THREE.Matrix4().multiplyMatrices(inverse, child.matrixWorld);
    bounds.union(child.geometry.boundingBox.clone().applyMatrix4(transform));
  });
  return bounds;
}

export function getAspectRatio(value?: AspectRatio): number {
  const [width, height] = (value ?? "16:9").split(":").map(Number);
  return Number.isFinite(width / height) && width > 0 && height > 0 ? width / height : 16 / 9;
}

type ViewportSize = { width: number; height: number };

export function applyPreviewCamera(camera: THREE.Camera, object: StageObject | undefined, size: ViewportSize, viewfinder?: ViewportSize) {
  camera.position.set(...(object?.position ?? [0, 1.6, 4]));
  camera.up.set(0, 1, 0);
  camera.lookAt(...(object?.target ?? [0, 1, 0]));
  camera.rotateZ(THREE.MathUtils.degToRad(object?.roll ?? 0));
  if (!(camera instanceof THREE.PerspectiveCamera)) return;
  camera.fov = object?.fov ?? 50;
  if (viewfinder && viewfinder.width > 0 && viewfinder.height > 0 && size.width > 0 && size.height > 0) {
    camera.setViewOffset(viewfinder.width, viewfinder.height, (viewfinder.width - size.width) / 2, (viewfinder.height - size.height) / 2, size.width, size.height);
  } else {
    camera.aspect = getAspectRatio(object?.aspectRatio);
    camera.clearViewOffset();
  }
}

export function restoreDirectorCamera(camera: THREE.Camera, target: THREE.Vector3, size: ViewportSize, view?: DirectorView) {
  camera.up.set(0, 1, 0);
  camera.position.set(...(view?.position ?? [7, 5, 8]));
  target.set(...(view?.target ?? [0, 0.8, 0]));
  camera.lookAt(target);
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.fov = view?.fov ?? 50;
    camera.aspect = Math.max(1, size.width) / Math.max(1, size.height);
    camera.clearViewOffset();
  }
}

export function getAnimatedStageObject(object: StageObject, time: number): StageObject {
  if (object.type === "camera") return {
    ...object,
    position: getCameraValue(object, "position", time) as StagePoint,
    target: getCameraValue(object, "target", time) as StagePoint,
    fov: getCameraValue(object, "fov", time) as number,
    roll: getCameraValue(object, "roll", time) as number,
  };
  const animated = {
    ...object,
    position: getCharacterValue(object, "position", time),
    rotation: getCharacterValue(object, "rotation", time),
    scale: getCharacterValue(object, "scale", time),
  };
  const action = object.actions?.findLast((item) => time >= item.start && time <= item.start + item.duration);
  if (!action) return animated;
  const progress = THREE.MathUtils.clamp((time - action.start) / Math.max(action.duration, 0.0001), 0, 1);
  if (action.kind !== "action" && object.path) {
    const curve = createBezierPath([object.pathOrigin ?? object.position, ...object.path]);
    if (curve) {
      const frames = [...(object.characterKeyframes?.position ?? [])].filter((frame) => object.pathActionId
        ? action.id === object.pathActionId && frame.actionId === object.pathActionId
        : frame.actionId ? frame.actionId === action.id : frame.time >= action.start && frame.time <= action.start + action.duration
      ).sort((a, b) => a.time - b.time);
      const index = frames.findIndex((frame, index) => index < frames.length - 1 && time >= frame.time && time < frames[index + 1].time);
      const from = frames[index];
      const to = frames[index + 1];
      const pathTime = from?.easing !== undefined && to
        ? from.time + (to.time - from.time) * getCameraEasingProgress(from.easing, (time - from.time) / (to.time - from.time)) : time;
      const pathProgress = THREE.MathUtils.clamp((pathTime - action.start) / Math.max(action.duration, 0.0001), 0, 1);
      const point = curve.getPoint(pathProgress);
      const tangent = curve.getTangent(pathProgress);
      const bounce = object.type === "character" ? Math.abs(Math.sin(time * (action.kind === "run" ? 12 : 7))) * 0.035 : 0;
      return { ...animated, position: [point.x, point.y + bounce, point.z], rotation: object.pathAutoRotate ? [animated.rotation[0], Math.atan2(tangent.x, tangent.z), animated.rotation[2]] : animated.rotation };
    }
  }
  if (object.type !== "character" || action.motionAssetId || action.motionUrl) return animated;
  const lean = ["鞠躬", "低头闪避"].some((name) => action.name.includes(name)) ? Math.sin(progress * Math.PI) * 0.45 : 0;
  const sway = ["祈祷", "听音乐"].some((name) => action.name.includes(name)) ? Math.sin(time * 5) * 0.08 : 0;
  const bounce = action.name.includes("跺脚") ? Math.abs(Math.sin(time * 9)) * 0.06 : 0;
  return { ...animated, position: [animated.position[0], animated.position[1] + bounce, animated.position[2]], rotation: [animated.rotation[0] + lean, animated.rotation[1], animated.rotation[2] + sway] };
}

type AppearanceMaterial = THREE.Material & { color?: THREE.Color };
type MaterialBaseline = { color?: THREE.Color; opacity: number; transparent: boolean; depthWrite: boolean };
const materialBaselines = new WeakMap<THREE.Material, MaterialBaseline>();

function rememberMaterial(material: AppearanceMaterial) {
  if (!materialBaselines.has(material)) materialBaselines.set(material, {
    color: material.color?.clone(), opacity: material.opacity, transparent: material.transparent, depthWrite: material.depthWrite,
  });
  return materialBaselines.get(material)!;
}

export function isolateModelMaterials(model: THREE.Object3D): () => void {
  const instances = new Map<THREE.Material, THREE.Material>();
  model.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const clone = (source: THREE.Material) => {
      if (!instances.has(source)) instances.set(source, source.clone());
      return instances.get(source)!;
    };
    child.material = Array.isArray(child.material) ? child.material.map(clone) : clone(child.material);
  });
  return () => instances.forEach((material) => material.dispose());
}

export function applyObjectAppearance(model: THREE.Object3D, color?: string, opacity = 100) {
  const fraction = THREE.MathUtils.clamp(opacity / 100, 0, 1);
  model.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const materials: AppearanceMaterial[] = Array.isArray(child.material) ? child.material : [child.material];
    materials.forEach((material) => {
      const original = rememberMaterial(material);
      if (material.color && original.color) material.color.copy(color ? new THREE.Color(color) : original.color);
      material.opacity = original.opacity * fraction;
      material.transparent = original.transparent || fraction < 1;
      material.depthWrite = original.depthWrite && fraction === 1;
      material.needsUpdate = true;
    });
  });
}

export function navigateDirectorCamera(camera: THREE.Camera, target: THREE.Vector3, keys: ReadonlySet<string>, delta: number): boolean {
  const moving = ["w", "a", "s", "d", "q", "e"].some((key) => keys.has(key));
  const rotating = ["i", "j", "k", "l"].some((key) => keys.has(key));
  const zooming = camera instanceof THREE.PerspectiveCamera && ["-", "=", "+"].some((key) => keys.has(key));
  if (!moving && !rotating && !zooming) return false;
  const speed = 4.5 * (keys.has("shift") ? 3 : 1) * delta;
  const forward = camera.getWorldDirection(new THREE.Vector3());
  const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
  if (moving) {
    const movement = new THREE.Vector3();
    if (keys.has("w")) movement.add(forward);
    if (keys.has("s")) movement.sub(forward);
    if (keys.has("d")) movement.add(right);
    if (keys.has("a")) movement.sub(right);
    if (keys.has("e")) movement.y += 1;
    if (keys.has("q")) movement.y -= 1;
    movement.normalize().multiplyScalar(speed);
    camera.position.add(movement);
    target.add(movement);
  }
  if (rotating) {
    const distance = Math.max(0.1, camera.position.distanceTo(target));
    const yaw = ((keys.has("j") ? 1 : 0) - (keys.has("l") ? 1 : 0)) * delta;
    const pitch = ((keys.has("i") ? 1 : 0) - (keys.has("k") ? 1 : 0)) * delta;
    forward.applyAxisAngle(camera.up, yaw).applyAxisAngle(right, pitch).normalize();
    if (Math.abs(forward.dot(camera.up)) < 0.995) target.copy(camera.position).addScaledVector(forward, distance);
    camera.lookAt(target);
  }
  if (zooming && camera instanceof THREE.PerspectiveCamera) {
    camera.fov = THREE.MathUtils.clamp(camera.fov + ((keys.has("-") ? 1 : 0) - (keys.has("=") || keys.has("+") ? 1 : 0)) * delta * 35, 10, 120);
    camera.updateProjectionMatrix();
  }
  return true;
}

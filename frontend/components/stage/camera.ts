import * as THREE from "three";
import { CameraEasing, CameraKeyframe, CameraProperty, StageObject, StagePoint } from "./types";

export const CAMERA_EASING_PRESETS = {
  linear: { label: "线性", points: [0, 0, 1, 1] },
  "ease-in": { label: "缓入", points: [0.42, 0, 1, 1] },
  "ease-out": { label: "缓出", points: [0, 0, 0.58, 1] },
  "ease-in-out": { label: "缓入缓出", points: [0.65, 0, 0.35, 1] },
  hold: { label: "保持", points: [0, 0, 1, 1] },
} satisfies Record<string, { label: string; points: [number, number, number, number] }>;

export function isCameraEasing(value: unknown): value is CameraEasing {
  return typeof value === "string" ? Object.hasOwn(CAMERA_EASING_PRESETS, value)
    : Array.isArray(value) && value.length === 4 && value.every((point) => typeof point === "number" && Number.isFinite(point) && point >= 0 && point <= 1);
}

export function getCameraEasingPoints(easing: CameraEasing = "linear"): [number, number, number, number] {
  return Array.isArray(easing) ? easing : CAMERA_EASING_PRESETS[easing].points;
}

export function getCameraEasingProgress(easing: CameraEasing | undefined, progress: number): number {
  const time = Math.max(0, Math.min(1, progress));
  if (time === 0 || time === 1 || !easing || easing === "linear" || !isCameraEasing(easing)) return time;
  if (easing === "hold") return 0;
  const [x1, y1, x2, y2] = getCameraEasingPoints(easing);
  const sample = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  let low = 0;
  let high = 1;
  // Time is the Bezier x coordinate, not its curve parameter.
  for (let index = 0; index < 28; index += 1) {
    const middle = (low + high) / 2;
    if (sample(middle, x1, x2) < time) low = middle;
    else high = middle;
  }
  return sample((low + high) / 2, y1, y2);
}

export function getCameraTrackFrames(object: StageObject, property: "position" | "target"): CameraKeyframe[] {
  const frames = object.cameraKeyframes?.[property];
  if (frames !== undefined) return frames.filter((frame) => Array.isArray(frame.value)).slice().sort((a, b) => a.time - b.time);
  const points = property === "position" ? object.cameraPath : object.targetPath;
  if (!points?.length) return [];
  const origin = property === "position" ? object.cameraPathOrigin ?? object.position : object.targetPathOrigin ?? object.target ?? [0, 1, 0];
  return [origin, ...points].map((value, index) => ({ time: index * 1.5, value: value as StagePoint }));
}

export function createBezierPath(points: StagePoint[]) {
  if (points.length < 2) return null;
  const vectors = points.map((point) => new THREE.Vector3(...point));
  const path = new THREE.CurvePath<THREE.Vector3>();
  for (let index = 0; index < vectors.length - 1; index += 1) {
    const start = vectors[index];
    const end = vectors[index + 1];
    const previous = vectors[index - 1] ?? start;
    const next = vectors[index + 2] ?? end;
    const controlA = start.clone().add(end.clone().sub(previous).multiplyScalar(1 / 6));
    const controlB = end.clone().sub(next.clone().sub(start).multiplyScalar(1 / 6));
    path.add(new THREE.CubicBezierCurve3(start, controlA, controlB, end));
  }
  return path;
}

export function getCameraBaseValue(object: StageObject, property: CameraProperty): StagePoint | number {
  if (property === "position") return object.position;
  if (property === "target") return object.target ?? [0, 1, 0];
  if (property === "fov") return object.fov ?? 50;
  return object.roll ?? 0;
}

export function getCameraValue(object: StageObject, property: CameraProperty, time: number): StagePoint | number {
  const base = getCameraBaseValue(object, property);
  const frames = [...(object.cameraKeyframes?.[property] ?? [])].sort((a, b) => a.time - b.time);
  if (!frames.length) return base;
  if (time <= frames[0].time) return frames[0].value;
  if (time >= frames[frames.length - 1].time) return frames[frames.length - 1].value;
  const index = frames.findIndex((frame, frameIndex) => frameIndex < frames.length - 1 && time >= frame.time && time < frames[frameIndex + 1].time);
  const from = frames[index];
  const to = frames[index + 1];
  const progress = getCameraEasingProgress(from.easing, (time - from.time) / (to.time - from.time));
  if (typeof from.value === "number" || typeof to.value === "number") return Number(from.value) + (Number(to.value) - Number(from.value)) * progress;
  const fromVector = from.value as StagePoint;
  const toVector = to.value as StagePoint;
  return fromVector.map((value, axis) => value + (toVector[axis] - value) * progress) as StagePoint;
}

export function getCameraGroundIntersection(object: StageObject, time: number): StagePoint {
  const position = new THREE.Vector3(...getCameraValue(object, "position", time) as StagePoint);
  const target = new THREE.Vector3(...getCameraValue(object, "target", time) as StagePoint);
  const direction = target.clone().sub(position).normalize();
  const intersection = new THREE.Ray(position, direction).intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  return intersection?.toArray() ?? [target.x, 0, target.z];
}

export function getCameraPathOrigin(object: StageObject, kind: "camera" | "target", time: number): StagePoint {
  return kind === "target" ? getCameraGroundIntersection(object, time) : getCameraValue(object, "position", time) as StagePoint;
}

export function hasCameraKeyframe(object: StageObject, property: CameraProperty, time: number) {
  return Boolean(object.cameraKeyframes?.[property]?.some((frame) => Math.abs(frame.time - time) < 0.0001));
}


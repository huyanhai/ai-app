import { PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from "three";
import type { StageObject, StagePoint } from "./types";

export type DirectorView = { position: StagePoint; target: StagePoint; fov: number };
export const STAGE_ASSET_MIME = "application/x-director-stage-asset";
export const CAMERA_SHOTS = [
  { name: "正面中景", offset: [0, 0.3, 3.6] },
  { name: "正面特写", offset: [0, 0.45, 1.8] },
  { name: "正面全景", offset: [0, 0.5, 6] },
  { name: "侧面跟拍", offset: [4, 0.3, 0] },
  { name: "侧面近景", offset: [2, 0.4, 0] },
  { name: "背面中景", offset: [0, 0.3, -3.6] },
  { name: "俯拍全景", offset: [0, 6, 3] },
  { name: "45°俯拍", offset: [3.5, 4, 3.5] },
  { name: "低角度仰拍", offset: [0, -0.65, 3.6] },
] satisfies { name: string; offset: StagePoint }[];

export function getSubjectCameraView(subject: StageObject, name: string): DirectorView {
  const shot = CAMERA_SHOTS.find((item) => item.name === name) ?? CAMERA_SHOTS[0];
  const scale = Math.max(0.25, ...subject.scale.map(Math.abs));
  const target: StagePoint = [subject.position[0], subject.position[1] + (subject.type === "character" ? 1 : 0.6) * scale, subject.position[2]];
  const offset = new Vector3(...shot.offset).multiplyScalar(scale).applyAxisAngle(new Vector3(0, 1, 0), subject.rotation[1]);
  return { position: [target[0] + offset.x, Math.max(0.1, target[1] + offset.y), target[2] + offset.z], target, fov: 50 };
}

export function getAssetDropPosition(view: DirectorView, width: number, height: number, x: number, y: number): StagePoint | null {
  if (width <= 0 || height <= 0) return null;
  const camera = new PerspectiveCamera(view.fov, width / height, 0.1, 200);
  camera.position.set(...view.position);
  camera.lookAt(...view.target);
  camera.updateMatrixWorld();
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(x / width * 2 - 1, 1 - y / height * 2), camera);
  const point = ray.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), 0), new Vector3());
  return point && point.length() < 100 ? point.toArray() : null;
}

export function readDraggedAsset(value: string): { type: StageObject["type"]; name: string } | null {
  try {
    const asset = JSON.parse(value);
    return asset && ["character", "prop", "camera"].includes(asset.type) && typeof asset.name === "string" && asset.name.trim() && asset.name.length <= 128 ? { type: asset.type, name: asset.name } : null;
  } catch {
    return null;
  }
}

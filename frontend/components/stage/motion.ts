import * as THREE from "three";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone as cloneSkeleton } from "three/addons/utils/SkeletonUtils.js";
import { StagePoint } from "./types";

export function retargetMotionClip(model: THREE.Object3D, source: THREE.AnimationClip) {
  if (model.getObjectByName("mixamorigHips") || !model.getObjectByName("mixamorig_Hips")) return source;
  const clip = source.clone();
  clip.tracks.forEach((track) => { track.name = track.name.replace(/^mixamorig/, "mixamorig_"); });
  return clip;
}

function disposeModel(model: THREE.Object3D) {
  const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>();
  model.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    resources.add(child.geometry);
    (Array.isArray(child.material) ? child.material : [child.material]).forEach((material) => {
      resources.add(material);
      Object.values(material).forEach((value) => { if (value instanceof THREE.Texture) resources.add(value); });
    });
  });
  resources.forEach((resource) => resource.dispose());
}

export async function getMotionFileDuration(file: File): Promise<number> {
  if (!/\.fbx$/i.test(file.name)) throw new Error("动作只支持 FBX 文件");
  if (!file.size || file.size > 30 * 1024 * 1024) throw new Error("请选择不超过 30MB 的有效 FBX 文件");
  let motion: THREE.Group;
  try { motion = new FBXLoader().parse(await file.arrayBuffer(), ""); }
  catch { throw new Error("无法解析 FBX，请确认文件是有效的动作资源"); }
  try {
    const clip = motion.animations[0];
    if (!clip?.tracks.length || !Number.isFinite(clip.duration) || clip.duration < 0.001) throw new Error("FBX 文件没有有效的动画轨道");
    if (clip.duration > 3600) throw new Error("动作时长不能超过 1 小时");
    return clip.duration;
  } finally { disposeModel(motion); }
}

async function loadCharacterModel(url: string): Promise<THREE.Object3D> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("角色模型加载失败");
  const data = await response.arrayBuffer();
  const header = new TextDecoder().decode(data.slice(0, 80)).trimStart();
  const resourcePath = THREE.LoaderUtils.extractUrlBase(url);
  if (header.startsWith("glTF") || header.startsWith("{")) {
    const draco = new DRACOLoader().setDecoderPath("https://www.gstatic.com/draco/versioned/decoders/1.5.5/");
    try { return (await new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder).parseAsync(data, resourcePath)).scene; }
    finally { draco.dispose(); }
  }
  return new FBXLoader().parse(data, resourcePath);
}

export async function bakeCharacterPose(modelUrl: string, motionUrl: string, sampleTime?: number) {
  const [modelResult, motionResult] = await Promise.allSettled([loadCharacterModel(modelUrl), new FBXLoader().loadAsync(motionUrl)]);
  if (modelResult.status === "rejected") {
    if (motionResult.status === "fulfilled") disposeModel(motionResult.value);
    throw modelResult.reason;
  }
  const model = modelResult.value;
  if (motionResult.status === "rejected") { disposeModel(model); throw motionResult.reason; }
  const motion = motionResult.value;
  let mixer: THREE.AnimationMixer | undefined;
  let target: THREE.Object3D | undefined;
  try {
    const source = motion.animations[0];
    if (!source?.tracks.length || !(source.duration > 0)) throw new Error("动作资源没有有效的动画轨道");
    target = cloneSkeleton(model);
    mixer = new THREE.AnimationMixer(target);
    const clip = retargetMotionClip(target, source);
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    const time = sampleTime === undefined ? Math.max(0, clip.duration - 0.0001) : Math.max(0, Number.isFinite(sampleTime) ? sampleTime : 0) % clip.duration;
    mixer.setTime(time);
    const rotations: Record<string, StagePoint> = {};
    target.traverse((child) => {
      if (child instanceof THREE.Bone && !rotations[child.name]) rotations[child.name] = [child.rotation.x, child.rotation.y, child.rotation.z];
    });
    if (!Object.keys(rotations).length) throw new Error("角色模型不包含骨骼，无法应用静态姿势");
    return rotations;
  } finally {
    mixer?.stopAllAction();
    if (target) mixer?.uncacheRoot(target);
    disposeModel(model);
    disposeModel(motion);
  }
}

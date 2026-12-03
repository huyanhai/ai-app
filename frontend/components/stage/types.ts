export type StageTool = "select" | "translate" | "rotate" | "scale";
export type StagePoint = [number, number, number];
export type StageMode = "static" | "dynamic";
export const ASPECT_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "2.39:1"] as const;
export type AspectRatio = typeof ASPECT_RATIOS[number];
export type CameraProperty = "position" | "target" | "fov" | "roll";
export type CameraEasing = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "hold" | [number, number, number, number];
export type CameraKeyframe = { time: number; value: StagePoint | number; motionId?: string; easing?: CameraEasing };
export type CameraKeyframes = Partial<Record<CameraProperty, CameraKeyframe[]>>;
export type CameraMotion = { id: string; name: string; start: number; duration: number };
export type CharacterProperty = "position" | "rotation" | "scale";

export type CharacterAction = {
  id: string;
  name: string;
  kind: "action" | "walk" | "run";
  start: number;
  duration: number;
  loop?: boolean;
  motionAssetId?: string;
  motionUrl?: string;
};

export type CharacterKeyframe = {
  time: number;
  value: StagePoint;
  actionId?: string;
  easing?: CameraEasing;
};

export type CharacterPose = {
  name: string;
  assetId?: string;
  motionUrl?: string;
  rotations: Record<string, StagePoint>;
  positions?: Record<string, StagePoint>;
};

export type LightSettings = {
  color: string;
  intensity: number;
  horizontal?: number;
  elevation?: number;
  shadow?: boolean;
};

export type StageSettings = {
  environment: string;
  backgroundColor: string;
  groundColor: string;
  showGround: boolean;
  groundOpacity: number;
  exposure: number;
  showGrid: boolean;
  mainLight: LightSettings;
  fillLight: LightSettings;
  rimLight: LightSettings;
  background?: { kind: "panorama" | "plane"; url: string; name: string; rotation?: number; position?: StagePoint; size?: [number, number] };
};

export type StageObject = {
  id: string;
  type: "camera" | "character" | "prop";
  name: string;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  locked: boolean;
  visible?: boolean;
  color?: string;
  opacity?: number;
  dimensions?: StagePoint;
  aspectRatio?: AspectRatio;
  modelUrl?: string;
  modelFormat?: "fbx" | "glb" | "gltf";
  actions?: CharacterAction[];
  characterKeyframes?: Partial<Record<CharacterProperty, CharacterKeyframe[]>>;
  pathAutoRotate?: boolean;
  pose?: CharacterPose;
  path?: StagePoint[];
  pathOrigin?: StagePoint;
  pathActionId?: string;
  target?: StagePoint;
  fov?: number;
  roll?: number;
  cameraPath?: StagePoint[];
  targetPath?: StagePoint[];
  cameraPathOrigin?: StagePoint;
  targetPathOrigin?: StagePoint;
  cameraKeyframes?: CameraKeyframes;
  cameraMotions?: CameraMotion[];
};

export type Shot = {
  id: string;
  name: string;
  image: string;
  duration: number;
  cameraId?: string;
};

export type StageSceneState = { settings: StageSettings; objects: StageObject[] };
export type StageSnapshot = StageSceneState & {
  version?: 2;
  mode?: StageMode;
  staticScene?: StageSceneState;
  dynamicScene?: StageSceneState;
  activeCameraId?: string;
  shots: Shot[];
  captures?: Shot[];
  preview?: string;
  previewVideo?: string;
  previewDuration?: number;
  previewRatio?: AspectRatio;
  previewExportedAt?: string;
  duration?: number;
  frameRate?: number;
  savedAt?: string;
};

export type StageRevision = { revision: number; savedAt: string; label: string; snapshot: StageSnapshot };
export type StageAsset = {
  id: string;
  name: string;
  type: "character" | "prop" | "background" | "motion";
  url: string;
  format: "fbx" | "glb" | "gltf" | "image";
  kind?: "panorama" | "plane";
  duration?: number;
  createdAt: string;
};

export const DEFAULT_SETTINGS: StageSettings = {
  environment: "影棚",
  backgroundColor: "#171717",
  groundColor: "#242424",
  showGround: true,
  groundOpacity: 50,
  exposure: 1.05,
  showGrid: true,
  mainLight: {
    color: "#ffffff",
    intensity: 3.4,
    horizontal: -34,
    elevation: 51,
    shadow: true,
  },
  fillLight: { color: "#ffffff", intensity: 2.1 },
  rimLight: { color: "#ffffff", intensity: 1.1 },
};

export const DEFAULT_OBJECTS: StageObject[] = [
  {
    id: "camera-1",
    type: "camera",
    name: "机位",
    position: [0, 1.6, 4],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    locked: false,
  },
];

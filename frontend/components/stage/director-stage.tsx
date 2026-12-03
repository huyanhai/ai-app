"use client";

import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import {
  Aperture,
  ArrowDownToLine,
  Box,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Compass,
  Cuboid,
  Download,
  Eye,
  EyeOff,
  Film,
  Focus,
  HelpCircle,
  History,
  List,
  Lock,
  Maximize2,
  MoreHorizontal,
  MousePointer2,
  Move3D,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Redo2,
  Rotate3D,
  RotateCcw,
  Route,
  Save,
  Scaling,
  Search,
  SlidersHorizontal,
  Trash2,
  Unlock,
  Undo2,
  X,
} from "lucide-react";
import {
  ColorField,
  NumberField,
  NumericInput,
  StageModal,
  Toggle,
} from "./controls";
import { IconButton } from "@/components/ui/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Slider } from "@/components/ui/slider";
import { AssetPanel } from "./asset-panel";
import { ActionPanel, ActionPreset } from "./action-panel";
import { StageScene } from "./scene";
import { StageTimeline } from "./timeline";
import { PosePanel } from "./pose-panel";
import { CameraPanel } from "./camera-panel";
import { CharacterPanel } from "./character-panel";
import { ObjectPanel } from "./object-panel";
import { ExportDialog } from "./export-dialog";
import { ShotEditor } from "./shot-editor";
import { StageAgentPanel, type StageAgentPanelHandle } from "./agent-panel";
import { StageAgentSidebar } from "./agent-sidebar";
import { useStageDocument } from "./use-stage-document";
import {
  aspectValue,
  exportDimensions,
  getShotAtTime,
  stageError,
  storyboardDuration,
} from "./state";
import { CameraPresetDialog, CameraPresetWizard } from "./camera-preset-panel";
import {
  applyCameraPresetResult,
  CameraPresetDefinition,
  CameraPresetDraft,
  createCameraPresetResult,
} from "./camera-presets";
import { getCharacterValue } from "./character";
import { getAnimatedStageObject } from "./scene-properties";
import { bakeCharacterPose } from "./motion";
import {
  createBezierPath,
  getCameraPathOrigin,
  getCameraValue,
  hasCameraKeyframe,
} from "./camera";
import {
  ASPECT_RATIOS,
  AspectRatio,
  CameraEasing,
  CameraKeyframe,
  CameraMotion,
  CameraProperty,
  CharacterKeyframe,
  CharacterProperty,
  LightSettings,
  Shot,
  StageAsset,
  StageMode,
  StageObject,
  StagePoint,
  StageRevision,
  StageSettings,
  StageSnapshot,
  StageTool,
} from "./types";
import { canvasHistoryApi } from "@/lib/canvas-history";
import { stageApi } from "@/lib/stage-api";
import { NodeType } from "@/components/pipeline/types";
import { NODE_DEFAULT_DATA } from "@/components/pipeline/constants";
import { useCanvasId } from "@/components/pipeline/canvas-workspace-context";
import {
  DirectorView,
  getAssetDropPosition,
  getSubjectCameraView,
  readDraggedAsset,
  STAGE_ASSET_MIME,
} from "./camera-shots";

const ENVIRONMENTS = ["影棚", "城市", "自然", "纯黑"];
const getCharacterModelUrl = (name = "") =>
  name.includes("女性") ? "/stage/models/xbot.fbx" : "/stage/models/ybot.fbx";
const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
const getCharacterPosition = (object: StageObject, time: number): StagePoint =>
  getAnimatedStageObject(object, time).position;

const isCameraMotionFrame = (frame: CameraKeyframe, motion: CameraMotion) =>
  frame.motionId === motion.id ||
  (!frame.motionId &&
    frame.time >= motion.start - 0.0001 &&
    frame.time <= motion.start + motion.duration + 0.0001);
const withCharacterPositionKeyframes = (
  object: StageObject,
  frames: CharacterKeyframe[],
): StageObject => {
  const pathPatch: Partial<StageObject> = {};
  if (object.path !== undefined || object.pathOrigin !== undefined) {
    const pathFrames = object.pathActionId
      ? frames.filter((frame) => frame.actionId === object.pathActionId)
      : frames;
    const points = pathFrames.map((frame) => frame.value);
    pathPatch.pathOrigin = points[0];
    pathPatch.path = points.length ? points.slice(1) : undefined;
    if (!points.length) pathPatch.pathActionId = undefined;
  }
  return {
    ...object,
    characterKeyframes: { ...object.characterKeyframes, position: frames },
    ...pathPatch,
  };
};
const TOOL_ITEMS: {
  id: StageTool;
  label: string;
  key: string;
  icon: typeof MousePointer2;
}[] = [
  { id: "select", label: "选择", key: "0", icon: MousePointer2 },
  { id: "translate", label: "移动", key: "1", icon: Move3D },
  { id: "rotate", label: "旋转", key: "2", icon: Rotate3D },
  { id: "scale", label: "缩放", key: "3", icon: Scaling },
];

export default function DirectorStage({ nodeId }: { nodeId: string }) {
  const router = useRouter();
  const canvasId = useCanvasId();
  const documentState = useStageDocument(canvasId, nodeId);
  const {
    settings,
    setSettings,
    objects,
    setObjects,
    mode,
    shots,
    setShots,
    captures,
    setCaptures,
    duration,
    setDuration,
    frameRate,
    setFrameRate,
    dirty,
    setDirty,
    activeCameraId,
    setActiveCameraId,
  } = documentState;
  const [selectedId, setSelectedId] = useState("");
  const [timelineSelectionActive, setTimelineSelectionActive] = useState(false);
  const [tool, setTool] = useState<StageTool>("translate");
  const [rightPanel, setRightPanel] = useState(true);
  const [objectPanelRatio, setObjectPanelRatio] = useState(0.38);
  const [previewOpen, setPreviewOpen] = useState(true);
  const [previewSize, setPreviewSize] = useState(320);
  const [splitPreview, setSplitPreview] = useState(false);
  const [cameraMenuOpen, setCameraMenuOpen] = useState(false);
  const [mainCameraId, setMainCameraId] = useState<string | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0, left: 0 });
  const [cameraShot, setCameraShot] = useState<string | null>(null);
  const [previewPosition, setPreviewPosition] = useState<{
    right: number;
    top: number;
  } | null>(null);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState({
    camera: true,
    character: true,
    prop: true,
  });
  const [environmentOpen, setEnvironmentOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [overwrite, setOverwrite] = useState(false);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [pendingAsset, setPendingAsset] = useState<{
    type: StageObject["type"];
    name: string;
    asset?: StageAsset;
  } | null>(null);
  const [shotsOpen, setShotsOpen] = useState(false);
  const [storyboardOpen, setStoryboardOpen] = useState(false);
  const [lastExportUrl, setLastExportUrl] = useState("");
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [actionObjectId, setActionObjectId] = useState<string | null>(null);
  const [propertyTab, setPropertyTab] = useState<"object" | "pose">("object");
  const [selectedBone, setSelectedBone] = useState<string>();
  const [pathDraft, setPathDraft] = useState<{
    objectId: string;
    kind: "character" | "camera" | "target";
    origin: StagePoint;
    points: StagePoint[];
    redo: StagePoint[];
  } | null>(null);
  const [pathActionOpen, setPathActionOpen] = useState(false);
  const [cameraPresetCameraId, setCameraPresetCameraId] = useState<
    string | null
  >(null);
  const [cameraPresetDraft, setCameraPresetDraft] =
    useState<CameraPresetDraft | null>(null);
  const [cameraPresetTime, setCameraPresetTime] = useState(0);
  const [freeCameraMovement, setFreeCameraMovement] = useState(false);
  const [showPath, setShowPath] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [storyboardPreview, setStoryboardPreview] = useState(false);
  const [loop, setLoop] = useState(true);
  const [hideEmpty, setHideEmpty] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [timelineOpen, setTimelineOpen] = useState(true);
  const [timelineHeight, setTimelineHeight] = useState(300);
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [resetKey, setResetKey] = useState(0);
  const [focusKey, setFocusKey] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [toast, setToast] = useState("");
  const [nextMode, setNextMode] = useState<StageMode>("dynamic");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyPreview, setHistoryPreview] = useState<StageRevision | null>(
    null,
  );
  const historyDraft = useRef<StageSnapshot | null>(null);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentDocked, setAgentDocked] = useState(false);
  const [agentExpanded, setAgentExpanded] = useState(false);
  const [agentStopping, setAgentStopping] = useState(false);
  const agentControl = useRef<StageAgentPanelHandle>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportSource, setExportSource] = useState("current");
  const [exportResolution, setExportResolution] = useState<1280 | 1920>(1280);
  const [exportFrameRate, setExportFrameRate] = useState(30);
  const [simplifyCharacters, setSimplifyCharacters] = useState(false);
  const [exportConfig, setExportConfig] = useState<{
    source: string;
    ratio: AspectRatio;
    resolution: number;
    frameRate: number;
    simplify: boolean;
    duration: number;
  } | null>(null);
  const [modelDimensions, setModelDimensions] = useState<
    Record<string, StagePoint>
  >({});
  const [pathDuration, setPathDuration] = useState(4);
  const [pathMovement, setPathMovement] = useState<"walk" | "move">("walk");
  const exportSize = exportDimensions(
    exportConfig?.ratio ?? "16:9",
    exportConfig?.resolution ?? 1280,
  );
  const exportScale =
    typeof window === "undefined"
      ? 0.5
      : Math.min(
          0.65,
          (window.innerWidth * 0.8) / exportSize[0],
          (window.innerHeight * 0.75) / exportSize[1],
        );
  const exportReady = useRef<((error?: Error) => void) | null>(null);
  const timelineResize = useRef<{ startY: number; startHeight: number } | null>(
    null,
  );
  const objectPanelResize = useRef<{
    startY: number;
    startHeight: number;
  } | null>(null);
  const directorView = useRef<DirectorView>({
    position: [7, 5, 8],
    target: [0, 0.8, 0],
    fov: 50,
  });
  const previewRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLElement>(null);
  const viewMenuRef = useRef<HTMLDivElement>(null);
  const previewDrag = useRef<{
    kind: "move" | "resize";
    x: number;
    y: number;
    left: number;
    top: number;
    width: number;
  } | null>(null);

  const selectedObject = objects.find((object) => object.id === selectedId);
  const previewCamera =
    objects.find(
      (object) => object.type === "camera" && object.id === activeCameraId,
    ) ?? objects.find((object) => object.type === "camera");
  const playbackShot =
    mode === "dynamic" && shots.length
      ? getShotAtTime(shots, currentTime)
      : undefined;
  const playbackCamera =
    objects.find(
      (object) =>
        object.type === "camera" && object.id === playbackShot?.cameraId,
    ) ?? previewCamera;
  const exportCamera =
    exportConfig?.source === "storyboard"
      ? (objects.find(
          (object) =>
            object.type === "camera" &&
            object.id === getShotAtTime(shots, currentTime)?.cameraId,
        ) ?? previewCamera)
      : (objects.find(
          (object) =>
            object.type === "camera" && object.id === exportConfig?.source,
        ) ?? previewCamera);
  const displayedCamera =
    mode === "dynamic" && (playing || storyboardPreview)
      ? playbackCamera
      : previewCamera;
  const previewAspect = aspectValue(displayedCamera?.aspectRatio);
  const previewHeightRatio = 1 / previewAspect + 0.03;
  const rotationLocked =
    selectedObject?.type !== "camera" && selectedObject?.pathAutoRotate;
  const cameras = objects.filter(
    (object) => object.type === "camera" && object.name.includes(search),
  );
  const characters = objects.filter(
    (object) => object.type === "character" && object.name.includes(search),
  );
  const props = objects.filter(
    (object) => object.type === "prop" && object.name.includes(search),
  );
  const hasCharacterActions = objects.some(
    (object) =>
      object.actions?.length ||
      Object.values(object.characterKeyframes ?? {}).some(
        (frames) => frames?.length,
      ),
  );
  const hasCameraMovement = objects.some((object) =>
    Object.values(object.cameraKeyframes ?? {}).some(
      (frames) => frames?.length,
    ),
  );
  const keyframeTime = Math.round(currentTime * frameRate) / frameRate;
  const cameraPresetCamera = objects.find(
    (object) =>
      object.id === cameraPresetDraft?.cameraId && object.type === "camera",
  );
  const cameraPresetResult =
    cameraPresetCamera && cameraPresetDraft
      ? createCameraPresetResult(
          cameraPresetCamera,
          cameraPresetDraft,
          frameRate,
        )
      : null;
  const cameraPresetObjects =
    cameraPresetCamera && cameraPresetResult
      ? objects.map((object) =>
          object.id === cameraPresetCamera.id
            ? applyCameraPresetResult(object, cameraPresetResult)
            : object,
        )
      : objects;
  const sceneObjects =
    cameraPresetDraft?.step === 3 ? cameraPresetObjects : objects;
  const sceneTime =
    cameraPresetDraft?.step === 3 ? cameraPresetTime : currentTime;
  const mainCamera = sceneObjects.find(
    (object) => object.type === "camera" && object.id === mainCameraId,
  );
  const animatedMainCamera = mainCamera
    ? getAnimatedStageObject(mainCamera, sceneTime)
    : undefined;
  const mainCameraAspect = aspectValue(mainCamera?.aspectRatio);
  const viewfinderWidth = Math.min(
    Math.max(1, viewportSize.width - 160),
    Math.max(1, viewportSize.height - 144) * mainCameraAspect,
  );
  const viewfinderSize = {
    width: viewfinderWidth,
    height: viewfinderWidth / mainCameraAspect,
  };

  useEffect(() => {
    if (pendingAsset || cameraShot || pathDraft || cameraPresetDraft)
      setMainCameraId(null);
  }, [pendingAsset, cameraShot, pathDraft, cameraPresetDraft]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const observer = new ResizeObserver(() => {
      setViewportSize((current) =>
        current.width === viewport.clientWidth &&
        current.height === viewport.clientHeight &&
        current.left === viewport.offsetLeft
          ? current
          : { width: viewport.clientWidth, height: viewport.clientHeight, left: viewport.offsetLeft },
      );
      const width = Math.min(
        previewSize,
        Math.max(160, viewport.clientWidth - 24),
        Math.max(100, viewport.clientHeight - 24) / previewHeightRatio,
      );
      setPreviewSize(width);
      setPreviewPosition((current) => {
        if (!current) return current;
        const right = Math.max(
          12,
          Math.min(current.right, viewport.clientWidth - width - 12),
        );
        const top = Math.max(
          12,
          Math.min(
            current.top,
            viewport.clientHeight - width * previewHeightRatio - 12,
          ),
        );
        return right === current.right && top === current.top
          ? current
          : { right, top };
      });
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [previewSize, previewHeightRatio]);

  useEffect(() => {
    setSelectedBone(undefined);
    if (mode !== "static" || selectedObject?.type !== "character")
      setPropertyTab("object");
  }, [mode, selectedId, selectedObject?.type]);

  useEffect(() => {
    if (dirty) setLastExportUrl("");
    else if (documentState.loaded)
      setLastExportUrl(documentState.current.current.previewVideo ?? "");
  }, [dirty, documentState.loaded]);

  useEffect(() => {
    if (documentState.notice) setToast(documentState.notice);
  }, [documentState.notice]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!playing) return;
    const playbackDuration = exporting
      ? (exportConfig?.duration ?? duration)
      : duration;
    const startedAt = performance.now() - currentTime * 1000;
    let animation = 0;
    const tick = (now: number) => {
      const next = (now - startedAt) / 1000;
      if (next < playbackDuration) setCurrentTime(next);
      else if (loop) {
        setCurrentTime(next % playbackDuration);
      } else {
        setCurrentTime(playbackDuration);
        setPlaying(false);
        return;
      }
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, [duration, exportConfig?.duration, exporting, loop, playing]);

  useEffect(() => {
    if (cameraPresetDraft?.step !== 3) return;
    const start = cameraPresetDraft.start;
    const end = start + cameraPresetDraft.duration;
    setCameraPresetTime(start);
    const timer = window.setInterval(() => {
      setCameraPresetTime((time) => (time + 0.05 >= end ? start : time + 0.05));
    }, 50);
    return () => window.clearInterval(timer);
  }, [
    cameraPresetDraft?.step,
    cameraPresetDraft?.start,
    cameraPresetDraft?.duration,
  ]);

  const updateSettings = useCallback((patch: Partial<StageSettings>) => {
    setSettings((current) => ({ ...current, ...patch }));
    setDirty(true);
  }, []);

  const updateLight = (
    key: "mainLight" | "fillLight" | "rimLight",
    patch: Partial<LightSettings>,
  ) => {
    setSettings((current) => ({
      ...current,
      [key]: { ...current[key], ...patch },
    }));
    setDirty(true);
  };

  const updateObject = useCallback((id: string, next: StageObject) => {
    setObjects((current) =>
      current.map((object) => (object.id === id ? next : object)),
    );
    setDirty(true);
  }, []);

  const patchObject = (patch: Partial<StageObject>) => {
    if (!selectedObject) return;
    updateObject(selectedObject.id, { ...selectedObject, ...patch });
  };

  const dropToGround = useCallback(() => {
    if (mainCamera || !selectedObject || selectedObject.locked) return;
    updateObject(selectedObject.id, {
      ...selectedObject,
      position: [
        selectedObject.position[0],
        selectedObject.type === "camera" ? 0.85 : 0,
        selectedObject.position[2],
      ],
    });
  }, [mainCamera, selectedObject, updateObject]);

  useEffect(() => {
    if (!viewMenuOpen) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        viewMenuRef.current?.contains(target) ||
        (target as Element).closest?.("[data-view-menu-trigger]")
      )
        return;
      setViewMenuOpen(false);
    };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [viewMenuOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        historyOpen ||
        agentBusy ||
        exporting ||
        !documentState.loaded ||
        document.querySelector('[aria-modal="true"]') ||
        target.closest("[role=dialog]")
      )
        return;
      if (
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
        target.isContentEditable
      )
        return;
      if (!mainCamera) {
        const item = TOOL_ITEMS.find((toolItem) => toolItem.key === event.key);
        if (item && (item.id !== "rotate" || !rotationLocked)) setTool(item.id);
        if (event.key.toLowerCase() === "g") dropToGround();
      }
      if (
        event.code === "Space" &&
        mode === "dynamic" &&
        (shots.length || hasCharacterActions || hasCameraMovement)
      ) {
        event.preventDefault();
        if (shots.length) setStoryboardPreview(true);
        setPlaying((value) => !value);
      }
      if (event.key === "Escape") {
        setViewMenuOpen(false);
        setMainCameraId(null);
        setPendingAsset(null);
        setCameraShot(null);
        setCameraMenuOpen(false);
        setSplitPreview(false);
        setPathDraft(null);
        setPathActionOpen(false);
        setActionObjectId(null);
        setFreeCameraMovement(false);
        setCameraPresetDraft(null);
        setCameraPresetCameraId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    dropToGround,
    mainCamera,
    hasCameraMovement,
    hasCharacterActions,
    mode,
    rotationLocked,
    shots.length,
    historyOpen,
    agentBusy,
    exporting,
    documentState.loaded,
  ]);

  const startPath = (objectId: string, movement: "walk" | "move" = "walk") => {
    setPathMovement(movement);
    const object = objects.find((item) => item.id === objectId);
    if (!object) return;
    setSelectedId(objectId);
    setPendingAsset(null);
    setPathDraft({
      objectId,
      kind: "character",
      origin: object.pathOrigin ?? object.position,
      points: object.path ?? [],
      redo: [],
    });
    setShowPath(true);
  };

  const finishObjectPath = () => {
    if (!pathDraft) return;
    const object = objects.find((item) => item.id === pathDraft.objectId);
    if (!object) return;
    const points = [pathDraft.origin, ...pathDraft.points];
    const end = keyframeTime + pathDuration;
    const frames: CharacterKeyframe[] = points.map((value, index) => ({
      time:
        Math.round(
          (keyframeTime + (index * pathDuration) / (points.length - 1)) *
            frameRate,
        ) / frameRate,
      value,
    }));
    updateObject(object.id, {
      ...object,
      path: pathDraft.points,
      pathOrigin: pathDraft.origin,
      pathActionId: undefined,
      characterKeyframes: {
        ...object.characterKeyframes,
        position: [
          ...(object.characterKeyframes?.position ?? []).filter(
            (frame) => frame.time < keyframeTime || frame.time > end,
          ),
          ...frames,
        ].sort((a, b) => a.time - b.time),
      },
    });
    setDuration((value) => Math.max(value, end));
    setPathDraft(null);
    setToast("已生成移动路径关键帧");
  };

  const startCameraPath = (objectId: string, kind: "camera" | "target") => {
    const object = objects.find(
      (item) => item.id === objectId && item.type === "camera",
    );
    if (!object) return;
    setFreeCameraMovement(false);
    setSelectedId(objectId);
    setActiveCameraId(objectId);
    const savedOrigin =
      kind === "camera" ? object.cameraPathOrigin : object.targetPathOrigin;
    setPathDraft({
      objectId,
      kind,
      origin: savedOrigin ?? getCameraPathOrigin(object, kind, currentTime),
      points: (kind === "camera" ? object.cameraPath : object.targetPath) ?? [],
      redo: [],
    });
    setShowPath(true);
  };

  const openCameraPresets = (objectId: string) => {
    setSelectedId(objectId);
    setActiveCameraId(objectId);
    setCameraPresetCameraId(objectId);
    setPreviewOpen(true);
    setPlaying(false);
  };

  const startCameraPreset = (preset: CameraPresetDefinition) => {
    const camera = objects.find(
      (object) =>
        object.id === cameraPresetCameraId && object.type === "camera",
    );
    if (!camera) return;
    const position = getCameraValue(
      camera,
      "position",
      currentTime,
    ) as StagePoint;
    const target = getCameraValue(camera, "target", currentTime) as StagePoint;
    const distance = Math.max(
      1,
      Math.hypot(position[0] - target[0], position[2] - target[2]),
    );
    setCameraPresetDraft({
      cameraId: camera.id,
      preset,
      step: 1,
      position,
      target,
      angle: Math.atan2(position[0] - target[0], position[2] - target[2]),
      distance,
      start: keyframeTime,
      duration: 3,
      amplitude: 1,
      placingTarget: false,
    });
    setCameraPresetCameraId(null);
    setPathDraft(null);
    setPendingAsset(null);
    setPreviewOpen(true);
  };

  const updateCameraPreset = (patch: Partial<CameraPresetDraft>) => {
    setCameraPresetDraft((current) =>
      current ? { ...current, ...patch } : current,
    );
  };

  const applyCameraPreset = () => {
    if (!cameraPresetCamera || !cameraPresetResult || !cameraPresetDraft)
      return;
    updateObject(
      cameraPresetCamera.id,
      applyCameraPresetResult(cameraPresetCamera, cameraPresetResult),
    );
    setDuration((current) => Math.max(current, cameraPresetResult.end));
    setCurrentTime(cameraPresetDraft.start);
    setSelectedId(cameraPresetCamera.id);
    setActiveCameraId(cameraPresetCamera.id);
    setCameraPresetDraft(null);
    setToast(`已添加运镜：${cameraPresetDraft.preset.name}`);
  };

  const startCustomCameraMovement = (kind: "camera" | "target" | "free") => {
    if (!cameraPresetCameraId) return;
    const cameraId = cameraPresetCameraId;
    setCameraPresetCameraId(null);
    startCameraPath(cameraId, kind === "camera" ? "camera" : "target");
    setFreeCameraMovement(kind === "free");
  };

  const finishCameraPath = () => {
    if (!pathDraft || pathDraft.kind === "character") return;
    const object = objects.find((item) => item.id === pathDraft.objectId);
    if (!object) return;
    const property = pathDraft.kind === "target" ? "target" : "position";
    const origin = pathDraft.origin;
    const interval = Math.round(1.5 * frameRate) / frameRate;
    const frames = [origin, ...pathDraft.points].map((value, index) => ({
      time:
        Math.round((keyframeTime + index * interval) * frameRate) / frameRate,
      value,
    }));
    const frameTimes = new Set(frames.map((frame) => frame.time));
    const existingFrames = object.cameraKeyframes?.[property] ?? [];
    updateObject(object.id, {
      ...object,
      ...(property === "target"
        ? { targetPath: pathDraft.points, targetPathOrigin: origin }
        : { cameraPath: pathDraft.points, cameraPathOrigin: origin }),
      cameraKeyframes: {
        ...object.cameraKeyframes,
        [property]: [
          ...existingFrames.filter((frame) => !frameTimes.has(frame.time)),
          ...frames,
        ].sort((a, b) => a.time - b.time),
      },
    });
    setDuration((current) => Math.max(current, frames[frames.length - 1].time));
    if (freeCameraMovement && property === "target") {
      setPathDraft({
        objectId: object.id,
        kind: "camera",
        origin: getCameraPathOrigin(object, "camera", currentTime),
        points: object.cameraPath ?? [],
        redo: [],
      });
      setToast("注视点路径已生成，请继续绘制机位路径");
      return;
    }
    setFreeCameraMovement(false);
    setPathDraft(null);
    setToast(
      property === "target" ? "已生成注视点路径关键帧" : "已生成机位路径关键帧",
    );
  };

  const toggleCameraKeyframe = (objectId: string, property: CameraProperty) => {
    const object = objects.find(
      (item) => item.id === objectId && item.type === "camera",
    );
    if (!object) return;
    const frames = object.cameraKeyframes?.[property] ?? [];
    const exists = hasCameraKeyframe(object, property, keyframeTime);
    const nextFrames = exists
      ? frames.filter((frame) => Math.abs(frame.time - keyframeTime) >= 0.0001)
      : [
          ...frames,
          {
            time: keyframeTime,
            value: getCameraValue(object, property, currentTime),
          },
        ].sort((a, b) => a.time - b.time);
    updateObject(objectId, {
      ...object,
      cameraKeyframes: { ...object.cameraKeyframes, [property]: nextFrames },
    });
  };

  const deleteCameraKeyframes = (
    selection: { cameraId: string; property: CameraProperty; time: number }[],
  ) => {
    setObjects((current) =>
      current.map((object) => {
        const selected = selection.filter(
          (item) => item.cameraId === object.id,
        );
        if (!selected.length) return object;
        const cameraKeyframes = { ...object.cameraKeyframes };
        const pathPatch: Partial<StageObject> = {};
        selected.forEach(({ property, time }) => {
          cameraKeyframes[property] = (cameraKeyframes[property] ?? []).filter(
            (frame) => Math.abs(frame.time - time) >= 0.0001,
          );
        });
        (["position", "target"] as const).forEach((property) => {
          if (!selected.some((item) => item.property === property)) return;
          if (property === "position" && object.cameraPath === undefined)
            return;
          if (property === "target" && object.targetPath === undefined) return;
          const points = (cameraKeyframes[property] ?? []).flatMap((frame) =>
            Array.isArray(frame.value) ? [frame.value] : [],
          );
          if (property === "position") {
            pathPatch.cameraPath = points.length ? points.slice(1) : undefined;
            pathPatch.cameraPathOrigin = points[0];
          } else {
            pathPatch.targetPath = points.length ? points.slice(1) : undefined;
            pathPatch.targetPathOrigin = points[0];
          }
        });
        return { ...object, cameraKeyframes, ...pathPatch };
      }),
    );
    setDirty(true);
  };

  const moveCameraMotion = (
    cameraId: string,
    motionId: string,
    start: number,
  ) => {
    setObjects((current) =>
      current.map((object) => {
        if (object.id !== cameraId) return object;
        const motion = object.cameraMotions?.find(
          (item) => item.id === motionId,
        );
        if (!motion) return object;
        const nextStart = Math.min(
          Math.max(0, start),
          Math.max(0, duration - motion.duration),
        );
        const delta = nextStart - motion.start;
        const cameraKeyframes = { ...object.cameraKeyframes };
        (["position", "target", "fov", "roll"] as const).forEach((property) => {
          const moved = (cameraKeyframes[property] ?? []).map((frame) =>
            isCameraMotionFrame(frame, motion)
              ? {
                  ...frame,
                  time:
                    Math.round((frame.time + delta) * frameRate) / frameRate,
                  motionId,
                }
              : frame,
          );
          const movedTimes = new Set(
            moved
              .filter((frame) => frame.motionId === motionId)
              .map((frame) => frame.time),
          );
          cameraKeyframes[property] = moved
            .filter(
              (frame) =>
                frame.motionId === motionId || !movedTimes.has(frame.time),
            )
            .sort((a, b) => a.time - b.time);
        });
        return {
          ...object,
          cameraMotions: object.cameraMotions?.map((item) =>
            item.id === motionId ? { ...item, start: nextStart } : item,
          ),
          cameraKeyframes,
        };
      }),
    );
    setDirty(true);
  };

  const deleteCameraMotion = (cameraId: string, motionId: string) => {
    setObjects((current) =>
      current.map((object) => {
        if (object.id !== cameraId) return object;
        const motion = object.cameraMotions?.find(
          (item) => item.id === motionId,
        );
        if (!motion) return object;
        const cameraKeyframes = { ...object.cameraKeyframes };
        (["position", "target", "fov", "roll"] as const).forEach((property) => {
          cameraKeyframes[property] = (cameraKeyframes[property] ?? []).filter(
            (frame) => !isCameraMotionFrame(frame, motion),
          );
        });
        const pathPatch: Partial<StageObject> = {};
        if (object.cameraPath !== undefined) {
          const points = (cameraKeyframes.position ?? []).flatMap((frame) =>
            Array.isArray(frame.value) ? [frame.value] : [],
          );
          pathPatch.cameraPath = points.length ? points.slice(1) : undefined;
          pathPatch.cameraPathOrigin = points[0];
        }
        if (object.targetPath !== undefined) {
          const points = (cameraKeyframes.target ?? []).flatMap((frame) =>
            Array.isArray(frame.value) ? [frame.value] : [],
          );
          pathPatch.targetPath = points.length ? points.slice(1) : undefined;
          pathPatch.targetPathOrigin = points[0];
        }
        return {
          ...object,
          cameraMotions: object.cameraMotions?.filter(
            (item) => item.id !== motionId,
          ),
          cameraKeyframes,
          ...pathPatch,
        };
      }),
    );
    setDirty(true);
  };

  const toggleCharacterKeyframe = (
    objectId: string,
    property: CharacterProperty,
  ) => {
    const object = objects.find(
      (item) => item.id === objectId && item.type !== "camera",
    );
    if (!object || (property === "rotation" && object.pathAutoRotate)) return;
    const frames = object.characterKeyframes?.[property] ?? [];
    const exists = frames.some(
      (frame) => Math.abs(frame.time - keyframeTime) < 0.0001,
    );
    const nextFrames = exists
      ? frames.filter((frame) => Math.abs(frame.time - keyframeTime) >= 0.0001)
      : [
          ...frames,
          {
            time: keyframeTime,
            value:
              property === "position"
                ? getCharacterPosition(object, currentTime)
                : getCharacterValue(object, property, currentTime),
          },
        ].sort((a, b) => a.time - b.time);
    updateObject(
      objectId,
      property === "position" && exists
        ? withCharacterPositionKeyframes(object, nextFrames)
        : {
            ...object,
            characterKeyframes: {
              ...object.characterKeyframes,
              [property]: nextFrames,
            },
          },
    );
  };

  const deleteCharacterKeyframes = (
    selection: {
      characterId: string;
      property: CharacterProperty;
      time: number;
    }[],
  ) => {
    setObjects((current) =>
      current.map((object) => {
        const selected = selection.filter(
          (item) => item.characterId === object.id,
        );
        if (!selected.length) return object;
        const characterKeyframes = { ...object.characterKeyframes };
        selected.forEach(({ property, time }) => {
          characterKeyframes[property] = (
            characterKeyframes[property] ?? []
          ).filter((frame) => Math.abs(frame.time - time) >= 0.0001);
        });
        return selected.some((item) => item.property === "position")
          ? withCharacterPositionKeyframes(
              { ...object, characterKeyframes },
              characterKeyframes.position ?? [],
            )
          : { ...object, characterKeyframes };
      }),
    );
    setDirty(true);
  };

  const changeCameraEasing = (
    cameraId: string,
    property: "position" | "target",
    time: number,
    easing: CameraEasing,
  ) => {
    const object = objects.find(
      (item) => item.id === cameraId && item.type === "camera" && !item.locked,
    );
    if (!object) return;
    const frames = [...(object.cameraKeyframes?.[property] ?? [])].sort(
      (a, b) => a.time - b.time,
    );
    const index = frames.findIndex((frame) => frame.time === time);
    if (index < 0 || index === frames.length - 1) return;
    updateObject(cameraId, {
      ...object,
      cameraKeyframes: {
        ...object.cameraKeyframes,
        [property]: frames.map((frame, frameIndex) =>
          frameIndex === index ? { ...frame, easing } : frame,
        ),
      },
    });
  };

  const changeCharacterEasing = (
    objectId: string,
    property: CharacterProperty,
    time: number,
    easing: CameraEasing,
  ) => {
    const object = objects.find(
      (item) => item.id === objectId && item.type !== "camera" && !item.locked,
    );
    if (!object || (property === "rotation" && object.pathAutoRotate)) return;
    const frames = [...(object.characterKeyframes?.[property] ?? [])].sort(
      (a, b) => a.time - b.time,
    );
    const index = frames.findIndex((frame) => frame.time === time);
    if (index < 0 || index === frames.length - 1) return;
    updateObject(objectId, {
      ...object,
      characterKeyframes: {
        ...object.characterKeyframes,
        [property]: frames.map((frame, frameIndex) =>
          frameIndex === index ? { ...frame, easing } : frame,
        ),
      },
    });
  };

  const changeCameraValue = (
    property: CameraProperty,
    value: StagePoint | number,
  ) => {
    if (!selectedObject || selectedObject.type !== "camera") return;
    const frames = selectedObject.cameraKeyframes?.[property] ?? [];
    const currentFrame = frames.find(
      (frame) => Math.abs(frame.time - keyframeTime) < 0.0001,
    );
    const nextFrames = frames.length
      ? [
          ...frames.filter(
            (frame) => Math.abs(frame.time - keyframeTime) >= 0.0001,
          ),
          { ...currentFrame, time: keyframeTime, value },
        ].sort((a, b) => a.time - b.time)
      : frames;
    updateObject(selectedObject.id, {
      ...selectedObject,
      [property]: value,
      cameraKeyframes: {
        ...selectedObject.cameraKeyframes,
        [property]: nextFrames,
      },
    });
  };

  const transformObject = (id: string, next: StageObject) => {
    const previous = objects.find((object) => object.id === id);
    const transform =
      previous?.type !== "camera" && previous?.pathAutoRotate
        ? { ...next, rotation: previous.rotation }
        : next;
    const frames =
      transform.type === "camera"
        ? (transform.cameraKeyframes?.position ?? [])
        : [];
    const currentFrame = frames.find(
      (frame) => Math.abs(frame.time - keyframeTime) < 0.0001,
    );
    const positionFrames = frames.length
      ? [
          ...frames.filter(
            (frame) => Math.abs(frame.time - keyframeTime) >= 0.0001,
          ),
          { ...currentFrame, time: keyframeTime, value: transform.position },
        ].sort((a, b) => a.time - b.time)
      : frames;
    if (transform.type === "camera") {
      updateObject(id, {
        ...transform,
        cameraKeyframes: {
          ...transform.cameraKeyframes,
          position: positionFrames,
        },
      });
      return;
    }
    {
      const characterKeyframes = { ...transform.characterKeyframes };
      (["position", "rotation", "scale"] as const).forEach((property) => {
        if (
          previous &&
          transform[property].every(
            (value, axis) => value === previous[property][axis],
          )
        )
          return;
        const frames = characterKeyframes[property] ?? [];
        if (!frames.length) return;
        const currentFrame = frames.find(
          (frame) => Math.abs(frame.time - keyframeTime) < 0.0001,
        );
        characterKeyframes[property] = [
          ...frames.filter(
            (frame) => Math.abs(frame.time - keyframeTime) >= 0.0001,
          ),
          { ...currentFrame, time: keyframeTime, value: transform[property] },
        ].sort((a, b) => a.time - b.time);
      });
      const nextObject = { ...transform, characterKeyframes };
      updateObject(
        id,
        characterKeyframes.position?.length
          ? withCharacterPositionKeyframes(
              nextObject,
              characterKeyframes.position,
            )
          : nextObject,
      );
      return;
    }
  };

  const applyPose = async (
    objectId: string,
    preset: Pick<ActionPreset, "name" | "assetId" | "motionUrl">,
  ) => {
    const target = objects.find((object) => object.id === objectId);
    if (!target?.modelUrl || (!preset.assetId && !preset.motionUrl)) {
      setToast("当前角色无法应用该姿势");
      return;
    }
    setToast(`正在应用姿势：${preset.name}`);
    try {
      const rotations = await bakeCharacterPose(
        target.modelUrl,
        preset.motionUrl ?? `/api/motions/${preset.assetId}`,
      );
      setObjects((current) =>
        current.map((object) =>
          object.id === objectId
            ? {
                ...object,
                pose: {
                  name: preset.name,
                  assetId: preset.assetId,
                  motionUrl: preset.motionUrl,
                  rotations,
                },
              }
            : object,
        ),
      );
      setSelectedBone(undefined);
      setPropertyTab("pose");
      setRightPanel(true);
      setDirty(true);
      setToast(`已应用姿势：${preset.name}`);
    } catch {
      setToast("姿势资源加载失败，请重试");
    }
  };

  const selectAction = async (preset: ActionPreset) => {
    const objectId = pathActionOpen ? pathDraft?.objectId : actionObjectId;
    if (!objectId) return;
    if (mode === "static") {
      setActionObjectId(null);
      await applyPose(objectId, preset);
      return;
    }
    const target = objects.find((object) => object.id === objectId);
    const lastActionEnd = Math.max(
      0,
      ...(target?.actions ?? []).map(
        (action) => action.start + action.duration,
      ),
    );
    const start = target?.actions?.length ? lastActionEnd : currentTime;
    const actionId = `${preset.id}-${Date.now()}`;
    const characterPath =
      pathActionOpen && pathDraft
        ? { origin: pathDraft.origin, points: pathDraft.points }
        : null;
    const pathPoints = characterPath
      ? [characterPath.origin, ...characterPath.points]
      : [];
    const positionFrames: CharacterKeyframe[] = pathPoints.map(
      (value, index) => ({
        time:
          Math.round(
            (start +
              (index * preset.duration) / Math.max(1, pathPoints.length - 1)) *
              frameRate,
          ) / frameRate,
        value,
        actionId,
      }),
    );
    const frameTimes = new Set(positionFrames.map((frame) => frame.time));
    setObjects((current) =>
      current.map((object) =>
        object.id === objectId
          ? {
              ...object,
              ...(characterPath
                ? {
                    path: characterPath.points,
                    pathOrigin: characterPath.origin,
                    pathActionId: actionId,
                    characterKeyframes: {
                      ...object.characterKeyframes,
                      position: [
                        ...(object.characterKeyframes?.position ?? []).filter(
                          (frame) => !frameTimes.has(frame.time),
                        ),
                        ...positionFrames,
                      ].sort((a, b) => a.time - b.time),
                    },
                  }
                : {}),
              actions: [
                ...(object.actions ?? []),
                {
                  id: actionId,
                  name: preset.name,
                  kind: preset.kind,
                  start,
                  duration: preset.duration,
                  motionAssetId: preset.assetId,
                  motionUrl: preset.motionUrl,
                },
              ],
            }
          : object,
      ),
    );
    setActionObjectId(null);
    setPathActionOpen(false);
    if (pathActionOpen) setPathDraft(null);
    setTimelineOpen(true);
    setDuration((current) => Math.max(current, start + preset.duration));
    setDirty(true);
    setToast(`已添加动作：${preset.name}`);
  };

  const updatePoseBone = (
    objectId: string,
    boneName: string,
    rotation: StagePoint,
    position?: StagePoint,
  ) => {
    setObjects((current) =>
      current.map((object) =>
        object.id === objectId && object.pose
          ? {
              ...object,
              pose: {
                ...object.pose,
                rotations: { ...object.pose.rotations, [boneName]: rotation },
                ...(position
                  ? {
                      positions: {
                        ...object.pose.positions,
                        [boneName]: position,
                      },
                    }
                  : {}),
              },
            }
          : object,
      ),
    );
    setDirty(true);
  };

  const resizeAction = (
    objectId: string,
    actionId: string,
    nextDuration: number,
  ) => {
    setObjects((current) =>
      current.map((object) => {
        if (object.id !== objectId || !object.actions) return object;
        const actions = [...object.actions].sort((a, b) => a.start - b.start);
        let end = actions[0]?.start ?? 0;
        return {
          ...object,
          actions: actions.map((action, index) => {
            const start = index === 0 ? action.start : end;
            const duration =
              action.id === actionId
                ? Math.max(1 / frameRate, nextDuration)
                : action.duration;
            end = start + duration;
            return { ...action, start, duration };
          }),
        };
      }),
    );
    setDirty(true);
  };

  const changeActionLoop = (objectId: string, actionId: string, loop: boolean) => {
    const object = objects.find((item) => item.id === objectId && !item.locked);
    if (!object?.actions) return;
    updateObject(objectId, {
      ...object,
      actions: object.actions.map((action) => action.id === actionId ? { ...action, loop } : action),
    });
  };

  const deleteAction = (objectId: string, actionId: string) => {
    const object = objects.find((item) => item.id === objectId && !item.locked);
    if (!object?.actions?.some((action) => action.id === actionId)) return;
    const characterKeyframes = { ...object.characterKeyframes };
    (Object.keys(characterKeyframes) as CharacterProperty[]).forEach((property) => {
      characterKeyframes[property] = (characterKeyframes[property] ?? []).filter(
        (frame) => frame.actionId !== actionId,
      );
    });
    updateObject(objectId, {
      ...object,
      actions: object.actions.filter((action) => action.id !== actionId),
      characterKeyframes,
      ...(object.pathActionId === actionId
        ? { path: undefined, pathOrigin: undefined, pathActionId: undefined }
        : {}),
    });
  };

  const save = async () => {
    try {
      await documentState.save("手动保存", true);
      setToast("场景已保存");
    } catch (error) {
      setToast(stageError(error));
    }
  };

  const captureShot = useCallback(async () => {
    try {
      const canvas =
        (!mainCamera &&
          document.querySelector<HTMLCanvasElement>(
            ".stage-preview-canvas canvas",
          )) ||
        document.querySelector<HTMLCanvasElement>(".stage-main-canvas canvas");
      if (!canvas) return;
      let captureCanvas = canvas;
      const frame = document.querySelector<HTMLElement>(
        '[data-testid="camera-viewfinder"]',
      );
      if (mainCamera && frame) {
        const bounds = canvas.getBoundingClientRect();
        const crop = frame.getBoundingClientRect();
        const scaleX = canvas.width / bounds.width;
        const scaleY = canvas.height / bounds.height;
        captureCanvas = document.createElement("canvas");
        captureCanvas.width = Math.max(1, Math.round(crop.width * scaleX));
        captureCanvas.height = Math.max(1, Math.round(crop.height * scaleY));
        const context = captureCanvas.getContext("2d");
        if (!context) throw new Error("无法创建拍摄画布");
        context.drawImage(
          canvas,
          (crop.left - bounds.left) * scaleX,
          (crop.top - bounds.top) * scaleY,
          crop.width * scaleX,
          crop.height * scaleY,
          0,
          0,
          captureCanvas.width,
          captureCanvas.height,
        );
      }
      const shot: Shot = {
        id: `shot-${Date.now()}`,
        name: `镜头 ${captures.length + 1}`,
        cameraId: mainCamera?.id ?? displayedCamera?.id,
        image: await canvasHistoryApi.uploadAsset(
          captureCanvas.toDataURL("image/png"),
        ),
        duration: 5,
      };
      setCaptures((current) => [...current, shot]);
      setDirty(true);
      setToast("已添加到镜头素材");
    } catch (error) {
      setToast(stageError(error));
    }
  }, [captures.length, displayedCamera?.id, mainCamera?.id, setCaptures, setDirty]);

  const addObject = (
    type: StageObject["type"],
    name?: string,
    groundPosition?: [number, number, number],
    asset?: StageAsset,
  ) => {
    const count = objects.filter((object) => object.type === type).length + 1;
    const object: StageObject = {
      id: `${type}-${Date.now()}`,
      type,
      name:
        name ??
        (type === "camera"
          ? `机位 ${count}`
          : type === "character"
            ? `角色 ${count}`
            : `物体 ${count}`),
      position: groundPosition
        ? [
            groundPosition[0],
            type === "camera"
              ? Math.max(1.6, groundPosition[1])
              : groundPosition[1],
            groundPosition[2],
          ]
        : [
            type === "camera" ? 0 : (count - 1) * 1.5,
            type === "camera" ? 1.6 : 0,
            type === "camera" ? 4 : 0,
          ],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      locked: false,
      ...(asset
        ? {
            modelUrl: asset.url,
            modelFormat: asset.format === "image" ? undefined : asset.format,
          }
        : type === "character"
          ? {
              modelUrl: getCharacterModelUrl(name),
              modelFormat: "fbx" as const,
            }
          : {}),
    };
    setObjects((current) => [...current, object]);
    setSelectedId(object.id);
    if (type === "character") setHideEmpty(false);
    setDirty(true);
  };

  const addCamera = (name: string, view: DirectorView) => {
    const object: StageObject = {
      id: `camera-${crypto.randomUUID()}`,
      type: "camera",
      name,
      ...view,
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      locked: false,
    };
    setObjects((current) => [...current, object]);
    setSelectedId(object.id);
    setActiveCameraId(object.id);
    setPreviewOpen(true);
    setCameraShot(null);
    setPendingAsset(null);
    setDirty(true);
  };

  const beginAddAsset = (type: StageObject["type"], name: string) => {
    setPathDraft(null);
    setCameraPresetDraft(null);
    setCameraShot(null);
    setPendingAsset(null);
    if (type !== "camera") {
      setPendingAsset({ type, name });
    } else if (name === "机位" || name === "当前视角") {
      addCamera(
        `机位 ${objects.filter((object) => object.type === "camera").length + 1}`,
        directorView.current,
      );
    } else {
      setCameraShot(name);
      setSelectedId("");
      setToast("请选择要拍摄的角色或物体，再确认添加机位");
    }
  };

  const selectObject = (id: string) => {
    const object = objects.find((item) => item.id === id);
    if (cameraShot && object?.type === "camera") return;
    setSelectedId(id);
    if (object?.type === "camera") {
      setActiveCameraId(id);
      setStoryboardPreview(false);
    }
  };

  const confirmCameraShot = () => {
    if (!cameraShot || !selectedObject || selectedObject.type === "camera")
      return;
    const subject = {
      ...selectedObject,
      position:
        selectedObject.type === "character"
          ? getCharacterPosition(selectedObject, currentTime)
          : selectedObject.position,
    };
    addCamera(cameraShot, getSubjectCameraView(subject, cameraShot));
  };

  const importModel = async (file: File, type: "character" | "prop") => {
    setToast("正在保存模型资产…");
    try {
      const asset = await stageApi.uploadAsset(file, type);
      setPendingAsset({ type, name: asset.name, asset });
      setAssetsOpen(false);
      setToast("模型已保存到我的资产，请点击场景放置");
    } catch (error) {
      setToast(stageError(error));
    }
  };

  const useSavedAsset = (asset: StageAsset) => {
    if (asset.type === "background") {
      updateSettings({
        background: {
          kind: asset.kind ?? "plane",
          url: asset.url,
          name: asset.name,
        },
      });
      setAssetsOpen(false);
    } else if (asset.type === "character" || asset.type === "prop") {
      setPendingAsset({ type: asset.type, name: asset.name, asset });
      setAssetsOpen(false);
    }
  };

  const importBackground = async (file: File, kind: "panorama" | "plane") => {
    setToast("正在保存背景…");
    try {
      useSavedAsset(await stageApi.uploadAsset(file, "background", kind));
      setToast("背景已保存到我的资产");
    } catch (error) {
      setToast(stageError(error));
    }
  };

  const downloadAsset = async (url: string, name: string) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error("下载失败，请重试");
    const objectUrl = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  };

  const addMediaToCanvas = async (
    url: string,
    title: string,
    type: NodeType.ImageNode | NodeType.VideoNode,
  ) => {
    try {
      await documentState.save("使用素材前保存");
      const stored = await canvasHistoryApi.load(canvasId);
      if (!stored) throw new Error("画布不存在");
      const source = stored.nodes.find((node) => node.id === nodeId);
      const node = {
        id: crypto.randomUUID(),
        type,
        position: {
          x: (source?.position.x ?? 0) + 380,
          y:
            (source?.position.y ?? 0) +
            stored.nodes.filter((item) => item.type === type).length * 40,
        },
        data: { ...NODE_DEFAULT_DATA[type], title, url },
        style: { width: 320 },
      };
      await canvasHistoryApi.save(canvasId, {
        ...stored,
        past: [
          ...stored.past,
          { nodes: stored.nodes, edges: stored.edges },
        ].slice(-50),
        future: [],
        nodes: [...stored.nodes, node],
      });
      setToast("已添加到画布");
    } catch (error) {
      setToast(stageError(error));
    }
  };

  const duplicateObject = () => {
    if (!selectedObject) return;
    const copy = {
      ...selectedObject,
      id: `${selectedObject.type}-${Date.now()}`,
      name: `${selectedObject.name} 副本`,
      locked: false,
    };
    setObjects((current) => [...current, copy]);
    setSelectedId(copy.id);
    if (copy.type === "camera") setActiveCameraId(copy.id);
    setDirty(true);
  };

  const deleteObject = () => {
    if (!selectedObject || objects.length === 1) return;
    const remaining = objects.filter(
      (object) => object.id !== selectedObject.id,
    );
    setObjects(remaining);
    if (selectedObject.type === "camera") {
      if (mode === "dynamic")
        setShots((current) =>
          current.filter((shot) => shot.cameraId !== selectedObject.id),
        );
      if (activeCameraId === selectedObject.id)
        setActiveCameraId(
          remaining.find((object) => object.type === "camera")?.id ?? "",
        );
    }
    if (pathDraft?.objectId === selectedObject.id) setPathDraft(null);
    if (actionObjectId === selectedObject.id) setActionObjectId(null);
    setSelectedId(remaining[0].id);
    setDirty(true);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        historyOpen ||
        agentBusy ||
        exporting ||
        !documentState.loaded ||
        document.querySelector('[aria-modal="true"]') ||
        target.closest("[role=dialog]")
      )
        return;
      if (
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) ||
        target.isContentEditable
      )
        return;
      if (
        mainCamera ||
        !["Delete", "Backspace"].includes(event.key) ||
        timelineSelectionActive ||
        !selectedObject ||
        objects.length === 1
      )
        return;
      event.preventDefault();
      deleteObject();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    objects.length,
    mainCamera,
    selectedObject,
    timelineSelectionActive,
    historyOpen,
    agentBusy,
    exporting,
    documentState.loaded,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        historyOpen ||
        agentBusy ||
        exporting ||
        !documentState.loaded ||
        document.querySelector('[aria-modal="true"]') ||
        target.closest("[role=dialog]") ||
        target.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
      )
        return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void save();
        return;
      }
      if (
        mainCamera ||
        !selectedObject ||
        selectedObject.locked ||
        !event.key.startsWith("Arrow")
      )
        return;
      event.preventDefault();
      const delta = event.shiftKey ? 0.5 : 0.1;
      const position = [
        ...(selectedObject.type === "camera"
          ? (getCameraValue(
              selectedObject,
              "position",
              currentTime,
            ) as StagePoint)
          : getCharacterValue(selectedObject, "position", currentTime)),
      ] as StagePoint;
      if (event.key === "ArrowLeft") position[0] -= delta;
      if (event.key === "ArrowRight") position[0] += delta;
      if (event.key === "ArrowUp") position[2] -= delta;
      if (event.key === "ArrowDown") position[2] += delta;
      transformObject(selectedObject.id, { ...selectedObject, position });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectedObject,
    mainCamera,
    currentTime,
    historyOpen,
    agentBusy,
    exporting,
    documentState.loaded,
  ]);

  const exportVideo = async () => {
    if (exporting) return;
    const source =
      exportSource === "current"
        ? (mainCamera?.id ?? previewCamera?.id ?? "")
        : exportSource;
    const sourceCamera =
      source === "storyboard"
        ? objects.find((object) => object.id === shots[0]?.cameraId)
        : objects.find((object) => object.id === source);
    const recordingDuration =
      source === "storyboard" ? storyboardDuration(shots) : duration;
    if (!sourceCamera || recordingDuration <= 0) {
      setToast("请先选择有效机位或添加分镜");
      return;
    }
    if (
      source === "storyboard" &&
      shots.some(
        (shot) =>
          !objects.some(
            (object) => object.type === "camera" && object.id === shot.cameraId,
          ),
      )
    ) {
      setToast("分镜中存在已删除的机位，请重新选择");
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setToast("当前浏览器不支持视频导出");
      return;
    }
    const config = {
      source,
      ratio: sourceCamera.aspectRatio ?? ("16:9" as AspectRatio),
      resolution: exportResolution,
      frameRate: exportFrameRate,
      simplify: simplifyCharacters,
      duration: recordingDuration,
    };
    const previousLoop = loop;
    let stream: MediaStream | undefined;
    let recorder: MediaRecorder | undefined;
    try {
      const ready = new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          exportReady.current = null;
          reject(new Error("导出资源未能加载，请检查模型或背景后重试"));
        }, 30000);
        exportReady.current = (error) => {
          clearTimeout(timer);
          exportReady.current = null;
          if (error) reject(error);
          else resolve();
        };
      });
      setPlaying(false);
      setLoop(false);
      setCurrentTime(0);
      setExportConfig(config);
      setExporting(true);
      setExportOpen(false);
      await ready;
      const canvas = document.querySelector<HTMLCanvasElement>(
        ".stage-export-canvas canvas",
      );
      if (!canvas?.captureStream) throw new Error("无法创建预演录制画布");
      const mimeType = [
        "video/webm;codecs=vp9",
        "video/webm;codecs=vp8",
        "video/webm",
      ].find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error("当前浏览器不支持 WebM 录制");
      stream = canvas.captureStream(config.frameRate);
      recorder = new MediaRecorder(stream, { mimeType });
      const chunks: Blob[] = [];
      const stopped = new Promise<Blob>((resolve, reject) => {
        recorder!.ondataavailable = (event) => {
          if (event.data.size) chunks.push(event.data);
        };
        recorder!.onstop = () =>
          resolve(new Blob(chunks, { type: "video/webm" }));
        recorder!.onerror = () => reject(new Error("预演录制失败"));
      });
      recorder.start(250);
      setPlaying(true);
      await new Promise((resolve) =>
        window.setTimeout(resolve, recordingDuration * 1000 + 100),
      );
      setPlaying(false);
      recorder.stop();
      const blob = await stopped;
      if (!blob.size) throw new Error("录制的预演视频为空");
      stream.getTracks().forEach((track) => track.stop());
      const previewVideo = await canvasHistoryApi.uploadAsset(
        await blobToDataUrl(blob),
        config.frameRate,
      );
      await documentState.persistExport({
        previewVideo,
        previewDuration: recordingDuration,
        previewRatio: config.ratio,
        previewExportedAt: new Date().toISOString(),
      });
      setLastExportUrl(previewVideo);
      setToast("预演视频已保存，可下载或返回画布使用");
    } catch (error) {
      setToast(stageError(error));
    } finally {
      if (recorder?.state === "recording") recorder.stop();
      stream?.getTracks().forEach((track) => track.stop());
      setPlaying(false);
      setLoop(previousLoop);
      setExporting(false);
      setExportConfig(null);
    }
  };

  const switchMode = async (overwriteScene: boolean) => {
    try {
      const poses: Record<string, StageObject["pose"]> = {};
      if (overwriteScene && nextMode === "static") {
        await Promise.all(
          objects
            .filter((object) => object.type === "character")
            .map(async (object) => {
              const action = object.actions?.find(
                (item) =>
                  currentTime >= item.start &&
                  currentTime <= item.start + item.duration,
              );
              const motionUrl =
                action?.motionUrl ??
                (action?.motionAssetId
                  ? `/api/motions/${action.motionAssetId}`
                  : undefined);
              if (motionUrl && object.modelUrl)
                poses[object.id] = {
                  name: "动态帧姿势",
                  motionUrl,
                  rotations: await bakeCharacterPose(
                    object.modelUrl,
                    motionUrl,
                    currentTime - action!.start,
                  ),
                };
            }),
        );
      }
      documentState.switchScene(nextMode, overwriteScene, currentTime);
      if (Object.keys(poses).length)
        setObjects((current) =>
          current.map((object) =>
            poses[object.id] ? { ...object, pose: poses[object.id] } : object,
          ),
        );
      setSelectedId("");
      setActiveCameraId("");
      setPlaying(false);
      setCurrentTime(0);
      setSwitchOpen(false);
      setOverwrite(false);
    } catch (error) {
      setToast(stageError(error));
    }
  };

  const changeMode = (next: StageMode) => {
    if (next === mode || agentBusy || historyOpen) return;
    setPlaying(false);
    setNextMode(next);
    setOverwrite(false);
    setSwitchOpen(true);
  };

  const openHistory = async () => {
    try {
      documentState.suspendDraft(true);
      historyDraft.current = structuredClone(documentState.current.current);
      await documentState.loadRevisions();
      setHistoryPreview(null);
      setHistoryOpen(true);
    } catch (error) {
      documentState.suspendDraft(false);
      setToast(stageError(error));
    }
  };
  const closeHistory = () => {
    if (historyDraft.current) documentState.apply(historyDraft.current);
    documentState.suspendDraft(false);
    historyDraft.current = null;
    setHistoryOpen(false);
    setHistoryPreview(null);
  };

  const scene = (
    <StageScene
      settings={settings}
      objects={sceneObjects}
      selectedId={
        mainCamera?.id ??
        (cameraPresetDraft && cameraPresetDraft.step !== 3 ? "" : selectedId)
      }
      preview={Boolean(mainCamera)}
      viewfinder={mainCamera ? viewfinderSize : undefined}
      directorView={directorView.current}
      canvasClassName="stage-main-canvas [&_canvas]:size-full!"
      tool={cameraShot ? "select" : tool}
      onViewChange={
        mainCamera
          ? undefined
          : (view) => {
              directorView.current = view;
            }
      }
      onModelDimensions={(id, dimensions) =>
        setModelDimensions((current) =>
          current[id]?.every((value, axis) => value === dimensions[axis])
            ? current
            : { ...current, [id]: dimensions },
        )
      }
      playing={playing}
      currentTime={sceneTime}
      resetKey={resetKey}
      focusKey={focusKey}
      placing={Boolean(pendingAsset)}
      pathDraft={pathDraft}
      cameraPreset={
        cameraPresetDraft && cameraPresetResult
          ? {
              step: cameraPresetDraft.step,
              target: cameraPresetDraft.target,
              cameraPath: cameraPresetResult.cameraPath
                ? [
                    cameraPresetResult.cameraPathOrigin!,
                    ...cameraPresetResult.cameraPath,
                  ]
                : [],
              targetPath: cameraPresetResult.targetPath
                ? [
                    cameraPresetResult.targetPathOrigin!,
                    ...cameraPresetResult.targetPath,
                  ]
                : [],
              placingTarget: cameraPresetDraft.placingTarget,
              onTargetChange: (target) => updateCameraPreset({ target }),
              onTargetPlace: (target) =>
                updateCameraPreset({ target, placingTarget: false }),
              onAngleChange: (angle) => updateCameraPreset({ angle }),
            }
          : null
      }
      showPath={showPath}
      onSelect={mainCamera || cameraPresetDraft ? undefined : selectObject}
      onTransform={mainCamera ? undefined : transformObject}
      onAddAction={setActionObjectId}
      onStartPath={startPath}
      poseMode={!mainCamera && mode === "static"}
      selectedBone={selectedBone}
      onSelectBone={(_objectId, boneName) => {
        setSelectedBone(boneName);
        setPropertyTab("pose");
        setRightPanel(true);
      }}
      onPoseChange={updatePoseBone}
      onPathPoint={(point) =>
        setPathDraft((current) => {
          if (!current) return current;
          return { ...current, points: [...current.points, point], redo: [] };
        })
      }
      onPlace={(position) => {
        if (!pendingAsset) return;
        addObject(
          pendingAsset.type,
          pendingAsset.name,
          position,
          pendingAsset.asset,
        );
        setPendingAsset(null);
      }}
    />
  );

  const renderObjectGroup = (
    type: StageObject["type"],
    label: string,
    items: StageObject[],
  ) => {
    if (!items.length) return null;
    return (
      <div className="px-2">
        <button
          type="button"
          className="flex h-8 w-full items-center gap-2 px-1 text-xs text-white/75"
          onClick={() =>
            setExpanded((current) => ({ ...current, [type]: !current[type] }))
          }
        >
          {expanded[type] ? (
            <ChevronDown size={13} />
          ) : (
            <ChevronRight size={13} />
          )}
          {type === "camera" ? <Camera size={14} /> : <Box size={14} />}
          <span>{label}</span>
          <span className="ml-auto text-white/35">{items.length}</span>
        </button>
        {expanded[type] &&
          items.map((object) => (
            <div
              key={object.id}
              role="button"
              tabIndex={0}
              aria-label={`选择对象 ${object.name}`}
              aria-pressed={selectedId === object.id}
              onClick={() => selectObject(object.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  selectObject(object.id);
                }
              }}
              className={`group flex h-9 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-xs ${selectedId === object.id ? "bg-white/8 text-white" : "text-white/50 hover:bg-white/5"}`}
            >
              <ChevronRight size={11} className="text-white/25" />
              {type === "camera" ? <Camera size={13} /> : <Box size={13} />}
              <span
                className={`truncate ${object.visible === false ? "opacity-30" : ""}`}
              >
                {object.name}
              </span>
              <div className="ml-auto flex items-center">
                {object.type !== "camera" && (
                  <IconButton
                    label={object.visible === false ? "显示对象" : "隐藏对象"}
                    className="size-6 opacity-0 group-hover:opacity-100"
                    onClick={() =>
                      updateObject(object.id, {
                        ...object,
                        visible: object.visible === false,
                      })
                    }
                  >
                    {object.visible === false ? (
                      <EyeOff size={12} />
                    ) : (
                      <Eye size={12} />
                    )}
                  </IconButton>
                )}
                <IconButton
                  label={object.locked ? "解锁对象" : "锁定对象"}
                  className="size-6 opacity-0 group-hover:opacity-100"
                  onClick={() =>
                    updateObject(object.id, {
                      ...object,
                      locked: !object.locked,
                    })
                  }
                >
                  {object.locked ? (
                    <Lock size={12} className="opacity-100" />
                  ) : (
                    <Unlock size={12} />
                  )}
                </IconButton>
                <IconButton
                  label={`聚焦选中对象 ${object.name}`}
                  className="size-6 opacity-0 group-hover:opacity-100"
                  onClick={() => {
                    setMainCameraId(null);
                    selectObject(object.id);
                    setFocusKey((key) => key + 1);
                  }}
                >
                  <Focus size={12} />
                </IconButton>
              </div>
            </div>
          ))}
      </div>
    );
  };

  const resizeObjectPanel = (separator: HTMLDivElement, height: number) => {
    const availableHeight =
      (separator.parentElement?.clientHeight ?? 0) - separator.offsetHeight;
    if (availableHeight <= 0) return;
    const minHeight = Math.min(205, availableHeight / 2);
    setObjectPanelRatio(
      Math.min(availableHeight - minHeight, Math.max(minHeight, height)) /
        availableHeight,
    );
  };

  const startObjectPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    objectPanelResize.current = {
      startY: event.clientY,
      startHeight:
        event.currentTarget.previousElementSibling?.getBoundingClientRect()
          .height ?? 0,
    };
  };

  const updateObjectPanelResize = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!objectPanelResize.current) return;
    resizeObjectPanel(
      event.currentTarget,
      objectPanelResize.current.startHeight +
        event.clientY -
        objectPanelResize.current.startY,
    );
  };

  const stopObjectPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    objectPanelResize.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const startTimelineResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    timelineResize.current = {
      startY: event.clientY,
      startHeight: timelineHeight,
    };
  };

  const updateTimelineResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!timelineResize.current) return;
    const workspaceHeight =
      event.currentTarget.parentElement?.clientHeight ?? 560;
    const nextHeight =
      timelineResize.current.startHeight +
      timelineResize.current.startY -
      event.clientY;
    setTimelineHeight(
      Math.min(Math.max(160, workspaceHeight - 180), Math.max(160, nextHeight)),
    );
  };

  const stopTimelineResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    timelineResize.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const closePreview = () => {
    setPreviewOpen(false);
    setSplitPreview(false);
    setCameraMenuOpen(false);
  };
  const toggleSplitPreview = () => {
    setSplitPreview((split) => !split);
    setCameraMenuOpen(false);
  };
  const startPreviewDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    kind: "move" | "resize",
  ) => {
    if (splitPreview || !previewRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const preview = previewRef.current;
    previewDrag.current = {
      kind,
      x: event.clientX,
      y: event.clientY,
      left: preview.offsetLeft,
      top: preview.offsetTop,
      width: previewSize,
    };
  };
  const updatePreviewDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = previewDrag.current;
    const viewport = previewRef.current?.parentElement;
    if (!drag || !viewport) return;
    if (drag.kind === "resize") {
      const maxWidth = Math.min(
        640,
        drag.left + drag.width - 12,
        (viewport.clientHeight - drag.top - 12) / previewHeightRatio,
      );
      const width = Math.max(
        Math.min(240, maxWidth),
        Math.min(drag.width + drag.x - event.clientX, maxWidth),
      );
      setPreviewSize(width);
      setPreviewPosition({
        right: viewport.clientWidth - drag.left - drag.width,
        top: drag.top,
      });
    } else {
      const left = Math.max(
        12,
        Math.min(
          viewport.clientWidth - drag.width - 12,
          drag.left + event.clientX - drag.x,
        ),
      );
      setPreviewPosition({
        right: viewport.clientWidth - left - drag.width,
        top: Math.max(
          12,
          Math.min(
            viewport.clientHeight - drag.width * previewHeightRatio - 12,
            drag.top + event.clientY - drag.y,
          ),
        ),
      });
    }
  };
  const stopPreviewDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    previewDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <main className="relative flex h-full min-h-[560px] w-full overflow-hidden bg-[#111] text-white select-none" data-stage-workspace>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-stage-editor>
      <header
        inert={historyOpen || agentBusy || !documentState.loaded || exporting}
        className="relative z-30 flex h-13 shrink-0 items-center border-b border-white/5 bg-[#1b1b1b] px-3"
      >
        <div className="flex items-center gap-2 text-xs font-medium">
          <span>3D导演台</span>
          <IconButton label="快捷键" onClick={() => setShortcutsOpen(true)}>
            <HelpCircle size={15} />
          </IconButton>
          <IconButton
            label="修订记录"
            active={historyOpen}
            onClick={() => void openHistory()}
          >
            <History size={15} />
          </IconButton>
          <IconButton
            label="保存"
            disabled={documentState.saving}
            onClick={() => void save()}
          >
            <Save size={15} />
          </IconButton>
          <span role="status" className="text-[10px] text-white/30">
            {documentState.saving ? "保存中…" : dirty ? "未保存" : "已保存"}
          </span>
        </div>
        <div
          role="tablist"
          aria-label="3D导演台"
          className="absolute left-1/2 flex -translate-x-1/2 rounded-lg bg-black/25 p-1"
        >
          {(["static", "dynamic"] as const).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={mode === item}
              onClick={() => changeMode(item)}
              className={`rounded-md px-4 py-1.5 text-xs ${mode === item ? "bg-white/10 text-white" : "text-white/35 hover:text-white/70"}`}
            >
              {item === "static" ? "静态预演" : "动态预演"}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1">
          {mode === "dynamic" && (
            <button
              type="button"
              disabled={exporting}
              onClick={() => {
                setExportSource(mainCamera?.id ?? previewCamera?.id ?? "current");
                setExportFrameRate(frameRate);
                setExportOpen(true);
              }}
              className="mr-1 flex h-8 items-center gap-1.5 rounded-md px-3 text-xs text-white/60 hover:bg-white/8 hover:text-white disabled:opacity-40"
            >
              <Download size={14} />
              {exporting ? "导出中" : "导出预演"}
            </button>
          )}
          <IconButton label="拍摄" onClick={() => void captureShot()}>
            <Camera size={16} />
          </IconButton>
          <IconButton
            label="镜头素材"
            active={shotsOpen}
            onClick={() => {
              setShotsOpen((open) => !open);
              setAssetsOpen(false);
            }}
          >
            <Film size={16} />
          </IconButton>
          <IconButton
            label="返回画布"
            onClick={() => {
              void (async () => {
                try {
                  if (dirty) await documentState.save("离开前保存", true);
                  router.push(`/pipeline/${canvasId}`);
                } catch (error) {
                  setToast(stageError(error));
                }
              })();
            }}
          >
            <X size={17} />
          </IconButton>
        </div>
      </header>

      <div
        inert={historyOpen || agentBusy || !documentState.loaded || exporting}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <div className="flex min-h-0 flex-1">
          {assetsOpen && (
            <AssetPanel
              canvasId={canvasId}
              onUseAsset={useSavedAsset}
              onImportBackground={importBackground}
              onCanvasBackground={(url, name, kind) => {
                void (async () => {
                  try {
                    const stableUrl = url.startsWith("data:")
                      ? await canvasHistoryApi.uploadAsset(url)
                      : url;
                    updateSettings({
                      background: { kind, url: stableUrl, name },
                    });
                    setAssetsOpen(false);
                  } catch (error) {
                    setToast(stageError(error));
                  }
                })();
              }}
              onClose={() => {
                setAssetsOpen(false);
                setPendingAsset(null);
              }}
              onAdd={beginAddAsset}
              onImport={importModel}
            />
          )}
          <section
            key="stage-viewport"
            ref={viewportRef}
            data-stage-agent-anchor
            aria-label="3D viewport"
            className="relative min-w-0 flex-1 overflow-hidden"
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes(STAGE_ASSET_MIME)) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }
            }}
            onDrop={(event) => {
              const asset = readDraggedAsset(
                event.dataTransfer.getData(STAGE_ASSET_MIME),
              );
              if (!asset) return;
              event.preventDefault();
              if (mainCamera) {
                setMainCameraId(null);
                beginAddAsset(asset.type, asset.name);
                return;
              }
              if (asset.type === "camera") {
                beginAddAsset(asset.type, asset.name);
                return;
              }
              const rect = event.currentTarget.getBoundingClientRect();
              const point = getAssetDropPosition(
                directorView.current,
                rect.width,
                rect.height,
                event.clientX - rect.left,
                event.clientY - rect.top,
              );
              if (!point) {
                setToast("请将素材拖到画布地面上");
                return;
              }
              setPendingAsset(null);
              setCameraShot(null);
              setPathDraft(null);
              setCameraPresetDraft(null);
              addObject(asset.type, asset.name, point);
            }}
          >
            <div className="absolute inset-0">{scene}</div>
            {mainCamera && (
              <div
                data-testid="camera-viewfinder"
                className="pointer-events-none absolute left-1/2 top-1/2 z-[15] -translate-x-1/2 -translate-y-1/2 outline-1 outline-white/40"
                style={{
                  ...viewfinderSize,
                  boxShadow: "0 0 0 100vmax rgba(0, 0, 0, 0.55)",
                }}
              >
                <div
                  className="pointer-events-auto absolute bottom-full left-1/2 mb-2 flex h-6 w-full -translate-x-1/2 items-center justify-between gap-3 text-xs text-white/60"
                  style={{ minWidth: Math.min(360, Math.max(1, viewportSize.width - 32)) }}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="max-w-32 truncate">{mainCamera.name}</span>
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger
                        aria-label="机位预览画幅比例"
                        disabled={mainCamera.locked}
                        className="flex items-center gap-1 disabled:opacity-40"
                      >
                        {mainCamera.aspectRatio ?? "16:9"}
                        <ChevronDown size={12} />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent className="min-w-28 border border-white/10 bg-[#252525] text-white">
                        <DropdownMenuRadioGroup
                          value={mainCamera.aspectRatio ?? "16:9"}
                          onValueChange={(aspectRatio) =>
                            updateObject(mainCamera.id, {
                              ...mainCamera,
                              aspectRatio,
                            })
                          }
                        >
                          {ASPECT_RATIOS.map((ratio) => (
                            <DropdownMenuRadioItem
                              key={ratio}
                              value={ratio}
                              closeOnClick
                              className="py-2 text-xs focus:bg-white/10 focus:text-white"
                            >
                              {ratio}
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuRadioGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    <span data-testid="camera-view-fov" className="whitespace-nowrap">
                      FOV {Math.round((animatedMainCamera?.fov ?? 50) * 10) / 10}°
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMainCameraId(null)}
                    className="flex shrink-0 items-center gap-1 rounded px-1 py-1 hover:bg-white/10 hover:text-white"
                  >
                    <X size={13} />
                    退出预览
                  </button>
                </div>
                <span className="absolute left-0 top-0 size-5 border-l-2 border-t-2 border-white/70" />
                <span className="absolute right-0 top-0 size-5 border-r-2 border-t-2 border-white/70" />
                <span className="absolute bottom-0 left-0 size-5 border-b-2 border-l-2 border-white/70" />
                <span className="absolute bottom-0 right-0 size-5 border-b-2 border-r-2 border-white/70" />
              </div>
            )}
            {cameraPresetDraft && (
              <CameraPresetWizard
                draft={cameraPresetDraft}
                onChange={updateCameraPreset}
                onClose={() => setCameraPresetDraft(null)}
                onApply={applyCameraPreset}
              />
            )}

            <nav
              aria-label="对象"
              className="absolute left-3 top-3 z-20 flex flex-col items-center gap-2"
            >
              <div className="flex w-11 flex-col items-center gap-2 rounded-lg border border-white/10 bg-[#202020]/95 p-1 shadow-lg">
                <IconButton
                  label="资产"
                  tooltipPosition="right"
                  active={assetsOpen}
                  onClick={() => {
                    setAssetsOpen((open) => !open);
                    setPendingAsset(null);
                    setShotsOpen(false);
                  }}
                >
                  <Cuboid size={17} />
                </IconButton>
                <div className="h-px w-1/2 bg-white/8" />
                {TOOL_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <IconButton
                      key={item.id}
                      label={`${item.label} · ${item.key}`}
                      tooltipPosition="right"
                      disabled={Boolean(mainCamera) || (item.id === "rotate" && rotationLocked)}
                      active={tool === item.id}
                      onClick={() => setTool(item.id)}
                    >
                      <Icon size={17} />
                    </IconButton>
                  );
                })}
                <IconButton
                  label="落到地面 · G"
                  tooltipPosition="right"
                  disabled={Boolean(mainCamera) || !selectedObject || selectedObject.locked}
                  onClick={dropToGround}
                >
                  <ArrowDownToLine size={17} />
                </IconButton>
                <div className="h-px w-1/2 bg-white/8" />
                <IconButton
                  label="视图设置"
                  data-view-menu-trigger
                  tooltipPosition="right"
                  active={viewMenuOpen}
                  onClick={() => setViewMenuOpen((open) => !open)}
                >
                  <Eye size={17} />
                </IconButton>
              </div>
            </nav>

            {pendingAsset && (
              <div className="absolute left-1/2 top-4 z-40 flex min-w-[320px] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/10 bg-[#202020]/95 px-4 py-3 shadow-2xl">
                <Focus size={22} className="text-white/75" />
                <div>
                  <div className="text-xs font-medium">
                    放置 {pendingAsset.name}
                  </div>
                  <div className="mt-1 text-[10px] text-white/40">
                    点击地面放置对象
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="取消放置"
                  onClick={() => setPendingAsset(null)}
                  className="ml-auto flex items-center gap-1 rounded-md border border-white/10 px-3 py-2 text-xs text-white/65 hover:bg-white/8"
                >
                  <X size={13} />
                  取消
                </button>
              </div>
            )}

            {cameraShot && (
              <div className="absolute left-1/2 top-4 z-40 flex w-[min(680px,calc(100%-140px))] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/10 bg-[#202020]/95 px-4 py-3 shadow-2xl">
                <Focus size={20} />
                <span className="min-w-0 flex-1 text-xs">
                  {selectedObject && selectedObject.type !== "camera"
                    ? `${cameraShot} · ${selectedObject.name}`
                    : "点击要拍摄的角色或物体"}
                </span>
                <button
                  type="button"
                  aria-label="取消添加机位"
                  onClick={() => setCameraShot(null)}
                  className="rounded-md border border-white/10 px-3 py-2 text-xs text-white/65"
                >
                  取消
                </button>
                <button
                  type="button"
                  aria-label="确认添加机位"
                  disabled={!selectedObject || selectedObject.type === "camera"}
                  onClick={confirmCameraShot}
                  className="rounded-md bg-white px-3 py-2 text-xs text-black disabled:opacity-25"
                >
                  确认
                </button>
              </div>
            )}

            {pathDraft && (
              <div className="absolute left-1/2 top-4 z-40 flex w-[min(760px,calc(100%-180px))] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/10 bg-[#202020]/95 px-4 py-3 shadow-2xl">
                <Route size={20} className="shrink-0 text-white/70" />
                <span className="min-w-0 flex-1 truncate text-xs text-white/65">
                  已添加 {pathDraft.points.length} 个点 ·
                  按住地面定点，向上拖动设置高度
                </span>
                {pathDraft.kind === "character" && (
                  <label className="flex items-center gap-1 text-xs text-white/50">
                    <NumericInput
                      label="路径时长"
                      value={pathDuration}
                      min={0.1}
                      max={600}
                      step={0.1}
                      onChange={setPathDuration}
                      className="w-12 rounded bg-black/30 px-1 py-2"
                    />
                    秒
                  </label>
                )}
                <IconButton
                  label="显示或隐藏路径"
                  active={showPath}
                  onClick={() => setShowPath((visible) => !visible)}
                >
                  <Eye size={15} />
                </IconButton>
                <IconButton
                  label="撤销路径点"
                  disabled={!pathDraft.points.length}
                  onClick={() =>
                    setPathDraft((current) => {
                      if (!current?.points.length) return current;
                      const point = current.points[current.points.length - 1];
                      return {
                        ...current,
                        points: current.points.slice(0, -1),
                        redo: [...current.redo, point],
                      };
                    })
                  }
                >
                  <Undo2 size={15} />
                </IconButton>
                <IconButton
                  label="重做路径点"
                  disabled={!pathDraft.redo.length}
                  onClick={() =>
                    setPathDraft((current) => {
                      if (!current?.redo.length) return current;
                      const point = current.redo[current.redo.length - 1];
                      return {
                        ...current,
                        points: [...current.points, point],
                        redo: current.redo.slice(0, -1),
                      };
                    })
                  }
                >
                  <Redo2 size={15} />
                </IconButton>
                <button
                  type="button"
                  className="flex items-center gap-1 rounded-md border border-white/10 px-3 py-2 text-xs text-white/60 hover:bg-white/8"
                  onClick={() => {
                    setPathDraft(null);
                    setPathActionOpen(false);
                    setFreeCameraMovement(false);
                  }}
                >
                  <X size={13} />
                  取消
                </button>
                <button
                  type="button"
                  disabled={pathDraft.points.length < 1}
                  className="flex items-center gap-1 rounded-md bg-white px-3 py-2 text-xs text-black disabled:opacity-25"
                  onClick={() =>
                    pathDraft.kind === "character"
                      ? objects.find(
                          (object) => object.id === pathDraft.objectId,
                        )?.type === "prop" || pathMovement === "move"
                        ? finishObjectPath()
                        : setPathActionOpen(true)
                      : finishCameraPath()
                  }
                >
                  <Check size={13} />
                  完成
                </button>
              </div>
            )}

            {viewMenuOpen && (
              <div
                ref={viewMenuRef}
                role="region"
                aria-label="视图设置"
                className="absolute left-16 top-[290px] z-30 w-40 rounded-lg border border-white/10 bg-[#252525] p-2 shadow-xl"
              >
                <Toggle
                  label="显示网格"
                  checked={settings.showGrid}
                  onChange={(showGrid) => updateSettings({ showGrid })}
                />
                <Toggle
                  label="显示地面"
                  checked={settings.showGround}
                  onChange={(showGround) => updateSettings({ showGround })}
                />
              </div>
            )}

            {!mainCamera && (previewOpen ? (
              <div
                ref={previewRef}
                data-testid="camera-preview"
                className={`absolute z-[35] overflow-hidden rounded-xl border border-white/20 bg-black shadow-xl ${splitPreview ? "bottom-4 right-4 top-4" : ""}`}
                style={
                  splitPreview
                    ? { width: "42%" }
                    : {
                        ...(previewPosition ?? { right: 16, top: 16 }),
                        width: previewSize,
                        height: previewSize * previewHeightRatio,
                      }
                }
              >
                <div className="absolute inset-0">
                  <StageScene
                    settings={settings}
                    objects={cameraPresetDraft ? cameraPresetObjects : objects}
                    selectedId={
                      cameraPresetDraft?.cameraId ?? displayedCamera?.id ?? ""
                    }
                    tool={tool}
                    preview
                    playing={playing}
                    currentTime={
                      cameraPresetDraft?.step === 3
                        ? cameraPresetTime
                        : (cameraPresetDraft?.start ?? currentTime)
                    }
                  />
                </div>
                <div className="absolute left-3 top-3 z-10 flex h-8 items-center rounded-md border border-white/10 bg-[#202020]/90 text-xs">
                  <button
                    type="button"
                    aria-label="拖动机位预览"
                    disabled={splitPreview}
                    className="flex h-full touch-none items-center px-2 text-white/40 cursor-grab disabled:cursor-default"
                    onPointerDown={(event) => startPreviewDrag(event, "move")}
                    onPointerMove={updatePreviewDrag}
                    onPointerUp={stopPreviewDrag}
                    onPointerCancel={stopPreviewDrag}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                  <DropdownMenu
                    open={cameraMenuOpen}
                    onOpenChange={setCameraMenuOpen}
                    modal={false}
                  >
                    <DropdownMenuTrigger
                      aria-label="选择预览机位"
                      className="flex h-full items-center gap-2 pr-2"
                    >
                      <Aperture size={13} />
                      <span className="max-w-32 truncate">
                        {displayedCamera?.name ?? "无机位"}
                      </span>
                      <ChevronDown size={12} className="text-white/40" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      aria-label="预览机位"
                      alignOffset={-30}
                      sideOffset={8}
                      className="min-w-40 border border-white/10 bg-[#252525] p-1 text-white shadow-xl"
                    >
                      <DropdownMenuRadioGroup
                        value={previewCamera?.id ?? ""}
                        onValueChange={(id) => {
                          selectObject(id);
                          setCameraMenuOpen(false);
                        }}
                      >
                        {objects
                          .filter((object) => object.type === "camera")
                          .map((object) => (
                            <DropdownMenuRadioItem
                              key={object.id}
                              value={object.id}
                              className="rounded py-2 pr-8 pl-2 text-xs hover:bg-white/10 focus:bg-white/10 focus:text-white"
                            >
                              {object.name}
                            </DropdownMenuRadioItem>
                          ))}
                      </DropdownMenuRadioGroup>
                      <DropdownMenuItem
                        onClick={() => {
                          beginAddAsset("camera", "当前视角");
                          setCameraMenuOpen(false);
                        }}
                        className="rounded px-2 py-2 text-xs text-white/60 hover:bg-white/10 focus:bg-white/10 focus:text-white"
                      >
                        <Plus size={12} />
                        添加当前视角
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <IconButton
                  label="收起机位预览"
                  className="absolute right-3 top-3 z-10 bg-[#202020]/90"
                  onClick={closePreview}
                >
                  <ChevronDown size={15} />
                </IconButton>
                <button
                  type="button"
                  aria-label={splitPreview ? "退出分屏" : "分屏预览"}
                  aria-pressed={splitPreview}
                  onClick={toggleSplitPreview}
                  className="absolute bottom-3 right-3 z-10 flex items-center gap-1 rounded bg-black/30 px-2 py-1 text-[10px] text-white/70 hover:text-white"
                >
                  {splitPreview ? "退出分屏" : "分屏预览"}
                  <Maximize2 size={11} />
                </button>
                {!splitPreview && (
                  <>
                    <button
                      type="button"
                      aria-label="拖拽调整机位预览大小"
                      className="absolute bottom-0 left-0 z-10 grid size-6 touch-none place-items-center cursor-nesw-resize"
                      onPointerDown={(event) =>
                        startPreviewDrag(event, "resize")
                      }
                      onPointerMove={updatePreviewDrag}
                      onPointerUp={stopPreviewDrag}
                      onPointerCancel={stopPreviewDrag}
                    >
                      <span className="size-3 border-b-2 border-l-2 border-white/55" />
                    </button>
                  </>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="absolute right-4 top-4 z-10 flex items-center gap-2 rounded-lg border border-white/10 bg-[#202020] px-3 py-2 text-xs text-white/60"
                onClick={() => setPreviewOpen(true)}
              >
                <Aperture size={14} />
                机位预览
              </button>
            ))}

            <div className="absolute bottom-5 left-4 z-30">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger
                  aria-label="选择主视角"
                  className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#202020]/90 px-4 py-2 text-xs text-white/70"
                >
                  {mainCamera ? <Camera size={14} /> : <Compass size={14} />}
                  <span className="max-w-40 truncate">
                    {mainCamera?.name ?? "导演视角"}
                  </span>
                  <ChevronDown size={12} />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  aria-label="主视角"
                  side="top"
                  sideOffset={8}
                  className="min-w-44 border border-white/10 bg-[#252525] text-white"
                >
                  <DropdownMenuRadioGroup
                    value={mainCamera?.id ?? "director"}
                    onValueChange={(id) => setMainCameraId(id === "director" ? null : id)}
                  >
                    <DropdownMenuRadioItem
                      value="director"
                      closeOnClick
                      className="gap-2 py-2 text-xs focus:bg-white/10 focus:text-white"
                    >
                      <Compass size={14} />
                      导演视角
                    </DropdownMenuRadioItem>
                    {objects.filter((object) => object.type === "camera").map((object) => (
                      <DropdownMenuRadioItem
                        key={object.id}
                        value={object.id}
                        closeOnClick
                        disabled={Boolean(pendingAsset || cameraShot || pathDraft || cameraPresetDraft)}
                        className="gap-2 py-2 text-xs focus:bg-white/10 focus:text-white"
                      >
                        <Camera size={14} />
                        {object.name}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            {!mainCamera && (
              <div className="absolute bottom-5 right-4 z-30 flex flex-col items-end gap-2">
                <span className="text-[9px] text-white/40">FOV 50°</span>
                <button
                  type="button"
                  className="flex items-center gap-1.5 rounded-md bg-[#202020]/90 px-2.5 py-1.5 text-[10px] text-white/60"
                  onClick={() => setResetKey((key) => key + 1)}
                >
                  <RotateCcw size={12} />
                  重置视角
                </button>
              </div>
            )}
          </section>

          {rightPanel && (
            <aside className="relative z-20 flex min-h-0 w-[300px] shrink-0 flex-col border-l border-white/5 bg-[#1b1b1b]">
              <section
                className="flex flex-col"
                style={{
                  flexBasis: `calc((100% - 2px) * ${objectPanelRatio})`,
                  minHeight: "min(205px, calc((100% - 2px) / 2))",
                }}
              >
                <div className="flex h-12 shrink-0 items-center gap-2 px-3 text-xs font-medium">
                  <List size={15} />
                  <h2>对象</h2>
                  <IconButton
                    label="收起对象与属性面板"
                    className="ml-auto"
                    onClick={() => setRightPanel(false)}
                  >
                    <PanelRightClose size={14} />
                  </IconButton>
                </div>
                <div className="mx-3 flex h-8 shrink-0 items-center gap-2 rounded-md bg-white/[0.055] px-2">
                  <Search size={14} className="text-white/30" />
                  <input
                    aria-label="搜索对象"
                    placeholder="搜索对象"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="min-w-0 flex-1 bg-transparent text-xs text-white/75 outline-none placeholder:text-white/25"
                  />
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {renderObjectGroup("camera", "机位", cameras)}
                  {renderObjectGroup("character", "角色", characters)}
                  {renderObjectGroup("prop", "物体", props)}
                  {!cameras.length && !characters.length && !props.length && (
                    <p className="py-8 text-center text-xs text-white/25">
                      未找到对象
                    </p>
                  )}
                </div>
              </section>
              <div
                role="separator"
                aria-label="调整对象与属性区域高度"
                aria-orientation="horizontal"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(objectPanelRatio * 100)}
                tabIndex={0}
                className="group relative z-30 h-0.5 shrink-0 touch-none cursor-row-resize bg-[#111] outline-none focus-visible:bg-white/20"
                onPointerDown={startObjectPanelResize}
                onPointerMove={updateObjectPanelResize}
                onPointerUp={stopObjectPanelResize}
                onPointerCancel={stopObjectPanelResize}
                onLostPointerCapture={stopObjectPanelResize}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                    return;
                  event.preventDefault();
                  resizeObjectPanel(
                    event.currentTarget,
                    (event.currentTarget.previousElementSibling?.getBoundingClientRect()
                      .height ?? 0) + (event.key === "ArrowUp" ? -16 : 16),
                  );
                }}
              >
                <span className="absolute -inset-y-1 inset-x-0" />
                <span className="pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/30 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
              </div>
              <section
                className="min-h-0 flex-1 overflow-y-auto px-3 pb-5 [&_input[type=number]]:[font-variant-numeric:tabular-nums]"
                style={{ minHeight: "min(205px, calc((100% - 2px) / 2))" }}
              >
                <div className="sticky top-0 z-10 flex h-12 items-center gap-2 bg-[#1b1b1b] text-xs font-medium">
                  <SlidersHorizontal size={14} />
                  <h2>属性</h2>
                </div>
                {mode === "static" && selectedObject?.type === "character" && (
                  <div
                    role="tablist"
                    aria-label="角色属性"
                    className="mb-4 grid grid-cols-2 rounded-lg bg-black/25 p-1"
                  >
                    {(["object", "pose"] as const).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        role="tab"
                        aria-selected={propertyTab === tab}
                        onClick={() => setPropertyTab(tab)}
                        className={
                          propertyTab === tab
                            ? "rounded-md py-2 text-xs bg-white/10 text-white"
                            : "rounded-md py-2 text-xs text-white/35 hover:text-white/70"
                        }
                      >
                        {tab === "object" ? "对象" : "姿势"}
                      </button>
                    ))}
                  </div>
                )}
                {propertyTab === "pose" &&
                mode === "static" &&
                selectedObject?.type === "character" ? (
                  <PosePanel
                    object={selectedObject}
                    selectedBone={selectedBone}
                    onChange={(boneName, rotation) =>
                      updatePoseBone(selectedObject.id, boneName, rotation)
                    }
                    onReset={() => {
                      if (
                        selectedObject.pose?.assetId ||
                        selectedObject.pose?.motionUrl
                      )
                        void applyPose(selectedObject.id, selectedObject.pose);
                    }}
                  />
                ) : (
                  <>
                    {!selectedObject && (
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center text-xs text-white/50">
                          <span>环境预设</span>
                          <div className="relative ml-auto">
                            <button
                              type="button"
                              aria-label="环境预设"
                              className="flex h-8 w-32 items-center justify-between rounded-md bg-white/[0.045] px-2 text-white/65"
                              onClick={() =>
                                setEnvironmentOpen((open) => !open)
                              }
                            >
                              {settings.environment}
                              <ChevronDown size={12} />
                            </button>
                            {environmentOpen && (
                              <div className="absolute right-0 top-9 z-30 w-32 rounded-md border border-white/10 bg-[#292929] p-1 shadow-xl">
                                {ENVIRONMENTS.map((environment) => (
                                  <button
                                    type="button"
                                    key={environment}
                                    className="flex w-full items-center justify-between rounded px-2 py-2 text-left text-xs text-white/60 hover:bg-white/8"
                                    onClick={() => {
                                      const presets: Record<
                                        string,
                                        Partial<StageSettings>
                                      > = {
                                        影棚: {
                                          backgroundColor: "#171717",
                                          groundColor: "#242424",
                                          environment,
                                        },
                                        城市: {
                                          backgroundColor: "#202833",
                                          groundColor: "#30343a",
                                          environment,
                                        },
                                        自然: {
                                          backgroundColor: "#26322d",
                                          groundColor: "#303b32",
                                          environment,
                                        },
                                        纯黑: {
                                          backgroundColor: "#000000",
                                          groundColor: "#080808",
                                          environment,
                                        },
                                      };
                                      updateSettings(presets[environment]);
                                      setEnvironmentOpen(false);
                                    }}
                                  >
                                    {environment}
                                    {settings.environment === environment && (
                                      <Check size={12} />
                                    )}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                        {settings.background && (
                          <div className="mb-3 rounded-lg bg-white/5 p-3 text-xs text-white/55">
                            <div className="flex items-center justify-between">
                              <span className="truncate">
                                {settings.background.name} ·{" "}
                                {settings.background.kind === "panorama"
                                  ? "全景"
                                  : "平面"}
                              </span>
                              <button
                                type="button"
                                aria-label="移除背景"
                                onClick={() =>
                                  updateSettings({ background: undefined })
                                }
                              >
                                <X size={13} />
                              </button>
                            </div>
                            <NumberField
                              label="背景旋转"
                              value={settings.background.rotation ?? 0}
                              min={-180}
                              max={180}
                              step={1}
                              suffix="°"
                              onChange={(rotation) =>
                                updateSettings({
                                  background: {
                                    ...settings.background!,
                                    rotation,
                                  },
                                })
                              }
                            />
                          </div>
                        )}
                        <ColorField
                          label="背景颜色"
                          value={settings.backgroundColor}
                          onChange={(backgroundColor) =>
                            updateSettings({ backgroundColor })
                          }
                        />
                        <ColorField
                          label="地面颜色"
                          value={settings.groundColor}
                          onChange={(groundColor) =>
                            updateSettings({ groundColor })
                          }
                        />
                        <Toggle
                          label="显示地面"
                          checked={settings.showGround}
                          onChange={(showGround) =>
                            updateSettings({ showGround })
                          }
                        />
                        <div className="">
                          <NumberField
                            label="地面不透明度"
                            value={settings.groundOpacity}
                            min={0}
                            max={100}
                            step={1}
                            suffix="%"
                            onChange={(groundOpacity) =>
                              updateSettings({ groundOpacity })
                            }
                          />
                        </div>
                        <NumberField
                          label="曝光"
                          value={settings.exposure}
                          min={0}
                          max={3}
                          step={0.01}
                          onChange={(exposure) => updateSettings({ exposure })}
                        />
                        <Toggle
                          label="显示网格"
                          checked={settings.showGrid}
                          onChange={(showGrid) => updateSettings({ showGrid })}
                        />
                        <LightEditor
                          title="主光"
                          light={settings.mainLight}
                          onChange={(patch) => updateLight("mainLight", patch)}
                          main
                        />
                        <div className="h-px bg-white/5" />
                        <LightEditor
                          title="补光"
                          light={settings.fillLight}
                          onChange={(patch) => updateLight("fillLight", patch)}
                        />
                        <div className="h-px bg-white/5" />
                        <LightEditor
                          title="轮廓光"
                          light={settings.rimLight}
                          onChange={(patch) => updateLight("rimLight", patch)}
                        />
                      </div>
                    )}
                    {selectedObject?.type === "camera" ? (
                      <div className="mt-5 border-t border-white/8 pt-4">
                        <h3 className="mb-3 text-xs text-white/75">
                          {selectedObject.name} · 镜头属性
                        </h3>
                        <CameraPanel
                          object={selectedObject}
                          currentTime={currentTime}
                          keyframeTime={keyframeTime}
                          onChange={changeCameraValue}
                          onToggleKeyframe={(property) =>
                            toggleCameraKeyframe(selectedObject.id, property)
                          }
                        />
                        <label className="mt-3 flex items-center justify-between text-xs text-white/55">
                          画幅比例
                          <select
                            aria-label="画幅比例"
                            value={selectedObject.aspectRatio ?? "16:9"}
                            onChange={(event) =>
                              patchObject({
                                aspectRatio: event.target.value as AspectRatio,
                              })
                            }
                            className="rounded-md bg-[#333] px-3 py-2"
                          >
                            {ASPECT_RATIOS.map((ratio) => (
                              <option key={ratio} value={ratio}>
                                {ratio}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    ) : selectedObject?.type === "character" ? (
                      <div className="mt-5 border-t border-white/8 pt-4">
                        <h3 className="mb-3 text-xs text-white/75">
                          {selectedObject.name} · 变换
                        </h3>
                        <CharacterPanel
                          object={selectedObject}
                          currentTime={currentTime}
                          keyframeTime={keyframeTime}
                          onChange={(property, value) =>
                            transformObject(selectedObject.id, {
                              ...selectedObject,
                              [property]: value,
                            })
                          }
                          onToggleKeyframe={(property) =>
                            toggleCharacterKeyframe(selectedObject.id, property)
                          }
                          onAutoRotateChange={(checked) => {
                            updateObject(selectedObject.id, {
                              ...selectedObject,
                              pathAutoRotate: checked,
                            });
                            if (checked && tool === "rotate")
                              setTool("translate");
                          }}
                        />
                      </div>
                    ) : (
                      selectedObject && (
                        <ObjectPanel
                          object={selectedObject}
                          currentTime={currentTime}
                          keyframeTime={keyframeTime}
                          baseDimensions={modelDimensions[selectedObject.id]}
                          onTransform={(property, value) =>
                            transformObject(selectedObject.id, {
                              ...selectedObject,
                              [property]: value,
                            })
                          }
                          onToggleKeyframe={(property) =>
                            toggleCharacterKeyframe(selectedObject.id, property)
                          }
                          onPatch={patchObject}
                        />
                      )
                    )}
                  </>
                )}
              </section>
            </aside>
          )}
          {!rightPanel && (
            <IconButton
              label="展开对象与属性面板"
              className="absolute right-3 top-3 z-30 bg-[#202020]"
              onClick={() => setRightPanel(true)}
            >
              <PanelRightOpen size={16} />
            </IconButton>
          )}
        </div>
        {mode === "dynamic" && timelineOpen && (
          <div
            role="separator"
            aria-label="拖拽调整时间轴高度"
            aria-orientation="horizontal"
            className="group relative z-30 h-px shrink-0 cursor-row-resize bg-white/15"
            onPointerDown={startTimelineResize}
            onPointerMove={updateTimelineResize}
            onPointerUp={stopTimelineResize}
            onPointerCancel={stopTimelineResize}
          >
            <span className="absolute -inset-y-1 inset-x-0" />
            <span className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 bg-white/35 opacity-0 transition-opacity group-hover:opacity-100" />
          </div>
        )}
        {mode === "dynamic" && (
          <StageTimeline
            open={timelineOpen}
            height={timelineHeight}
            playing={playing}
            loop={loop}
            hideEmpty={hideEmpty}
            exporting={exporting}
            currentTime={sceneTime}
            duration={duration}
            frameRate={frameRate}
            zoom={timelineZoom}
            shots={shots}
            cameras={objects.filter((object) => object.type === "camera")}
            characters={objects.filter((object) => object.type !== "camera")}
            selectedCameraId={selectedId}
            onToggle={() => setTimelineOpen((open) => !open)}
            onPlayingChange={(value) => {
              if (value && shots.length) setStoryboardPreview(true);
              setPlaying(value);
            }}
            onLoopChange={setLoop}
            onHideEmptyChange={setHideEmpty}
            onTimeChange={
              cameraPresetDraft?.step === 3
                ? setCameraPresetTime
                : (value) => {
                    setCurrentTime(value);
                    if (shots.length) setStoryboardPreview(true);
                  }
            }
            onDurationChange={(value) => {
              setDuration(value);
              setDirty(true);
            }}
            onFrameRateChange={(value) => {
              setFrameRate(value);
              setDirty(true);
            }}
            onZoomChange={setTimelineZoom}
            onCaptureShot={() => setStoryboardOpen(true)}
            onCameraSelect={(id) => {
              selectObject(id);
              setRightPanel(true);
            }}
            onCharacterSelect={(id) => {
              setSelectedId(id);
              setRightPanel(true);
            }}
            onCharacterAction={setActionObjectId}
            onCharacterPath={startPath}
            onCameraPath={startCameraPath}
            onCameraPreset={openCameraPresets}
            onCameraMotionMove={moveCameraMotion}
            onCameraMotionDelete={deleteCameraMotion}
            onCameraCurveChange={changeCameraEasing}
            onCharacterCurveChange={changeCharacterEasing}
            onSelectionActiveChange={setTimelineSelectionActive}
            onCameraKeyframesDelete={deleteCameraKeyframes}
            onCharacterKeyframesDelete={deleteCharacterKeyframes}
            onActionDurationChange={resizeAction}
            onActionLoopChange={changeActionLoop}
            onActionDelete={deleteAction}
          />
        )}
      </div>

      {shotsOpen && (
        <aside className="absolute right-3 top-16 z-40 w-80 rounded-xl border border-white/10 bg-[#242424] p-3 shadow-2xl">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-xs">
              <Film size={14} />
              镜头素材
            </h2>
            <IconButton
              label="关闭镜头素材"
              className="size-6"
              onClick={() => setShotsOpen(false)}
            >
              <X size={13} />
            </IconButton>
          </div>
          {captures.length ? (
            <div className="grid max-h-96 grid-cols-2 gap-2 overflow-y-auto">
              {captures.map((shot) => (
                <div
                  key={shot.id}
                  className="overflow-hidden rounded-lg border border-white/8 bg-black/20"
                >
                  <img
                    src={shot.image}
                    alt={shot.name}
                    className="aspect-video w-full object-cover"
                  />
                  <div className="p-2 text-[10px] text-white/60">
                    {shot.name}
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void addMediaToCanvas(
                            shot.image,
                            shot.name,
                            NodeType.ImageNode,
                          )
                        }
                      >
                        用于画布
                      </button>
                      <button
                        type="button"
                        aria-label={`下载${shot.name}`}
                        onClick={() =>
                          void downloadAsset(
                            shot.image,
                            `${shot.name}.png`,
                          ).catch((error) => setToast(stageError(error)))
                        }
                      >
                        <Download size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label={`删除${shot.name}`}
                        className="ml-auto"
                        onClick={() => {
                          setCaptures((items) =>
                            items.filter((item) => item.id !== shot.id),
                          );
                          setDirty(true);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-10 text-center text-xs text-white/30">
              <Camera size={24} className="mx-auto mb-3" />
              点击顶部拍摄按钮添加镜头
            </div>
          )}
          <button
            type="button"
            onClick={() => void captureShot()}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-md bg-white/8 py-2 text-xs text-white/65 hover:bg-white/12"
          >
            <Plus size={13} />
            拍摄当前机位
          </button>
        </aside>
      )}
      {lastExportUrl && !exporting && (
        <div className="absolute bottom-4 left-4 z-40 flex gap-3 rounded-lg border border-white/10 bg-[#252525] px-3 py-2 text-xs text-white/65">
          <span>预演已导出</span>
          <button
            type="button"
            onClick={() =>
              void downloadAsset(lastExportUrl, "导演台预演.mp4").catch(
                (error) => setToast(stageError(error)),
              )
            }
          >
            下载
          </button>
          <button
            type="button"
            onClick={() =>
              void addMediaToCanvas(
                lastExportUrl,
                "导演台预演",
                NodeType.VideoNode,
              )
            }
          >
            用于画布
          </button>
          <button
            type="button"
            aria-label="关闭导出结果"
            onClick={() => setLastExportUrl("")}
          >
            <X size={12} />
          </button>
        </div>
      )}
      {storyboardOpen && (
        <ShotEditor
          shots={shots}
          cameras={objects.filter((object) => object.type === "camera")}
          onChange={(items) => {
            setShots(items);
            setDuration((value) => Math.max(value, storyboardDuration(items)));
            setDirty(true);
          }}
          onClose={() => setStoryboardOpen(false)}
        />
      )}
      {exportOpen && (
        <ExportDialog
          cameras={objects.filter((object) => object.type === "camera")}
          cameraId={mainCamera?.id ?? previewCamera?.id}
          source={exportSource}
          resolution={exportResolution}
          frameRate={exportFrameRate}
          simplify={simplifyCharacters}
          ratio={
            (
              objects.find(
                (object) =>
                  object.id ===
                  (exportSource === "storyboard"
                    ? shots[0]?.cameraId
                    : exportSource),
              ) ?? mainCamera ?? previewCamera
            )?.aspectRatio ?? "16:9"
          }
          duration={
            exportSource === "storyboard" ? storyboardDuration(shots) : duration
          }
          hasShots={shots.length > 0}
          onSource={setExportSource}
          onResolution={setExportResolution}
          onFrameRate={setExportFrameRate}
          onSimplify={setSimplifyCharacters}
          onClose={() => setExportOpen(false)}
          onExport={() => void exportVideo()}
        />
      )}
      {historyOpen && (
        <aside
          role="dialog"
          aria-label="修订记录"
          className="absolute bottom-0 right-0 top-13 z-50 flex w-80 flex-col border-l border-white/10 bg-[#242424] p-4"
        >
          <div className="flex items-center justify-between text-sm">
            修订记录
            <IconButton label="关闭修订记录" onClick={closeHistory}>
              <X size={15} />
            </IconButton>
          </div>
          <p className="my-3 text-xs leading-5 text-white/40">
            选择版本预览，应用后保存为新版本。当前未保存内容会保留至关闭预览。
          </p>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {documentState.revisions.map((item) => (
              <button
                type="button"
                key={item.revision}
                aria-pressed={historyPreview?.revision === item.revision}
                className={`w-full rounded-lg border p-3 text-left text-xs ${historyPreview?.revision === item.revision ? "border-white/50 bg-white/10" : "border-white/10"}`}
                onClick={() => {
                  setPlaying(false);
                  setHistoryPreview(item);
                  documentState.apply(item.snapshot);
                }}
              >
                <span className="block text-white/80">
                  版本 {item.revision} · {item.label}
                </span>
                <span className="mt-2 block text-white/35">
                  {new Date(item.savedAt).toLocaleString()}
                </span>
              </button>
            ))}
            {!documentState.revisions.length && (
              <p className="py-8 text-center text-xs text-white/35">
                保存场景后产生修订记录
              </p>
            )}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              className="rounded-md px-3 py-2 text-xs text-white/60"
              onClick={closeHistory}
            >
              取消预览
            </button>
            <button
              type="button"
              disabled={!historyPreview}
              className="rounded-md bg-white px-3 py-2 text-xs text-black disabled:opacity-25"
              onClick={() => {
                if (!historyPreview) return;
                void documentState
                  .applyRevision(historyPreview)
                  .then(() => {
                    historyDraft.current = null;
                    documentState.suspendDraft(false);
                    setHistoryOpen(false);
                    setHistoryPreview(null);
                    setToast("历史版本已应用并保存");
                  })
                  .catch((error) => setToast(stageError(error)));
              }}
            >
              应用版本
            </button>
          </div>
        </aside>
      )}
      {!documentState.loaded && (
        <div
          role="status"
          className="absolute inset-0 z-[90] flex flex-col items-center justify-center gap-4 bg-[#111]/95 text-sm text-white/60"
        >
          {documentState.error || "正在加载导演台…"}
          {documentState.error && (
            <button
              type="button"
              className="rounded-md bg-white px-4 py-2 text-xs text-black"
              onClick={() =>
                void documentState
                  .load(true)
                  .catch((error) => setToast(stageError(error)))
              }
            >
              重试加载
            </button>
          )}
        </div>
      )}
      {documentState.loaded && documentState.error && (
        <div
          role="alert"
          className="absolute left-1/2 top-16 z-[70] -translate-x-1/2 rounded-lg border border-red-300/20 bg-[#382323] px-4 py-3 text-xs text-red-100"
        >
          {documentState.error} · 当前编辑已保留
        </div>
      )}

      {actionObjectId && (
        <ActionPanel
          poseMode={mode === "static"}
          onClose={() => setActionObjectId(null)}
          onSelect={selectAction}
        />
      )}
      {pathActionOpen && pathDraft && (
        <ActionPanel
          pathMode
          onClose={() => setPathActionOpen(false)}
          onSelect={selectAction}
        />
      )}
      {cameraPresetCameraId && (
        <CameraPresetDialog
          onClose={() => setCameraPresetCameraId(null)}
          onSelect={startCameraPreset}
          onCustom={startCustomCameraMovement}
        />
      )}

      {switchOpen && (
        <StageModal
          title={
            nextMode === "dynamic"
              ? "将静态预演场景应用于动态预演？"
              : "将当前动态预演帧用于静态预演？"
          }
          onClose={() => {
            setSwitchOpen(false);
            setOverwrite(false);
          }}
        >
          <p className="text-xs leading-6 text-white/45">
            {nextMode === "dynamic"
              ? "同步当前场景布局，保留相同对象的演出时间轴，不复制静态角色姿势。"
              : "将当前时间点的机位、对象位置和角色姿势复制到静态预演。"}
          </p>
          <label className="my-5 flex cursor-pointer items-center gap-2 text-xs text-white/65">
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(event) => setOverwrite(event.target.checked)}
              className="accent-white"
            />
            确认同步到{nextMode === "dynamic" ? "动态" : "静态"}预演
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="rounded-md px-3 py-2 text-xs text-white/55 hover:bg-white/8"
              onClick={() => void switchMode(false)}
            >
              不同步，直接切换
            </button>
            <button
              type="button"
              disabled={!overwrite}
              className="rounded-md bg-white px-3 py-2 text-xs text-black disabled:opacity-25"
              onClick={() => void switchMode(true)}
            >
              同步并切换
            </button>
          </div>
        </StageModal>
      )}
      {shortcutsOpen && (
        <StageModal title="快捷键" onClose={() => setShortcutsOpen(false)}>
          <div className="max-h-[65vh] space-y-1 overflow-y-auto">
            {[
              ...TOOL_ITEMS.map((item) => [item.label, item.key]),
              ["落到地面", "G"],
              ["移动视角", "W A S D Q E"],
              ["旋转视角", "I J K L"],
              ["加速移动", "Shift"],
              ["缩小 / 放大视角", "− / ="],
              ["移动选中对象", "方向键 · Shift 加速"],
              ["保存场景", "⌘ / Ctrl + S"],
              ["播放 / 暂停", "Space"],
            ].map(([label, key]) => (
              <div
                key={label}
                className="flex items-center justify-between border-b border-white/5 py-3 text-xs text-white/55"
              >
                <span>{label}</span>
                <kbd className="rounded border border-white/10 bg-black/20 px-2 py-1 text-white/75">
                  {key}
                </kbd>
              </div>
            ))}
          </div>
        </StageModal>
      )}
      {exporting && exportConfig && (
        <div
          role="dialog"
          aria-label="正在导出几何预演"
          className="fixed inset-0 z-[80] flex flex-col items-center justify-center gap-4 bg-black/85"
        >
          <div
            className="relative"
            style={{
              width: exportSize[0] * exportScale,
              height: exportSize[1] * exportScale,
            }}
          >
            <div
              className="absolute left-1/2 top-1/2 overflow-hidden ring-1 ring-white/15 bg-black"
              style={{
                width: exportSize[0],
                height: exportSize[1],
                transform: `translate(-50%, -50%) scale(${exportScale})`,
              }}
            >
              <StageScene
                canvasClassName="stage-export-canvas"
                settings={settings}
                objects={objects.map((object) =>
                  object.type === "camera"
                    ? { ...object, aspectRatio: exportConfig.ratio }
                    : object,
                )}
                selectedId={exportCamera?.id ?? ""}
                tool={tool}
                onReady={() => exportReady.current?.()}
                onError={(error) => exportReady.current?.(error)}
                simplifyCharacters={exportConfig.simplify}
                preview
                playing={playing}
                currentTime={currentTime}
              />
            </div>
          </div>
          <div role="status" className="text-xs text-white/65">
            正在录制 {exportConfig.duration.toFixed(2)} 秒预演（
            {exportConfig.frameRate} fps），请保持当前页面打开…
          </div>
        </div>
      )}
      {toast && (
        <div
          role="status"
          className="absolute bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-lg border border-white/10 bg-[#2b2b2b] px-4 py-2.5 text-xs text-white/75 shadow-xl"
        >
          {toast}
        </div>
      )}
      {agentBusy && (
        <div
          data-stage-ai-control
          className="pointer-events-none absolute inset-0 z-[70] shadow-[inset_0_0_0_1px_rgba(96,165,250,0.65),inset_0_0_32px_rgba(59,130,246,0.3)]"
        >
          <div className="pointer-events-auto absolute left-1/2 top-16 flex -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-full border border-blue-300/30 bg-[#172842]/95 py-1.5 pl-3 pr-1.5 text-xs text-blue-100 shadow-lg backdrop-blur-sm">
            <span role="status" className="flex items-center gap-2">
              <span aria-hidden className="size-1.5 rounded-full bg-blue-300" />
              {agentStopping ? "正在交还控制权…" : "AI 正在控制导演台"}
            </span>
            <button
              type="button"
              disabled={agentStopping}
              onClick={() => void agentControl.current?.stop()}
              className="rounded-full bg-blue-100/10 px-3 py-1.5 font-medium text-blue-50 transition-colors hover:bg-blue-100/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-200/70 disabled:cursor-wait disabled:opacity-50"
            >
              {agentStopping ? "退出中…" : "退出 AI 控制"}
            </button>
          </div>
        </div>
      )}
      </div>
      <StageAgentSidebar docked={agentDocked} timelineHeight={timelineOpen ? timelineHeight : 0} inert={historyOpen || !documentState.loaded || exporting}>
        <StageAgentPanel
          canvasId={canvasId}
          nodeId={nodeId}
          expanded={agentExpanded}
          onExpandedChange={setAgentExpanded}
          docked={agentDocked}
          onDockedChange={(docked) => {
            setAgentDocked(docked);
            setAgentExpanded(docked);
          }}
          onClose={() => {
            setAgentDocked(false);
            setAgentExpanded(false);
          }}
          beforeSend={async () => {
            setPlaying(false);
            await documentState.save("Agent 修改前保存", true);
          }}
          onSceneChanged={() => documentState.load()}
          onBusyChange={setAgentBusy}
          controlRef={agentControl}
          onStoppingChange={setAgentStopping}
        />
      </StageAgentSidebar>
    </main>
  );
}

function LightEditor({
  title,
  light,
  onChange,
  main = false,
}: {
  title: string;
  light: LightSettings;
  onChange: (patch: Partial<LightSettings>) => void;
  main?: boolean;
}) {
  return (
    <section>
      <h3 className="text-xs font-medium text-white/75">{title}</h3>
      <div className="flex flex-col gap-2">
        <ColorField
          label="灯光颜色"
          value={light.color}
          onChange={(color) => onChange({ color })}
        />
        <NumberField
          label="强度"
          value={light.intensity}
          min={0}
          max={20}
          step={0.1}
          onChange={(intensity) => onChange({ intensity })}
        />
        {main && (
          <>
            <NumberField
              label="水平角度"
              value={light.horizontal ?? 0}
              min={-180}
              max={180}
              step={1}
              suffix="°"
              onChange={(horizontal) => onChange({ horizontal })}
            />
            <NumberField
              label="仰角"
              value={light.elevation ?? 0}
              min={0}
              max={90}
              step={1}
              suffix="°"
              onChange={(elevation) => onChange({ elevation })}
            />
            <Toggle
              label="阴影"
              checked={light.shadow ?? true}
              onChange={(shadow) => onChange({ shadow })}
            />
          </>
        )}
      </div>
    </section>
  );
}

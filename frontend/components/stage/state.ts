import { getAnimatedStageObject } from "./scene-properties";
import { AspectRatio, DEFAULT_OBJECTS, DEFAULT_SETTINGS, Shot, StageSceneState, StageSnapshot } from "./types";

export const aspectValue = (ratio: AspectRatio = "16:9") => {
  const [width, height] = ratio.split(":").map(Number);
  return width / height;
};

export function exportDimensions(ratio: AspectRatio, longEdge: number): [number, number] {
  const aspect = aspectValue(ratio);
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return aspect >= 1 ? [even(longEdge), even(longEdge / aspect)] : [even(longEdge * aspect), even(longEdge)];
}

export function normalizeStageSnapshot(value: Partial<StageSnapshot> | null = null): StageSnapshot & { staticScene: StageSceneState; dynamicScene: StageSceneState } {
  const settings = { ...DEFAULT_SETTINGS, ...value?.settings };
  const objects = Array.isArray(value?.objects) && value.objects.length ? value.objects : DEFAULT_OBJECTS;
  const legacy = { settings, objects };
  const staticScene = structuredClone(value?.staticScene ?? legacy);
  const dynamicScene = structuredClone(value?.dynamicScene ?? legacy);
  const mode = value?.mode === "dynamic" ? "dynamic" : "static";
  return {
    ...value,
    version: 2,
    mode,
    staticScene,
    dynamicScene,
    ...structuredClone(mode === "dynamic" ? dynamicScene : staticScene),
    shots: structuredClone(value?.captures === undefined ? (value?.shots ?? []).filter((shot) => shot.cameraId) : value?.shots ?? []),
    captures: structuredClone(value?.captures ?? value?.shots ?? []),
    duration: Number.isFinite(value?.duration) && value!.duration! > 0 ? value!.duration : 20,
    frameRate: [24, 25, 30, 50, 60].includes(value?.frameRate ?? 0) ? value!.frameRate : 30,
  };
}

export function syncStaticToDynamic(still: StageSceneState, dynamic: StageSceneState): StageSceneState {
  return structuredClone({
    settings: still.settings,
    objects: still.objects.map((object) => {
      const previous = dynamic.objects.find((item) => item.id === object.id);
      const { pose: _pose, ...layout } = object;
      return {
        ...layout,
        actions: previous?.actions,
        characterKeyframes: previous?.characterKeyframes,
        path: previous?.path,
        pathOrigin: previous?.pathOrigin,
        pathActionId: previous?.pathActionId,
        pathAutoRotate: previous?.pathAutoRotate,
        cameraKeyframes: previous?.cameraKeyframes,
        cameraMotions: previous?.cameraMotions,
        cameraPath: previous?.cameraPath,
        targetPath: previous?.targetPath,
        cameraPathOrigin: previous?.cameraPathOrigin,
        targetPathOrigin: previous?.targetPathOrigin,
      };
    }),
  });
}

export function frameScene(scene: StageSceneState, time: number): StageSceneState {
  return structuredClone({
    settings: scene.settings,
    objects: scene.objects.map((object) => {
      const animated = getAnimatedStageObject(object, time);
      const { actions: _actions, characterKeyframes: _characterKeys, cameraKeyframes: _cameraKeys, cameraMotions: _motions,
        path: _path, pathOrigin: _origin, pathActionId: _actionId, cameraPath: _cameraPath, targetPath: _targetPath,
        cameraPathOrigin: _cameraOrigin, targetPathOrigin: _targetOrigin, pathAutoRotate: _autoRotate, ...base } = animated;
      return base;
    }),
  });
}

export const storyboardDuration = (shots: Shot[]) => shots.reduce((sum, shot) => sum + shot.duration, 0);

export function getShotAtTime(shots: Shot[], time: number) {
  let end = 0;
  return shots.find((shot) => { end += shot.duration; return time < end; }) ?? shots.at(-1);
}

export function reorderShot(shots: Shot[], id: string, direction: -1 | 1) {
  const index = shots.findIndex((shot) => shot.id === id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= shots.length) return shots;
  const result = [...shots];
  [result[index], result[next]] = [result[next], result[index]];
  return result;
}

export const stageError = (error: unknown) => error instanceof Error ? error.message : "场景操作失败，请重试";

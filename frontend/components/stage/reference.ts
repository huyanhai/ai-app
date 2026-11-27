import { stageApi } from "@/lib/stage-api";
import type { AspectRatio, StageSnapshot } from "./types";
export type { StageSnapshot } from "./types";

export type StageReference = {
  video: string;
  duration?: number;
  ratio?: AspectRatio;
};

export const getStageStorageKey = (nodeId: string) => `director-stage:${nodeId}`;

export const readStageReference = async (canvasId: string, nodeId: string, index: number, title?: string): Promise<StageReference> => {
  const name = title || `导演台 ${index + 1}`;
  let { snapshot, revision } = await stageApi.load(canvasId, nodeId);
  if (!snapshot) {
    // Import old scenes once; a remote scene always wins over a browser cache.
    const saved = typeof localStorage === "undefined" ? null : localStorage.getItem(getStageStorageKey(nodeId));
    if (saved) {
      let legacy: StageSnapshot;
      try { legacy = JSON.parse(saved) as StageSnapshot; }
      catch { throw new Error(`「${name}」的场景数据无效，请重新进入导演台并保存`); }
      ({ snapshot } = await stageApi.save(canvasId, nodeId, legacy, revision, "迁移本地场景"));
    }
  }
  if (!snapshot) throw new Error(`请先进入「${name}」保存场景并导出预演`);
  if (!snapshot.previewVideo) throw new Error(`请先进入「${name}」导出几何预演，再生成视频`);
  const scene = snapshot.dynamicScene ?? snapshot;
  const camera = scene.objects.find((object) => object.type === "camera" && object.id === snapshot.activeCameraId)
    ?? scene.objects.find((object) => object.type === "camera");
  return { video: snapshot.previewVideo, duration: snapshot.previewDuration, ratio: snapshot.previewRatio ?? camera?.aspectRatio ?? "16:9" };
};

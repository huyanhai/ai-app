import { Edge, Viewport } from "@xyflow/react";
import { NodeType, TAllNodes } from "@/components/pipeline/types";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE;

export type CanvasSnapshot = {
  nodes: TAllNodes[];
  edges: Edge[];
  agentRunId?: string;
};

export type StoredCanvas = CanvasSnapshot & {
  past: CanvasSnapshot[];
  future: CanvasSnapshot[];
  viewport?: Viewport;
  revision?: number;
};

export type CanvasHistory = Pick<StoredCanvas, "past" | "future">;

export function mergeAgentHistory(past: CanvasSnapshot[], added: CanvasSnapshot[]) {
  const known = new Set(past.map((snapshot) => snapshot.agentRunId).filter(Boolean));
  return [
    ...past.filter((snapshot) => snapshot.agentRunId),
    ...added.filter((snapshot) => snapshot.agentRunId && !known.has(snapshot.agentRunId)),
    ...past.filter((snapshot) => !snapshot.agentRunId),
  ].slice(-50);
}

export class CanvasApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

const historyUpdate = (previous: CanvasSnapshot[], next: CanvasSnapshot[]) => {
  let offset = previous.length;
  let keep = 0;
  for (let start = 0; start < previous.length; start += 1) {
    let count = 0;
    while (start + count < previous.length && count < next.length && previous[start + count] === next[count]) count += 1;
    if (count > keep) { offset = start; keep = count; }
  }
  return { offset, keep, append: next.slice(keep) };
};

export type GenerationRecord = {
  id: string;
  nodeId: string;
  nodeType: NodeType;
  title: string;
  model?: string;
  url: string;
  canvasId?: string;
  createdAt: string;
};

export type CanvasSummary = {
  id: string;
  title: string;
  previewUrl?: string;
  previewType?: "image" | "video";
  nodeCount: number;
  createdAt: string;
  updatedAt: string;
};

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(`${API_BASE}/canvas${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new CanvasApiError(body?.message ?? "画布历史请求失败", response.status);
  }
  return response.json() as Promise<T>;
};

const uploadCache = new Map<string, Promise<string>>();

const uploadAsset = (dataUrl: string, frameRate?: number) => {
  const key = `${frameRate ?? "default"}:${dataUrl}`;
  const cached = uploadCache.get(key);
  if (cached) return cached;
  const uploading = request<{ url: string }>("/assets", {
    method: "POST",
    body: JSON.stringify({ dataUrl, frameRate }),
  }).then((result) => result.url).catch((error) => {
    uploadCache.delete(key);
    throw error;
  });
  uploadCache.set(key, uploading);
  return uploading;
};

const ensureMp4 = async (url: string) => {
  if (!/\.webm(?:$|[?#])/i.test(url)) return url;
  const response = await fetch(url);
  if (!response.ok) throw new Error("无法读取需要转码的预演视频");
  const blob = await response.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("无法读取需要转码的预演视频"));
    reader.readAsDataURL(blob);
  });
  return uploadAsset(dataUrl.replace(/^data:[^;]+/, "data:video/webm"));
};

const externalizeAssets = async <T>(value: T): Promise<T> => {
  if (typeof value === "string" && value.startsWith("data:image/")) {
    return await uploadAsset(value) as T;
  }
  if (Array.isArray(value)) {
    return await Promise.all(value.map((item) => externalizeAssets(item))) as T;
  }
  if (value && typeof value === "object") {
    const entries = await Promise.all(Object.entries(value).map(async ([key, item]) => [
      key,
      await externalizeAssets(item),
    ]));
    return Object.fromEntries(entries) as T;
  }
  return value;
};

export const canvasHistoryApi = {
  list: () => request<CanvasSummary[]>(""),
  create: () => request<CanvasSummary>("", {
    method: "POST",
    body: JSON.stringify({ title: "未命名画布" }),
  }),
  rename: (id: string, title: string) => request<CanvasSummary>(`/${id}/title`, {
    method: "PUT",
    body: JSON.stringify({ title }),
  }),
  duplicate: (id: string) => request<CanvasSummary>(`/${id}/duplicate`, { method: "POST" }),
  delete: (id: string) => request<{ success: boolean }>(`/${id}`, { method: "DELETE" }),
  uploadAsset: (dataUrl: string, frameRate?: number) => uploadAsset(dataUrl, frameRate),
  ensureMp4,
  load: (canvasId: string) => request<StoredCanvas | null>(`/${canvasId}`),
  loadGraph: (canvasId: string, after: number) =>
    request<(CanvasSnapshot & { revision: number }) | null>(`/${canvasId}/graph?after=${after}`),
  save: async (canvasId: string, snapshot: StoredCanvas, previousHistory?: CanvasHistory | null) => {
    const { past, future, ...graph } = snapshot;
    const history = previousHistory && snapshot.revision !== undefined
      ? past === previousHistory.past && future === previousHistory.future ? {} : {
        history: {
          past: historyUpdate(previousHistory.past, past),
          future: historyUpdate(previousHistory.future, future),
        },
      }
      : { past, future, ...(previousHistory === null ? { preserveAgentHistory: true } : {}) };
    const externalized = await externalizeAssets({ ...graph, ...history });
    const body = JSON.stringify(externalized);
    return request<{ success: boolean; revision?: number; agentHistory?: CanvasSnapshot[] }>(`/${canvasId}`, {
      method: "PUT",
      body,
      keepalive: new TextEncoder().encode(body).byteLength <= 60 * 1024,
    });
  },
  saveViewport: (canvasId: string, viewport: Viewport) => request<{ success: boolean }>(`/${canvasId}/viewport`, {
    method: "PATCH",
    body: JSON.stringify(viewport),
    keepalive: true,
  }),
  generations: (canvasId: string, nodeId?: string, all = false) => {
    const query = new URLSearchParams();
    if (nodeId) query.set("nodeId", nodeId);
    if (all) query.set("all", "true");
    return request<GenerationRecord[]>(`/${canvasId}/generations${query.size ? `?${query}` : ""}`);
  },
  allGenerations: () => request<GenerationRecord[]>('/generations'),
  deleteGenerations: (ids: string[]) => request<{ success: boolean; deleted: number }>('/generations', {
    method: 'DELETE',
    body: JSON.stringify({ ids }),
  }),
  recordGeneration: async (canvasId: string, record: Omit<GenerationRecord, "id" | "createdAt">) => {
    const externalized = await externalizeAssets(record);
    return request<GenerationRecord>(`/${canvasId}/generations`, {
      method: "POST",
      body: JSON.stringify(externalized),
    }).then((created) => {
      window.dispatchEvent(new Event("canvas-generation-recorded"));
      return created;
    });
  },
};

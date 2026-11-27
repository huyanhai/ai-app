import type { StageAsset, StageRevision, StageSnapshot } from "@/components/stage/types";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE || "http://localhost:3000").replace(/\/$/, "");

export class StageApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}/stage${path}`, {
    ...init,
    headers: init?.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...init?.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new StageApiError(Array.isArray(body?.message) ? body.message.join("；") : body?.message || "导演台请求失败，请重试", response.status);
  }
  return response.json() as Promise<T>;
}

export function stageAssetUrl(value: string): string {
  return value.startsWith("/stage/assets/") ? `${API_BASE}${value}` : value;
}

// Assets served by the backend need its origin when used by Three.js in the frontend.
function resolveUrls<T>(value: T, storeRelative = false): T {
  if (typeof value === "string") return (storeRelative && value.startsWith(`${API_BASE}/stage/assets/`) ? value.slice(API_BASE.length) : storeRelative ? value : stageAssetUrl(value)) as T;
  if (Array.isArray(value)) return value.map((item) => resolveUrls(item, storeRelative)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveUrls(item, storeRelative)])) as T;
  return value;
}

export const stageApi = {
  load: async (canvasId: string, nodeId: string) => resolveUrls(await request<{ snapshot: StageSnapshot | null; revision: number }>(
    `/get-state?${new URLSearchParams({ canvasId, nodeId })}`,
  )),
  save: async (canvasId: string, nodeId: string, snapshot: StageSnapshot, expectedRevision: number, label?: string) => resolveUrls(
    await request<{ snapshot: StageSnapshot; revision: number }>("/save-state", {
      method: "POST", body: JSON.stringify({ canvasId, nodeId, snapshot: resolveUrls(snapshot, true), expectedRevision, label }),
    }),
  ),
  revisions: async (canvasId: string, nodeId: string) => resolveUrls(await request<StageRevision[]>(
    `/revisions?${new URLSearchParams({ canvasId, nodeId })}`,
  )),
  assets: async (type?: StageAsset["type"]) => resolveUrls(await request<StageAsset[]>(`/assets${type ? `?type=${encodeURIComponent(type)}` : ""}`)),
  uploadAsset: async (file: File, type: StageAsset["type"], kind?: StageAsset["kind"], duration?: number) => {
    const body = new FormData();
    body.append("file", file);
    body.append("type", type);
    if (kind) body.append("kind", kind);
    if (duration !== undefined) body.append("duration", String(duration));
    return resolveUrls(await request<StageAsset>("/upload-asset", { method: "POST", body }));
  },
};

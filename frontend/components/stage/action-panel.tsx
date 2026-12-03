"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Film, Info, Search, Upload } from "lucide-react";
import { stageApi } from "@/lib/stage-api";
import { StageModal } from "./controls";
import { getMotionFileDuration } from "./motion";
import type { StageAsset } from "./types";
import motionCatalog from "../../../backend/src/modules/stage/motion-catalog.json";

export type ActionPreset = {
  id: string;
  assetId?: string;
  motionUrl?: string;
  name: string;
  description: string;
  image: string;
  duration: number;
  kind: "action" | "walk" | "run";
  category?: "action" | "pose";
};

type MotionCatalogEntry = {
  id: string;
  name: string;
  description: string;
  image: string;
  motionUsage: "direct" | "path-traversal";
};

const ACTION_PRESETS: ActionPreset[] = (motionCatalog as MotionCatalogEntry[]).map((motion) => ({
  id: motion.id,
  assetId: motion.id,
  name: motion.name,
  description: motion.description,
  image: motion.image,
  duration: motion.name.includes("跑") ? 4 : motion.motionUsage === "path-traversal" ? 6 : 4,
  kind: motion.motionUsage === "path-traversal" ? motion.name.includes("跑") ? "run" : "walk" : "action",
  category: /坐姿|跪|站立|待机|蹲|躺|卧|倚|靠|静止|姿势/.test(motion.name) ? "pose" : "action",
}));
const PATH_PRESETS = ACTION_PRESETS.filter((preset) => preset.kind !== "action");

export function ActionPanel({ pathMode = false, poseMode = false, onClose, onSelect }: { pathMode?: boolean; poseMode?: boolean; onClose: () => void; onSelect: (preset: ActionPreset) => void }) {
  const [tab, setTab] = useState<"action" | "pose">(poseMode ? "pose" : "action");
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<"preset" | "mine">("preset");
  const [assets, setAssets] = useState<StageAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [importError, setImportError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const [visibleCount, setVisibleCount] = useState(40);
  useEffect(() => setVisibleCount(40), [pathMode, search, tab, scope]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    stageApi.assets("motion").then((library) => {
      if (active) setAssets((current) => [...current, ...library.filter((asset) => !current.some((item) => item.id === asset.id))]);
    }).catch((error) => { if (active) setLoadError(error instanceof Error ? error.message : "我的动作加载失败"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reloadKey]);
  const presets = useMemo(() => {
    const source: ActionPreset[] = scope === "mine" ? assets.map((asset) => ({
      id: `asset-${asset.id}`, name: asset.name, motionUrl: asset.url, image: "",
      duration: asset.duration ?? 4, description: `我的动作 · ${(asset.duration ?? 4).toFixed(2)} 秒`,
      kind: pathMode ? asset.name.includes("跑") ? "run" : "walk" : "action", category: tab,
    })) : pathMode ? PATH_PRESETS : ACTION_PRESETS.filter((preset) => preset.category === tab);
    return source.filter((preset) => `${preset.name}${preset.description}`.toLowerCase().includes(search.trim().toLowerCase()));
  }, [assets, pathMode, scope, search, tab]);
  const importMotion = async (file: File) => {
    setImportError("");
    setUploading(true);
    try {
      const duration = await getMotionFileDuration(file);
      const asset = await stageApi.uploadAsset(file, "motion", undefined, duration);
      setAssets((current) => [asset, ...current.filter((item) => item.id !== asset.id)]);
      setScope("mine");
      setSearch("");
    } catch (error) { setImportError(error instanceof Error ? error.message : "动作导入失败，请重试"); }
    finally { setUploading(false); }
  };

  return (
    <StageModal title={pathMode ? "选择行走动作" : poseMode ? "预设姿势" : "添加动作"} onClose={onClose} className="w-[min(1080px,calc(100vw-64px))]">
      {!pathMode && <div className="mb-5 flex gap-6 border-b border-white/8 text-xs">{(["action", "pose"] as const).map((item) => <button key={item} type="button" onClick={() => setTab(item)} className={`relative pb-3 ${tab === item ? "text-white after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-white" : "text-white/35 hover:text-white/70"}`}>{item === "action" ? "动作" : "静态姿势"}</button>)}</div>}
      <div className="mb-4 flex items-center text-xs text-white/65"><span className="flex items-center gap-2">动作库 <Info size={12} className="text-white/35" /></span><div role="tablist" aria-label="动作来源" className="ml-auto flex gap-1 rounded-md bg-white/[0.04] p-1">{(["preset", "mine"] as const).map((item) => <button key={item} type="button" role="tab" aria-selected={scope === item} onClick={() => setScope(item)} className={`rounded px-3 py-1.5 text-[10px] ${scope === item ? "bg-white/10 text-white/80" : "text-white/40 hover:text-white/70"}`}>{item === "preset" ? `预设 · ${pathMode ? PATH_PRESETS.length : ACTION_PRESETS.length}` : `我的 · ${assets.length}`}</button>)}</div></div>
      <label className="mb-4 flex h-11 items-center gap-2 rounded-lg bg-white/[0.055] px-3"><Search size={16} className="text-white/35" /><input autoFocus aria-label="搜索动作" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索动作" className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-white/25" /></label>
      <button type="button" disabled={uploading} className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-white/[0.055] py-3 text-xs text-white/65 hover:bg-white/[0.08] disabled:opacity-40" onClick={() => fileInput.current?.click()}><Upload size={14} />{uploading ? "正在导入动作…" : "导入 FBX 动作"}</button>
      <p className="mb-4 text-[10px] text-white/30">支持含骨骼动画的 FBX，最大 30MB。导入后可在“我的”中重复使用。</p>
      <input ref={fileInput} type="file" accept=".fbx" aria-label="导入 FBX 动作文件" className="hidden" disabled={uploading} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void importMotion(file); }} />
      {importError && <p role="alert" className="mb-4 text-xs text-red-300">{importError}</p>}
      {scope === "mine" && loading && <p role="status" className="mb-4 text-xs text-white/40">正在加载我的动作…</p>}
      {scope === "mine" && loadError && <p role="alert" className="mb-4 text-xs text-red-300">{loadError}<button type="button" className="ml-3 underline" onClick={() => setReloadKey((key) => key + 1)}>重试</button></p>}
      <div className="grid max-h-[48vh] grid-cols-2 gap-4 overflow-y-auto pr-1 md:grid-cols-4">
        {presets.slice(0, visibleCount).map((preset) => <button type="button" key={preset.id} onClick={() => onSelect(preset)} className="overflow-hidden rounded-xl border border-white/8 bg-white/[0.035] text-left transition hover:border-white/25 hover:bg-white/[0.06]"><div className="grid aspect-[4/3] place-items-center overflow-hidden bg-black">{preset.image ? <img src={preset.image} alt={preset.name} loading="lazy" className="h-full w-full object-cover" /> : <Film size={36} className="text-white/30" />}</div><div className="p-3"><div className="text-xs text-white/85">{preset.name}</div><p className="mt-1 line-clamp-2 text-[10px] leading-4 text-white/35">{preset.description}</p></div></button>)}
      </div>
      {visibleCount < presets.length && <button type="button" onClick={() => setVisibleCount((count) => count + 40)} className="mt-4 w-full rounded-md border border-white/10 py-2 text-xs text-white/50 hover:bg-white/5">加载更多 · 剩余 {presets.length - visibleCount}</button>}
      {!presets.length && !(scope === "mine" && (loading || loadError)) && <div className="py-16 text-center text-xs text-white/30">{scope === "mine" && !search.trim() ? "导入 FBX 后，动作会显示在这里" : "未找到相关动作"}</div>}
    </StageModal>
  );
}

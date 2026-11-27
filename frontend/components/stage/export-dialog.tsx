"use client";

import { StageModal } from "./controls";
import { AspectRatio, StageObject } from "./types";
import { exportDimensions } from "./state";

export function ExportDialog({ cameras, cameraId, source, resolution, frameRate, simplify, ratio, duration, hasShots, onSource, onResolution, onFrameRate, onSimplify, onClose, onExport }: {
  cameras: StageObject[]; cameraId?: string; source: string; resolution: 1280 | 1920; frameRate: number; simplify: boolean;
  ratio: AspectRatio; duration: number; hasShots: boolean; onSource: (value: string) => void; onResolution: (value: 1280 | 1920) => void;
  onFrameRate: (value: number) => void; onSimplify: (value: boolean) => void; onClose: () => void; onExport: () => void;
}) {
  const select = "h-9 rounded-md bg-[#343434] px-3 text-xs text-white/80 outline-none focus:ring-1 focus:ring-white/30";
  const dimensions = exportDimensions(ratio, resolution);
  return <StageModal title="导出视频" onClose={onClose} className="w-[480px]">
    <p className="mb-5 text-xs text-white/50">选择机位或按分镜编排导出完整动态预演。</p>
    <label className="mb-4 flex items-center justify-between text-xs text-white/65">机位来源<select aria-label="机位来源" className={select} value={source} onChange={(event) => onSource(event.target.value)}>
      <option value="storyboard" disabled={!hasShots}>分镜编排{hasShots ? "" : "（暂无片段）"}</option>
      {cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}{camera.id === cameraId ? " · 当前机位" : ""}</option>)}
    </select></label>
    <label className="mb-5 flex items-start gap-2 rounded-lg bg-white/5 p-3 text-xs text-white/70"><input aria-label="简化角色外形" type="checkbox" checked={simplify} onChange={(event) => onSimplify(event.target.checked)} className="mt-0.5 accent-white" /><span>简化角色外形<span className="mt-1 block leading-5 text-white/40">用无四肢的简化人体替代角色，保留场景构图与角色走位。</span></span></label>
    <div className="mb-4 flex justify-between text-xs text-white/60"><span>画幅</span><span>{ratio} · {dimensions[0]} × {dimensions[1]}</span></div>
    <div className="mb-4 flex justify-between text-xs text-white/60"><span>时长</span><span>{duration.toFixed(2)} 秒</span></div>
    <label className="mb-4 flex items-center justify-between text-xs text-white/65">清晰度<select aria-label="清晰度" className={select} value={resolution} onChange={(event) => onResolution(Number(event.target.value) as 1280 | 1920)}><option value={1280}>标准 · 长边 1280 px</option><option value={1920}>高清 · 长边 1920 px</option></select></label>
    <label className="mb-5 flex items-center justify-between text-xs text-white/65">帧率<select aria-label="导出帧率" className={select} value={frameRate} onChange={(event) => onFrameRate(Number(event.target.value))}>{[24, 25, 30, 50, 60].map((rate) => <option key={rate} value={rate}>{rate} fps</option>)}</select></label>
    <p className="text-[11px] leading-5 text-white/40">成片保留运镜和对象动画，不包含辅助线、控制点或编辑界面。</p>
    <div className="mt-5 flex justify-end gap-2"><button type="button" className="rounded-md px-4 py-2 text-xs text-white/60 hover:bg-white/5" onClick={onClose}>取消</button><button type="button" disabled={!cameras.length || duration <= 0} className="rounded-md bg-white px-4 py-2 text-xs text-black disabled:opacity-30" onClick={onExport}>导出</button></div>
  </StageModal>;
}

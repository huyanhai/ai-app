"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { NumericInput, StageModal } from "./controls";
import { Shot, StageObject } from "./types";
import { reorderShot, storyboardDuration } from "./state";

export function ShotEditor({ shots, cameras, onChange, onClose }: { shots: Shot[]; cameras: StageObject[]; onChange: (shots: Shot[]) => void; onClose: () => void }) {
  const [cameraId, setCameraId] = useState(cameras[0]?.id ?? "");
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const patch = (id: string, value: Partial<Shot>) => onChange(shots.map((shot) => shot.id === id ? { ...shot, ...value } : shot));
  const selectClass = "h-8 min-w-0 rounded-md bg-[#343434] px-2 text-xs outline-none";
  return <StageModal title="分镜编排" onClose={onClose} className="w-[min(680px,90vw)]">
    <p className="mb-4 text-xs leading-5 text-white/45">按顺序切换机位。拖动片段可调整顺序，修改时长可控制每个镜头的播放时间。</p>
    <div className="space-y-2">{shots.map((shot, index) => <div key={shot.id} draggable onDragStart={() => setDraggedId(shot.id)} onDragEnd={() => setDraggedId(null)} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (!draggedId || draggedId === shot.id) return; const next = shots.filter((item) => item.id !== draggedId); const moving = shots.find((item) => item.id === draggedId); if (moving) { next.splice(index, 0, moving); onChange(next); } setDraggedId(null); }} className="flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-white/5 p-2">
      <span className="w-4 text-xs text-white/35">{index + 1}</span>
      <input aria-label={`分镜 ${index + 1} 名称`} value={shot.name} onChange={(event) => patch(shot.id, { name: event.target.value.slice(0, 80) })} className="h-8 w-24 rounded bg-black/20 px-2 text-xs outline-none focus:ring-1 focus:ring-white/20" />
      <select aria-label={`分镜 ${index + 1} 机位`} className={`${selectClass} flex-1`} value={shot.cameraId ?? ""} onChange={(event) => patch(shot.id, { cameraId: event.target.value })}><option value="" disabled>选择机位</option>{cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}</option>)}</select>
      <NumericInput label={`分镜 ${index + 1} 时长`} value={shot.duration} min={0.1} max={600} step={0.1} onChange={(duration) => patch(shot.id, { duration })} className="h-8 w-14 rounded bg-black/20 px-2 text-xs" /><span className="text-xs text-white/35">秒</span>
      <button type="button" aria-label={`上移分镜 ${index + 1}`} disabled={!index} onClick={() => onChange(reorderShot(shots, shot.id, -1))} className="p-1 text-white/60 disabled:opacity-20"><ArrowUp size={14} /></button><button type="button" aria-label={`下移分镜 ${index + 1}`} disabled={index === shots.length - 1} onClick={() => onChange(reorderShot(shots, shot.id, 1))} className="p-1 text-white/60 disabled:opacity-20"><ArrowDown size={14} /></button><button type="button" aria-label={`删除分镜 ${index + 1}`} onClick={() => onChange(shots.filter((item) => item.id !== shot.id))} className="p-1 text-red-300/70"><Trash2 size={14} /></button>
    </div>)}</div>
    {!shots.length && <p className="py-8 text-center text-xs text-white/35">选择机位并添加第一个分镜</p>}
    <div className="mt-4 flex items-center gap-2"><select aria-label="添加分镜机位" className={`${selectClass} flex-1`} value={cameraId} onChange={(event) => setCameraId(event.target.value)}>{cameras.map((camera) => <option key={camera.id} value={camera.id}>{camera.name}</option>)}</select><button type="button" disabled={!cameraId} onClick={() => onChange([...shots, { id: `shot-${crypto.randomUUID()}`, name: `分镜 ${shots.length + 1}`, cameraId, duration: 3, image: "" }])} className="flex items-center gap-1 rounded-md bg-white/10 px-3 py-2 text-xs text-white/80 disabled:opacity-30"><Plus size={13} />添加分镜</button></div>
    <div className="mt-4 text-right text-xs text-white/50">总时长 {storyboardDuration(shots).toFixed(2)} 秒</div>
  </StageModal>;
}

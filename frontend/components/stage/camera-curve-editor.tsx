"use client";

import { PointerEvent, useRef, useState } from "react";
import { Spline } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CAMERA_EASING_PRESETS, getCameraEasingPoints, getCameraEasingProgress, isCameraEasing } from "./camera";
import { CameraEasing, CameraKeyframe } from "./types";

export function CameraCurveEditor({ name, propertyLabel, from, to, frameRate, onChange, onClose }: {
  name: string;
  propertyLabel: string;
  from: CameraKeyframe;
  to: CameraKeyframe;
  frameRate: number;
  onChange: (easing: CameraEasing) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const dragging = useRef<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const easing = from.easing ?? "linear";
  const points = getCameraEasingPoints(easing);
  const custom = Array.isArray(easing);
  const holding = easing === "hold";
  const values = draft?.trim().split(/[,，\s]+/).filter(Boolean).map(Number);
  const invalid = draft !== null && !isCameraEasing(values);
  const graphX = (value: number) => 32 + value * 312;
  const graphY = (value: number) => 272 - value * 256;
  const path = holding ? "M 32 272 H 344 V 16" : Array.from({ length: 81 }, (_, index) => {
    const time = index / 80;
    return `${index ? "L" : "M"} ${graphX(time)} ${graphY(getCameraEasingProgress(easing, time))}`;
  }).join(" ");
  const changePoint = (index: number, x: number, y: number) => {
    const next: [number, number, number, number] = [...points];
    next[index * 2] = Math.round(Math.max(0, Math.min(1, x)) * 1000) / 1000;
    next[index * 2 + 1] = Math.round(Math.max(0, Math.min(1, y)) * 1000) / 1000;
    setDraft(null);
    onChange(next);
  };
  const movePoint = (event: PointerEvent<SVGCircleElement>, index: number) => {
    if (dragging.current !== index || !svg.current) return;
    const bounds = svg.current.getBoundingClientRect();
    changePoint(index, ((event.clientX - bounds.left) * 360 / bounds.width - 32) / 312,
      (272 - (event.clientY - bounds.top) * 300 / bounds.height) / 256);
  };
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="dark max-h-[80dvh] overflow-y-auto border border-white/15 bg-[#272727] p-5 text-white sm:max-w-[420px]" onKeyDown={(event) => event.stopPropagation()}>
      <DialogTitle className="flex items-center gap-2 pr-7 text-sm leading-6">
        <Spline size={16} className="shrink-0" />
        {name} · {propertyLabel} · {Math.round(from.time * frameRate)}f → {Math.round(to.time * frameRate)}f
      </DialogTitle>
      <DialogDescription className="-mt-2 text-xs text-white/45">值 = 起点 + k(t) ×（终点 − 起点）</DialogDescription>
      <div className="flex items-center gap-3 rounded-lg bg-black/25 pl-3 text-xs text-white/50">
        <span>过渡</span>
        <Select value={custom ? "custom" : easing} onValueChange={(value) => {
          if (!value) return;
          setDraft(null);
          onChange(value === "custom" ? [...points] : value as CameraEasing);
        }}>
          <SelectTrigger aria-label="过渡曲线" className="h-10 min-w-0 flex-1 rounded-lg border-transparent bg-[#363636] px-3 text-sm text-white focus-visible:border-violet-400 focus-visible:ring-1 focus-visible:ring-violet-400">
            <SelectValue>{typeof easing === "string" ? CAMERA_EASING_PRESETS[easing].label : "自定义贝塞尔"}</SelectValue>
          </SelectTrigger>
          <SelectContent align="start" alignItemWithTrigger={false} sideOffset={6} className="dark rounded-xl bg-[#2c2c2c] p-1.5 text-white shadow-2xl ring-white/15">
            {Object.entries(CAMERA_EASING_PRESETS).map(([value, preset]) => <SelectItem key={value} value={value} className="rounded-lg py-2.5 pl-3 pr-9 text-sm focus:bg-white/10 focus:text-white data-highlighted:bg-white/10 data-selected:bg-white/8">{preset.label}</SelectItem>)}
            <SelectItem value="custom" className="rounded-lg py-2.5 pl-3 pr-9 text-sm focus:bg-white/10 focus:text-white data-highlighted:bg-white/10 data-selected:bg-white/8">自定义贝塞尔</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <svg ref={svg} viewBox="0 0 360 300" className="w-full touch-none select-none rounded-lg border border-white/8 bg-[#191919]" aria-label="变化曲线图">
        {[0, 0.25, 0.5, 0.75, 1].map((value) => <g key={value} stroke="white" strokeOpacity="0.06">
          <line x1={graphX(value)} y1="16" x2={graphX(value)} y2="272" />
          <line x1="32" y1={graphY(value)} x2="344" y2={graphY(value)} />
        </g>)}
        <g fill="#888" fontSize="9"><text x="4" y="21">1.00</text><text x="4" y="275">0.00</text><text x="32" y="292">0</text><text x="344" y="292" textAnchor="end">1 · 时间</text></g>
        <path d={path} fill="none" stroke="#eee" strokeWidth="2" />
        {!holding && [0, 1].map((index) => <g key={index}>
          <line x1={graphX(index)} y1={graphY(index)} x2={graphX(points[index * 2])} y2={graphY(points[index * 2 + 1])} stroke="#a78bfa" strokeOpacity="0.6" />
          <circle cx={graphX(points[index * 2])} cy={graphY(points[index * 2 + 1])} r="7" fill="#8b5cf6" stroke="#ddd" strokeWidth="1.5" className="cursor-grab outline-none focus-visible:stroke-white focus-visible:stroke-[3] active:cursor-grabbing"
            role="slider" tabIndex={0} aria-label={`贝塞尔控制点 ${index + 1}`} aria-valuemin={0} aria-valuemax={1} aria-valuenow={points[index * 2]} aria-valuetext={`x ${points[index * 2]}, y ${points[index * 2 + 1]}`}
            onPointerDown={(event) => { if (event.button !== 0) return; event.preventDefault(); event.currentTarget.focus(); dragging.current = index; event.currentTarget.setPointerCapture(event.pointerId); }}
            onPointerMove={(event) => movePoint(event, index)}
            onPointerUp={(event) => { dragging.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
            onPointerCancel={() => { dragging.current = null; }} onLostPointerCapture={() => { dragging.current = null; }}
            onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
              event.preventDefault();
              const step = event.shiftKey ? 0.1 : 0.01;
              changePoint(index, points[index * 2] + (event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0), points[index * 2 + 1] + (event.key === "ArrowDown" ? -step : event.key === "ArrowUp" ? step : 0));
            }} />
        </g>)}
        <g fill="#eee"><circle cx="32" cy="272" r="3" /><circle cx="344" cy="16" r="3" /></g>
      </svg>
      <label className="space-y-2 text-xs text-white/45">
        <span>贝塞尔控制点（x1, y1, x2, y2）</span>
        <input aria-label="贝塞尔控制点" aria-invalid={invalid} aria-describedby="camera-curve-hint" value={draft ?? points.join(", ")} disabled={holding} className="h-10 w-full rounded-lg border border-white/8 bg-black/30 px-3 font-mono text-sm text-white outline-none focus-visible:border-violet-400 disabled:opacity-30" onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          const next = text.trim().split(/[,，\s]+/).filter(Boolean).map(Number);
          if (isCameraEasing(next)) onChange(next);
        }} onBlur={() => { if (!invalid) setDraft(null); }} />
      </label>
      <p id="camera-curve-hint" className={`-mt-2 text-xs leading-5 ${invalid ? "text-red-300" : "text-white/35"}`} role={invalid ? "alert" : undefined}>{invalid ? "请输入四个 0–1 之间的数，用逗号分隔。" : holding ? "保持起点值，到下一关键帧时切换。" : "拖动控制点或用方向键微调；修改即时生效，随场景保存。"}</p>
    </DialogContent>
  </Dialog>;
}

"use client";

import { CharacterPanel } from "./character-panel";
import { ColorField, NumberField, NumericInput, Toggle } from "./controls";
import { getPropBaseDimensions } from "./scene-properties";
import type { CharacterProperty, StageObject, StagePoint } from "./types";

export function ObjectPanel({ object, currentTime, keyframeTime, baseDimensions, onTransform, onToggleKeyframe, onPatch }: {
  object: StageObject;
  currentTime: number;
  keyframeTime: number;
  baseDimensions?: StagePoint;
  onTransform: (property: CharacterProperty, value: StagePoint) => void;
  onToggleKeyframe: (property: CharacterProperty) => void;
  onPatch: (patch: Partial<StageObject>) => void;
}) {
  const dimensions = object.dimensions ?? baseDimensions ?? getPropBaseDimensions(object);
  return <div className="space-y-3">
    <fieldset disabled={object.locked} className="space-y-3 disabled:opacity-50">
      <section className="rounded-lg bg-white/[0.025] p-3">
        <h3 className="mb-2 text-xs text-white/65">模型尺寸</h3>
        <p className="mb-3 text-[10px] leading-4 text-white/35">调整模型本身的尺寸。尺寸动画请使用下方“缩放”。</p>
        <div className="space-y-2">{["宽度", "高度", "深度"].map((label, index) => <label key={label} className="flex h-9 items-center gap-2 rounded-md bg-white/[0.045] px-3 text-xs text-white/50">
          <span>{label}</span>
          <NumericInput label={`模型${label}`} value={Number(dimensions[index].toFixed(3))} min={0.01} max={1000} step={0.01} onChange={(value) => { const next = [...dimensions] as StagePoint; next[index] = value; onPatch({ dimensions: next }); }} className="ml-auto min-w-0 w-20 bg-transparent text-right text-white/75 outline-none" />
          <span className="text-white/30">m</span>
        </label>)}</div>
      </section>
      <div className="rounded-lg bg-white/[0.025] p-3">
        <ColorField label="颜色" value={object.color ?? "#ffffff"} onChange={(color) => onPatch({ color })} />
        <button type="button" disabled={!object.color} onClick={() => onPatch({ color: undefined })} className="mb-3 text-[11px] text-white/45 hover:text-white disabled:opacity-30">恢复原色</button>
        <NumberField label="不透明度" value={object.opacity ?? 100} min={0} max={100} step={1} suffix="%" onChange={(opacity) => onPatch({ opacity })} />
      </div>
    </fieldset>
    <Toggle label="显示对象" checked={object.visible !== false} onChange={(visible) => onPatch({ visible })} />
    <CharacterPanel object={object} currentTime={currentTime} keyframeTime={keyframeTime} onChange={onTransform} onToggleKeyframe={onToggleKeyframe} onAutoRotateChange={(pathAutoRotate) => onPatch({ pathAutoRotate })} />
  </div>;
}

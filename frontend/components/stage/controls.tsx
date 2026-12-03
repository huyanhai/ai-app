"use client";

import { ReactNode, useEffect, useRef, useState } from "react";
import { IconButton } from "@/components/ui/icon-button";

export function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex h-10 items-center justify-between text-xs text-white/55">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 rounded-full transition ${
          checked ? "bg-white" : "bg-white/15"
        }`}
      >
        <span
          className={`absolute top-0.5 size-4 rounded-full transition ${
            checked ? "left-[18px] bg-[#181818]" : "left-0.5 bg-white/70"
          }`}
        />
      </button>
    </div>
  );
}

export function NumericInput({
  label,
  value,
  onChange,
  step = 0.1,
  min = -999,
  max = 999,
  disabled = false,
  className = "",
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  className?: string;
}) {
  const drag = useRef<{ x: number; value: number; moved: boolean } | null>(
    null,
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const update = (next: number) =>
    onChange(Math.min(max, Math.max(min, Number(next.toFixed(2)))));
  return (
    <input
      aria-label={label}
      type="number"
      inputMode="decimal"
      value={draft ?? value}
      step={step}
      min={min}
      max={max}
      disabled={disabled}
      readOnly={!editing}
      onChange={(event) => {
        if (!editing) return;
        const text = event.target.value;
        setDraft(text);
        if (!text.trim()) return;
        const next = Number(text);
        if (Number.isFinite(next)) update(next);
      }}
      onBlur={() => {
        if (draft?.trim()) {
          const next = Number(draft);
          if (Number.isFinite(next)) update(next);
        }
        setDraft(null);
        setEditing(false);
      }}
      onPointerDown={(event) => {
        if (disabled || editing || event.button !== 0) return;
        event.preventDefault();
        drag.current = { x: event.clientX, value, moved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current || editing) return;
        const distance = event.clientX - drag.current.x;
        if (Math.abs(distance) < 2) return;
        drag.current.moved = true;
        setDraft(null);
        event.currentTarget.blur();
        update(drag.current.value + distance * step);
      }}
      onPointerUp={(event) => {
        const clicked = Boolean(drag.current && !drag.current.moved);
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
        if (clicked && !disabled) {
          setDraft(String(value));
          setEditing(true);
          event.currentTarget.focus();
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      className={`${editing ? "cursor-text" : "cursor-ew-resize select-none"} [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none disabled:cursor-not-allowed ${className}`}
    />
  );
}

export function NumberField({
  label,
  value,
  onChange,
  step = 0.1,
  min = -999,
  max = 999,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  const drag = useRef<{ x: number; value: number } | null>(null);
  return (
    <div className="flex h-8 items-center rounded-md bg-white/[0.045] px-2 text-xs hover:bg-white/[0.065]">
      <button
        type="button"
        aria-label={`${label}, drag horizontally to adjust`}
        className="shrink-0 cursor-ew-resize text-left text-white/45"
        onPointerDown={(event) => {
          drag.current = { x: event.clientX, value };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          const next =
            drag.current.value + (event.clientX - drag.current.x) * step;
          onChange(Math.min(max, Math.max(min, Number(next.toFixed(2)))));
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        {label}
      </button>
      <NumericInput
        label={label}
        value={value}
        step={step}
        min={min}
        max={max}
        onChange={onChange}
        className="ml-auto w-14 min-w-0 bg-transparent text-right text-white/75 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
      />
      {suffix && <span className="ml-1 text-white/35">{suffix}</span>}
    </div>
  );
}

export function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value.toUpperCase());
  useEffect(() => setDraft(value.toUpperCase()), [value]);
  return (
    <div className="flex h-8 items-center text-xs text-white/50">
      <span>{label}</span>
      <div className="ml-auto flex items-center gap-2">
        <label
          className="relative size-6 overflow-hidden rounded-md border border-white/10"
          style={{ background: value }}
        >
          <input
            aria-label={label}
            type="color"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
        <input
          aria-label={label}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            if (/^#[0-9a-fA-F]{6}$/.test(event.target.value))
              onChange(event.target.value);
          }}
          onBlur={() => setDraft(value.toUpperCase())}
          className="h-8 w-24 rounded-md bg-white/[0.045] px-2 text-white/70 outline-none focus:ring-1 focus:ring-white/20"
        />
      </div>
    </div>
  );
}

export function StageModal({
  title,
  children,
  onClose,
  className = "w-[420px]",
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-black/55 p-6"
      onMouseDown={onClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`max-h-[85vh] overflow-y-auto rounded-xl border border-white/10 bg-[#242424] p-5 shadow-2xl ${className}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-medium text-white">{title}</h2>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="text-lg text-white/45 hover:text-white"
          >
            ×
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

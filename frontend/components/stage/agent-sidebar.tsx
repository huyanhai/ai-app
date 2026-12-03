"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

const MIN_WIDTH = 320;
const MAX_WIDTH = 810;
const DEFAULT_WIDTH = 460;
const MIN_EDITOR_WIDTH = 640;

export function StageAgentSidebar({ children, inert, docked = true, timelineHeight = 300 }: { children: ReactNode; inert?: boolean; docked?: boolean; timelineHeight?: number }) {
  const sidebar = useRef<HTMLElement>(null);
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [maxWidth, setMaxWidth] = useState(MAX_WIDTH);
  const [stageCenter, setStageCenter] = useState<{ left: number; width: number } | null>(null);

  useEffect(() => {
    const workspace = sidebar.current?.parentElement;
    if (!workspace) return;
    const measure = () => {
      const max = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, workspace.clientWidth - MIN_EDITOR_WIDTH));
      setMaxWidth(max);
      setWidth((current) => Math.min(max, Math.max(MIN_WIDTH, current)));
      const editor = workspace.querySelector<HTMLElement>("[data-stage-editor]");
      const anchor = workspace.querySelector<HTMLElement>("[data-stage-agent-anchor]");
      if (editor && anchor) {
        const hostRect = workspace.getBoundingClientRect();
        const editorRect = editor.getBoundingClientRect();
        const anchorRect = anchor.getBoundingClientRect();
        setStageCenter({ left: editorRect.left - hostRect.left, width: anchorRect.right - editorRect.left });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    const editor = workspace.querySelector<HTMLElement>("[data-stage-editor]");
    const anchor = workspace.querySelector<HTMLElement>("[data-stage-agent-anchor]");
    if (editor) observer.observe(editor);
    if (anchor) observer.observe(anchor);
    return () => observer.disconnect();
  }, []);

  const resize = (value: number) => setWidth(Math.round(Math.max(MIN_WIDTH, Math.min(maxWidth, value))));
  const stop = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return <aside ref={sidebar} data-agent-drag-bounds={!docked ? "" : undefined} aria-label="导演台会话侧栏" inert={inert} style={docked ? { width, maxWidth: `max(${MIN_WIDTH}px, calc(100% - ${MIN_EDITOR_WIDTH}px))` } : { position: "absolute", inset: 0, pointerEvents: "none" }} className={docked ? "relative z-40 flex h-full min-h-0 shrink-0" : "absolute z-40 pointer-events-none"}>
    {docked && <div
      role="separator"
      aria-label="调整画布与会话宽度"
      aria-orientation="vertical"
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary || drag.current) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        resize(current.width + current.x - event.clientX);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        resize(event.key === "Home" ? MIN_WIDTH : event.key === "End" ? maxWidth : width + (event.key === "ArrowLeft" ? 16 : -16));
      }}
      className="absolute inset-y-0 -left-1 z-50 w-2 cursor-col-resize touch-none select-none outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-transparent hover:after:bg-white/40 focus-visible:after:bg-white/60"
    />}
    {docked ? children : <div style={{ position: "absolute", left: stageCenter?.left ?? 0, width: stageCenter?.width ?? "100%", top: 0, bottom: timelineHeight + 42 }} className="absolute z-40 flex items-end justify-center p-4 pointer-events-none">{children}</div>}
  </aside>;
}

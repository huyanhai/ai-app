"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { AgentModelDto } from "@/api/agent/type";
import type { AgentController } from "@/hooks/use-agent-controller";
import type { RefNode } from "@/lib/agent/selection-refs";
import { cn } from "@/lib/utils";
import { DOCK_WIDTH, useAgentSettings } from "@/store/agent-settings";
import { AgentComposer, type ComposerFeatures } from "./agent-composer";
import type { AgentEditorHandle, NodeOption } from "./agent-editor";
import { AgentEmpty, type AgentEmptyCopy } from "./agent-empty";
import { AgentHeader } from "./agent-header";
import { AgentLoading } from "./agent-loading";
import { ApprovalCard } from "./approval-card";
import type { ContextRef } from "./context-chips";
import { MessageList } from "./message-list";
import { RunStrip } from "./run-strip";
import { SteerTray } from "./steer-tray";
import { AgentToastHost } from "./toast";
import { toAttachmentsPayload, useAgentAttachments, type AttachmentUploader } from "./use-agent-attachments";
import { WatchStrip } from "./watch-strip";

const RESIZE_STEP = 16;
const clampPanelWidth = (width: number) => Math.round(Math.max(DOCK_WIDTH.min, Math.min(DOCK_WIDTH.max, window.innerWidth - 32, width)));
const stageDragBounds = (panel: HTMLDivElement | null) => {
  const parent = panel?.parentElement;
  return (typeof parent?.closest === "function" ? parent.closest("[data-agent-drag-bounds]") as HTMLElement | null : null) ?? parent;
};

function useWindowWidth() {
  const [width, setWidth] = useState(0);
  useEffect(() => { const update = () => setWidth(window.innerWidth); update(); window.addEventListener("resize", update); return () => window.removeEventListener("resize", update); }, []);
  return width;
}

export function AgentPanel({
  ctl,
  models,
  selection,
  nodes,
  refNodes,
  onClose,
  variant = "floating",
  label = "画布 Agent",
  emptyCopy,
  features,
  placeholder,
  contextRefs,
  onRemoveContextRef,
  closeShortcut,
  mascot,
  uploadAttachment,
  expanded = true,
  onExpandedChange,
  docked = false,
  onDockedChange,
}: {
  ctl: AgentController;
  models: AgentModelDto[];
  selection: readonly string[];
  nodes: NodeOption[];
  refNodes: RefNode[];
  onClose?: () => void;
  variant?: "floating" | "embedded" | "stage";
  label?: string;
  emptyCopy?: AgentEmptyCopy;
  features?: ComposerFeatures;
  placeholder?: string;
  contextRefs?: readonly ContextRef[];
  onRemoveContextRef?: (id: string) => void;
  closeShortcut?: string;
  mascot?: ReactNode;
  uploadAttachment?: AttachmentUploader;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  docked?: boolean;
  onDockedChange?: (docked: boolean) => void;
}) {
  const windowWidth = useWindowWidth();
  const mobile = windowWidth > 0 && windowWidth < 768;
  const reduce = useReducedMotion();
  const showThinking = useAgentSettings((state) => state.showThinking);
  const storedWidth = useAgentSettings((state) => state.dockWidth);
  const width = windowWidth ? clampPanelWidth(storedWidth) : DOCK_WIDTH.default;
  const embedded = variant === "embedded";
  const stage = variant === "stage";
  const compact = stage && !expanded && !docked;
  const [stageOffset, setStageOffset] = useState({ x: 0, y: 0 });
  const stageDrag = useRef<{ pointerId: number; x: number; y: number; startX: number; startY: number; minX: number; maxX: number; minY: number; maxY: number } | null>(null);
  const [text, setText] = useState("");
  const attachments = useAgentAttachments(uploadAttachment);
  const vision = (models.find((model) => model.key === ctl.modelKey) ?? models[0])?.vision ?? true;
  const editor = useRef<AgentEditorHandle>(null);
  const scope = useRef<HTMLDivElement>(null);
  const pendingId = ctl.pending?.id;

  useEffect(() => {
    if (stage && (ctl.activeRun || pendingId)) onExpandedChange?.(true);
  }, [stage, ctl.activeRun, pendingId, onExpandedChange]);

  useEffect(() => {
    const panel = scope.current;
    const host = stageDragBounds(panel);
    if (!stage || docked || compact || !panel || !host) return;
    const observer = new ResizeObserver(() => {
      const bounds = host.getBoundingClientRect();
      const rect = panel.getBoundingClientRect();
      const dx = Math.max(bounds.left - rect.left, Math.min(0, bounds.right - rect.right));
      const dy = Math.max(bounds.top - rect.top, Math.min(0, bounds.bottom - rect.bottom));
      if (dx || dy) setStageOffset((current) => ({ x: current.x + dx, y: current.y + dy }));
    });
    observer.observe(host);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [stage, docked, compact]);

  const stopStageDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (stageDrag.current?.pointerId !== event.pointerId) return;
    stageDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const dragHandlers = stage && !docked ? {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('button, a, input, textarea, [role="button"]')) return;
      const panel = scope.current;
      const host = stageDragBounds(panel);
      if (!panel || !host) return;
      const rect = panel.getBoundingClientRect();
      const bounds = host.getBoundingClientRect();
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      stageDrag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, startX: stageOffset.x, startY: stageOffset.y, minX: bounds.left - rect.left, maxX: bounds.right - rect.right, minY: bounds.top - rect.top, maxY: bounds.bottom - rect.bottom };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      const drag = stageDrag.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      setStageOffset({ x: drag.startX + Math.max(drag.minX, Math.min(drag.maxX, event.clientX - drag.x)), y: drag.startY + Math.max(drag.minY, Math.min(drag.maxY, event.clientY - drag.y)) });
    },
    onPointerUp: stopStageDrag,
    onPointerCancel: stopStageDrag,
    onLostPointerCapture: stopStageDrag,
  } : undefined;

  const send = async (message: string) => {
    if (stage) onExpandedChange?.(true);
    const ok = await ctl.send(message, toAttachmentsPayload(attachments.items));
    if (ok) { editor.current?.clear(); attachments.clear(); }
    return ok;
  };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "Escape" || !ctl.busy || ctl.pending || text.trim()) return;
    if (!scope.current?.contains(event.target as Node)) return;
    event.preventDefault();
    void ctl.stop();
  };
  const loading = ctl.opening || ctl.openFailed;
  const empty = ctl.timeline.length === 0 && !ctl.busy && !loading;
  const steerQueue = ctl.timeline.flatMap((item) => item.type === "user" && item.queued === "waiting" ? [{ key: item.key, text: item.text, images: item.attachments.length }] : []);
  const enter = reduce ? { opacity: 0 } : mobile ? { opacity: 0, y: 24 } : { opacity: 0, y: 8 };
  const exit = reduce ? { opacity: 0 } : mobile ? { opacity: 0, y: 24 } : { opacity: 0, y: 8 };

  const body = <>
    <div className={cn("flex min-h-0 flex-1 flex-col", compact && "hidden")}>
      <AgentHeader ctl={ctl} title={ctl.session?.title ?? "新对话"} onClose={onClose} closeShortcut={closeShortcut} stage={stage} docked={docked} onToggleDocked={stage && onDockedChange ? () => onDockedChange(!docked) : undefined} dragHandlers={dragHandlers} />
      {loading ? <AgentLoading failed={ctl.openFailed} onRetry={ctl.reload} /> : empty ? <AgentEmpty copy={emptyCopy} onStarter={(starter) => { editor.current?.setText(starter); editor.current?.focus(); }} /> : <MessageList key={ctl.session?.id ?? "new"} ctl={ctl} showThinking={showThinking} nodes={nodes} refNodes={refNodes} onScrolled={() => {}} active={!compact} />}
      {ctl.watch && <WatchStrip summary={ctl.watch} onCancel={() => void ctl.cancelWatch()} />}
    </div>
    <div className={cn("relative shrink-0", compact ? "p-2.5" : "p-3", mascot && "mt-9")}>
      {mascot && <div aria-hidden className="pointer-events-none absolute bottom-full right-5 h-11 [clip-path:inset(-48px_-24px_0_-24px)]">{mascot}</div>}
      <div className={cn("rounded-[22px]", compact ? "px-1 py-0.5" : "border border-white/10 bg-[#101010] p-3 shadow-[0_-12px_40px_rgba(0,0,0,0.12)]")}>
        <div className={cn(compact && "hidden")}>
          <AnimatePresence initial={false}>{ctl.strip && <RunStrip key={ctl.strip.runId} strip={ctl.strip} onHide={ctl.hidePlan} />}</AnimatePresence>
          <SteerTray items={steerQueue} />
        </div>
        {ctl.pending && !compact && <div className="agent-scroll max-h-[min(45dvh,320px)] overflow-y-auto"><ApprovalCard key={ctl.pending.id} approval={ctl.pending} ctl={ctl} /></div>}
        <div className={cn(ctl.pending && !compact && "hidden")}>
          <AgentComposer compact={compact} text={text} onTextChange={setText} onSend={(message) => void send(message)} onRetry={() => { if (stage) onExpandedChange?.(true); if (ctl.retryableRunId) void ctl.retry(ctl.retryableRunId); }} retryAvailable={Boolean(ctl.retryableRunId)} onStop={() => void ctl.stop()} busy={ctl.busy} sending={ctl.sending} models={models} modelKey={ctl.modelKey} context={ctl.context} selection={selection} refNodes={refNodes} editorRef={editor} nodes={nodes} attachments={attachments} vision={vision} features={features} placeholder={placeholder} contextRefs={contextRefs} onRemoveContextRef={onRemoveContextRef} />
        </div>
      </div>
    </div>
    <AgentToastHost />
  </>;

  if (stage) return <div
    ref={scope}
    role="region"
    aria-label={label}
    data-agent-layout={docked ? "docked" : compact ? "compact" : "expanded"}
    onKeyDown={onKeyDown}
    onFocusCapture={(event) => {
      if (compact && (event.target as HTMLElement).closest('[contenteditable="true"]')) onExpandedChange?.(true);
    }}
    style={{ width: docked ? "100%" : 460, height: docked ? "100%" : compact ? undefined : "min(560px, 100%)", transform: docked || compact ? undefined : `translate(${stageOffset.x}px, ${stageOffset.y}px)` }}
    className={cn("agent-dark @container pointer-events-auto relative flex max-h-full min-h-0 max-w-full flex-col bg-[#191919] text-white select-text", docked ? "overflow-hidden border-l border-white/10" : "rounded-[24px] border border-white/10 shadow-[0_16px_64px_rgba(0,0,0,0.35)]")}
  >{body}</div>;

  if (embedded) return <div ref={scope} role="region" aria-label={label} onKeyDown={onKeyDown} className="agent-dark @container relative flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-white/10 bg-[#171717] text-white">{body}</div>;

  return <motion.div
    ref={scope}
    role="dialog"
    aria-modal="false"
    aria-label={label}
    onKeyDown={onKeyDown}
    initial={enter}
    animate={{ opacity: 1, y: 0 }}
    exit={exit}
    transition={{ duration: 0.18, ease: "easeOut" }}
    style={mobile ? undefined : { width, maxWidth: "calc(100% - 2rem)" }}
    className={cn("agent-dark nodrag nopan @container pointer-events-auto z-30 flex flex-col overflow-hidden border border-white/10 bg-[#171717] text-white shadow-[0_24px_80px_rgba(0,0,0,0.55)]", mobile ? "fixed inset-x-2 bottom-2 h-[82%] rounded-t-[28px]" : "absolute bottom-4 right-4 h-[calc(100%-2rem)] rounded-[28px]")}
  >
    {!mobile && <PanelResizer width={width} onChange={(next) => useAgentSettings.getState().patch({ dockWidth: next })} />}
    {body}
  </motion.div>;
}

function PanelResizer({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  return <div
    role="separator"
    aria-label="调整会话面板宽度"
    aria-orientation="vertical"
    aria-valuemin={DOCK_WIDTH.min}
    aria-valuemax={DOCK_WIDTH.max}
    aria-valuenow={width}
    tabIndex={0}
    onPointerDown={(event) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
    }}
    onPointerMove={(event) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      onChange(clampPanelWidth(current.startWidth + current.startX - event.clientX));
    }}
    onPointerUp={(event) => { if (drag.current?.pointerId === event.pointerId) drag.current = null; }}
    onPointerCancel={() => { drag.current = null; }}
    onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "ArrowLeft") { event.preventDefault(); onChange(clampPanelWidth(width + RESIZE_STEP)); }
      if (event.key === "ArrowRight") { event.preventDefault(); onChange(clampPanelWidth(width - RESIZE_STEP)); }
    }}
    className="absolute inset-y-0 left-0 z-40 w-2 cursor-ew-resize touch-none border-l border-transparent outline-none transition-colors hover:border-white/50 focus-visible:border-white/60"
  />;
}

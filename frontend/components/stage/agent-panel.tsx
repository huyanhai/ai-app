"use client";

import Link from "next/link";
import { type Ref, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Camera, Clapperboard, Sun, X } from "lucide-react";
import { AgentPanel } from "@/components/agent/agent-panel";
import { useAgentController, useAgentModels } from "@/hooks/use-agent-controller";
import { toast } from "@/lib/agent/toast";
import { startAgentCanvasEvents } from "@/lib/agent/websocket";
import { ACTIVE_RUN_STATUSES } from "@/lib/agent/session-state";
import { displayUserMessage } from "@/lib/agent/message-display";
import { agentSessionScope, useAgentStore } from "@/store/agent";

export type StageAgentPanelHandle = { stop: () => Promise<boolean> };

type StageAgentPanelProps = {
  canvasId: string;
  nodeId: string;
  beforeSend: () => Promise<void>;
  onSceneChanged: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onRunActiveChange?: (active: boolean) => void;
  onStoppingChange?: (stopping: boolean) => void;
  controlRef?: Ref<StageAgentPanelHandle>;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  docked?: boolean;
  onDockedChange?: (docked: boolean) => void;
  onClose?: () => void;
};

export function StageAgentPanel({ canvasId, nodeId, beforeSend, onSceneChanged, onBusyChange, onRunActiveChange, onStoppingChange, controlRef, expanded = true, onExpandedChange, docked = false, onDockedChange, onClose }: StageAgentPanelProps) {
  const models = useAgentModels();
  const controller = useAgentController({
    canvasId,
    stageNodeId: nodeId,
    models: models ?? [],
  });
  const [locked, setLocked] = useState(controller.busy);
  const [preparing, setPreparing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const [stopping, setStopping] = useState(false);
  const working = useRef(false);
  const stopRequested = useRef(false);
  const pendingAction = useRef<Promise<unknown> | null>(null);
  const stopOperation = useRef<Promise<boolean> | null>(null);
  const pendingStops = useRef(new Set<string>());
  const previousRun = useRef<string | null>(null);
  const refreshQueue = useRef<Promise<void>>(Promise.resolve());
  const status = controller.activeRun ? controller.state.runs[controller.activeRun]?.status : undefined;
  const waiting = status === "waiting_input" || status === "waiting_approval";
  const latestRun = useRef({ busy: controller.busy, waiting });
  latestRun.current = { busy: controller.busy, waiting };
  const callbacks = useRef({ beforeSend, onSceneChanged, onBusyChange, onRunActiveChange });
  callbacks.current = { beforeSend, onSceneChanged, onBusyChange, onRunActiveChange };

  useEffect(() => startAgentCanvasEvents(canvasId), [canvasId]);
  useEffect(() => { onBusyChange?.(locked); }, [locked, onBusyChange]);
  useEffect(() => { onStoppingChange?.(stopping); }, [stopping, onStoppingChange]);
  useEffect(() => { onRunActiveChange?.(controller.busy || locked); }, [controller.busy, locked, onRunActiveChange]);
  useEffect(() => () => { callbacks.current.onBusyChange?.(false); callbacks.current.onRunActiveChange?.(false); }, []);

  const activeRuns = useCallback(() => {
    const store = useAgentStore.getState();
    return (store.sessionsByScope[agentSessionScope(canvasId, nodeId)] ?? []).flatMap((session) =>
      Object.entries(store.sessions[session.id]?.runs ?? {}).flatMap(([id, run]) =>
        ACTIVE_RUN_STATUSES.includes(run.status) ? [{ id, status: run.status }] : []));
  }, [canvasId, nodeId]);

  const refreshScene = useCallback(async () => {
    working.current = true;
    setLocked(true);
    setRefreshing(true);
    setRefreshError(false);
    // Serialize reads so an older response cannot replace a later scene after editing resumes.
    const operation = refreshQueue.current.then(() => callbacks.current.onSceneChanged());
    const settled = operation.catch(() => undefined);
    refreshQueue.current = settled;
    try {
      await operation;
      if (refreshQueue.current !== settled) return false;
      setLocked(stopRequested.current || activeRuns().some((run) => run.status !== "waiting_input" && run.status !== "waiting_approval"));
      return true;
    } catch (error) {
      if (refreshQueue.current !== settled) return false;
      setRefreshError(true);
      toast.error(error instanceof Error ? error.message : "场景刷新失败，请重试");
      return false;
    } finally {
      if (refreshQueue.current === settled) {
        working.current = false;
        setRefreshing(false);
      }
    }
  }, [activeRuns]);

  useEffect(() => {
    if (stopRequested.current || stopOperation.current) return;
    if (controller.activeRun && !waiting) {
      previousRun.current = controller.activeRun;
      setLocked(true);
      return;
    }
    if (!controller.activeRun && !previousRun.current) return;
    previousRun.current = null;
    void refreshScene();
  }, [controller.activeRun, waiting, refreshScene]);

  const prepare = async () => {
    working.current = true;
    setPreparing(true);
    setLocked(true);
    // Paused runs yield the scene to the user; save their edits before the Agent resumes.
    if (!controller.busy || waiting) await callbacks.current.beforeSend();
    previousRun.current = controller.activeRun;
  };
  const releaseIfPaused = () => {
    if (!stopRequested.current && (!latestRun.current.busy || latestRun.current.waiting)) {
      previousRun.current = null;
      setLocked(false);
    }
  };
  const reportFailure = (error: unknown) => {
    toast.error(error instanceof Error ? error.message : "场景保存失败，请重试");
    releaseIfPaused();
  };
  const finishPreparing = () => { working.current = false; setPreparing(false); };
  const perform = async <T,>(action: () => Promise<T>, fallback: T): Promise<T> => {
    if (working.current || refreshError || stopRequested.current || stopOperation.current) return fallback;
    const operation = (async () => {
      try {
        await prepare();
        // A takeover requested while saving must not launch or resume the Agent afterward.
        return stopRequested.current ? fallback : await action();
      } catch (error) {
        reportFailure(error);
        return fallback;
      } finally { finishPreparing(); }
    })();
    pendingAction.current = operation;
    try { return await operation; }
    finally { if (pendingAction.current === operation) pendingAction.current = null; }
  };
  const stop = (): Promise<boolean> => {
    if (stopOperation.current) return stopOperation.current;
    stopRequested.current = true;
    setLocked(true);
    setStopping(true);
    const action = pendingAction.current;
    let needsRefresh = previousRun.current !== null || refreshing || refreshError;
    const operation = (async () => {
      try {
        // Run creation may already be in flight; wait for its id before canceling it.
        await action;
        const runs = activeRuns();
        needsRefresh ||= runs.some((run) => run.status !== "waiting_input" && run.status !== "waiting_approval") || (action !== null && runs.length > 0);
        for (const run of runs) pendingStops.current.add(run.id);
        // Keep ids after a failed response: the server may already be terminal but still draining writes.
        for (const id of pendingStops.current) {
          if (!await controller.stop(id)) return false;
          pendingStops.current.delete(id);
        }
        if (activeRuns().length > 0) {
          toast.error("Agent 尚未停止，请重试退出");
          return false;
        }
        previousRun.current = null;
        stopRequested.current = false;
        if (needsRefresh) return await refreshScene();
        setLocked(false);
        return true;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "退出 AI 控制失败，请重试");
        return false;
      } finally {
        stopOperation.current = null;
        setStopping(false);
      }
    })();
    stopOperation.current = operation;
    return operation;
  };
  useImperativeHandle(controlRef, () => ({ stop }));
  const runIsActive = (runId: string) => Object.values(useAgentStore.getState().sessions).some((session) => {
    const status = session.runs[runId]?.status;
    return status !== undefined && ACTIVE_RUN_STATUSES.includes(status);
  });
  const canSwitchSession = () => {
    if (!locked && !controller.busy) return true;
    toast.error("请先停止 Agent，待场景刷新完成后切换会话");
    return false;
  };
  const ctl = {
    ...controller,
    timeline: controller.timeline.map((item) => item.type === "user" ? { ...item, text: displayUserMessage(item.text) } : item),
    busy: controller.busy || locked,
    sending: controller.sending || preparing || refreshing || stopping,
    stop,
    send: (...args: Parameters<typeof controller.send>) => perform(async () => {
      const sent = await controller.send(...args);
      if (!sent) releaseIfPaused();
      return sent;
    }, false),
    retry: (runId: string) => perform(async () => {
      await controller.retry(runId);
      if (!runIsActive(runId) && !stopRequested.current) setLocked(false);
    }, undefined),
    resume: (runId: string) => perform(async () => {
      await controller.resume(runId);
      if (!runIsActive(runId) && !stopRequested.current) setLocked(false);
    }, undefined),
    decide: (...args: Parameters<typeof controller.decide>) => perform(async () => {
      const result = await controller.decide(...args);
      if (result !== "ok") releaseIfPaused();
      return result;
    }, "failed" as const),
    undo: async () => {
      toast.error("导演台修改请从修订历史中恢复");
      return null;
    },
    openSession: (...args: Parameters<typeof controller.openSession>) => { if (canSwitchSession()) controller.openSession(...args); },
    newSession: () => { if (canSwitchSession()) controller.newSession(); },
    remove: async (...args: Parameters<typeof controller.remove>) => { if (canSwitchSession()) await controller.remove(...args); },
  };
  const close = () => {
    // Collapsing only changes presentation; the controller stays mounted and keeps its revision lock.
    onClose?.();
  };

  if (models?.length === 0 && !expanded) return <aside aria-label="导演台 Agent" className="pointer-events-auto flex min-h-16 w-[460px] max-w-full items-center gap-3 rounded-[24px] border border-white/10 bg-[#191919] px-5 text-xs text-white/50 shadow-2xl"><Clapperboard size={18} className="shrink-0" /><span className="min-w-0 flex-1">配置文本模型，开启 3D Agent</span><Link href="/settings/models" target="_blank" rel="noreferrer" className="shrink-0 rounded-lg bg-white/10 px-3 py-2 text-white/80 hover:bg-white/15">配置模型</Link></aside>;

  if (models?.length === 0) return <aside aria-label="导演台 Agent" className={`pointer-events-auto flex max-h-full min-h-0 max-w-full flex-col border border-white/10 bg-[#191919] p-5 text-white ${docked ? "h-full w-full" : "w-[460px] rounded-[24px] shadow-2xl"}`}>
    <div className="flex items-center justify-between"><h2 className="text-sm font-medium">导演台 Agent</h2>{onClose && <button type="button" onClick={close} aria-label="关闭导演台 Agent" className="rounded-lg p-1.5 hover:bg-white/10"><X size={16} /></button>}</div>
    <div className="m-auto flex flex-col items-center gap-3 text-center"><Clapperboard size={28} className="text-white/50" /><p className="text-sm">先配置一个可用的文本模型</p><p className="text-xs leading-5 text-white/50">配置后即可用自然语言调整布景、角色、灯光和机位。</p><Link href="/settings/models" target="_blank" rel="noreferrer" className="rounded-xl bg-white px-4 py-2 text-xs font-medium text-black">打开模型配置</Link></div>
  </aside>;

  return <>
    <AgentPanel variant="stage" expanded={expanded} onExpandedChange={onExpandedChange} docked={docked} onDockedChange={onDockedChange} ctl={ctl} models={models ?? []} selection={[]} nodes={[]} refNodes={[]} onClose={onClose ? close : undefined} label="导演台 Agent" placeholder="描述场景、角色走位和运镜，Agent 帮你搭建" features={{ mentions: false, models: false, skills: false }} emptyCopy={{ title: "一起搭建你的场景", subtitle: "描述场景、角色走位和运镜，Agent 帮你完成。", starters: [{ icon: Clapperboard, text: "放入两个人物，面对面站立，中间放一张桌子" }, { icon: Camera, text: "把当前机位改成低角度近景，突出画面主体" }, { icon: Sun, text: "把场景调整成暖色主光、冷色轮廓光的电影灯光" }], hint: null }} />
      {refreshError && <div role="alert" className="pointer-events-auto absolute bottom-44 right-8 z-50 flex max-w-80 items-center gap-3 rounded-xl border border-amber-300/30 bg-[#282116] p-3 text-xs text-amber-100"><span>场景更新尚未加载，编辑已暂停。</span><button type="button" disabled={refreshing} onClick={() => void refreshScene()} className="shrink-0 rounded-lg bg-white/10 px-3 py-2 disabled:opacity-50">{refreshing ? "刷新中…" : "重新加载"}</button></div>}
  </>;
}

export default StageAgentPanel;

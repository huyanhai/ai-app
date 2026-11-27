"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Clapperboard, Sun, X } from "lucide-react";
import { AgentPanel } from "@/components/agent/agent-panel";
import { useAgentController, useAgentModels } from "@/hooks/use-agent-controller";
import { toast } from "@/lib/agent/toast";
import { startAgentCanvasEvents } from "@/lib/agent/websocket";
import { ACTIVE_RUN_STATUSES } from "@/lib/agent/session-state";
import { useAgentStore } from "@/store/agent";

type StageAgentPanelProps = {
  canvasId: string;
  nodeId: string;
  beforeSend: () => Promise<void>;
  onSceneChanged: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onClose: () => void;
};

export function StageAgentPanel({ canvasId, nodeId, beforeSend, onSceneChanged, onBusyChange, onClose }: StageAgentPanelProps) {
  const models = useAgentModels();
  const controller = useAgentController({ canvasId, models: models ?? [] });
  const [locked, setLocked] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const working = useRef(false);
  const previousRun = useRef<string | null>(null);
  const callbacks = useRef({ beforeSend, onSceneChanged, onBusyChange });
  callbacks.current = { beforeSend, onSceneChanged, onBusyChange };

  useEffect(() => startAgentCanvasEvents(canvasId), [canvasId]);
  useEffect(() => { onBusyChange?.(locked); }, [locked, onBusyChange]);
  useEffect(() => () => { callbacks.current.onBusyChange?.(false); }, []);

  const refreshScene = useCallback(async () => {
    working.current = true;
    setRefreshing(true);
    setRefreshError(false);
    try {
      await callbacks.current.onSceneChanged();
      setLocked(false);
    } catch (error) {
      setRefreshError(true);
      toast.error(error instanceof Error ? error.message : "场景刷新失败，请重试");
    } finally {
      working.current = false;
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (controller.activeRun) {
      previousRun.current = controller.activeRun;
      setLocked(true);
      return;
    }
    if (!previousRun.current) return;
    previousRun.current = null;
    void refreshScene();
  }, [controller.activeRun, refreshScene]);

  const prepare = async () => {
    working.current = true;
    setPreparing(true);
    setLocked(true);
    // A running Agent owns the saved revision; an interjection must not re-save the stale local scene.
    if (!controller.busy) await callbacks.current.beforeSend();
  };
  const reportFailure = (error: unknown) => {
    toast.error(error instanceof Error ? error.message : "场景保存失败，请重试");
    if (!controller.busy) setLocked(false);
  };
  const finishPreparing = () => { working.current = false; setPreparing(false); };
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
    busy: controller.busy || locked,
    sending: controller.sending || preparing || refreshing,
    send: async (...args: Parameters<typeof controller.send>) => {
      if (working.current || refreshError) return false;
      try {
        await prepare();
        const [message, attachments] = args;
        const sent = await controller.send(`${message}\n\n@[导演台](node:${nodeId})\n当前任务范围：编辑该三维导演台，保留未涉及的场景内容。`, attachments);
        if (!sent && !controller.busy) setLocked(false);
        return sent;
      } catch (error) {
        reportFailure(error);
        return false;
      } finally { finishPreparing(); }
    },
    retry: async (runId: string) => {
      if (working.current || refreshError) return;
      try { await prepare(); await controller.retry(runId); if (!runIsActive(runId)) setLocked(false); }
      catch (error) { reportFailure(error); }
      finally { finishPreparing(); }
    },
    resume: async (runId: string) => {
      if (working.current || refreshError) return;
      try { await prepare(); await controller.resume(runId); if (!runIsActive(runId)) setLocked(false); }
      catch (error) { reportFailure(error); }
      finally { finishPreparing(); }
    },
    undo: async () => {
      toast.error("导演台修改请从修订历史中恢复");
      return null;
    },
    openSession: (...args: Parameters<typeof controller.openSession>) => { if (canSwitchSession()) controller.openSession(...args); },
    newSession: () => { if (canSwitchSession()) controller.newSession(); },
    remove: async (...args: Parameters<typeof controller.remove>) => { if (canSwitchSession()) await controller.remove(...args); },
  };
  const close = () => {
    if (locked || controller.busy) { toast.error("请先停止 Agent，待场景刷新完成后关闭"); return; }
    onClose();
  };

  if (models?.length === 0) return <aside aria-label="导演台 Agent" className="flex h-full min-h-0 w-full flex-col bg-[#171717] p-5 text-white">
    <div className="flex items-center justify-between"><h2 className="text-sm font-medium">导演台 Agent</h2><button type="button" onClick={close} aria-label="关闭导演台 Agent" className="rounded-lg p-1.5 hover:bg-white/10"><X size={16} /></button></div>
    <div className="m-auto flex flex-col items-center gap-3 text-center"><Clapperboard size={28} className="text-white/50" /><p className="text-sm">先配置一个可用的文本模型</p><p className="text-xs leading-5 text-white/50">配置后即可用自然语言调整布景、角色、灯光和机位。</p><Link href="/settings/models" target="_blank" rel="noreferrer" className="rounded-xl bg-white px-4 py-2 text-xs font-medium text-black">打开模型配置</Link></div>
  </aside>;

  return <>
    <AgentPanel variant="embedded" ctl={ctl} models={models ?? []} selection={[]} nodes={[]} refNodes={[]} onClose={close} label="导演台 Agent" placeholder="描述你要的场景、角色动作或镜头…" features={{ mentions: false, skills: false }} emptyCopy={{ title: "把想法变成三维场景", subtitle: "Agent 会读取当前导演台，直接调整场景、灯光、角色和机位。", starters: [{ icon: Clapperboard, text: "放入两个人物，面对面站立，中间放一张桌子" }, { icon: Camera, text: "把当前机位改成低角度近景，突出画面主体" }, { icon: Sun, text: "把场景调整成暖色主光、冷色轮廓光的电影灯光" }], hint: null }} />
    {refreshError && <div role="alert" className="absolute bottom-44 right-8 z-50 flex max-w-80 items-center gap-3 rounded-xl border border-amber-300/30 bg-[#282116] p-3 text-xs text-amber-100"><span>场景更新尚未加载，编辑已暂停。</span><button type="button" disabled={refreshing} onClick={() => void refreshScene()} className="shrink-0 rounded-lg bg-white/10 px-3 py-2 disabled:opacity-50">{refreshing ? "刷新中…" : "重新加载"}</button></div>}
  </>;
}

export default StageAgentPanel;

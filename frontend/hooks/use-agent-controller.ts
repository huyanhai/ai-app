import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  cancelAgentRun,
  createAdminAssistantSession,
  createAgentSession,
  decideAgentApproval,
  deleteAgentSession,
  getAgentModels,
  interjectAgentRun,
  renameAgentSession,
  retryAgentRun,
  resumeAgentRun,
  startAgentRun,
  undoAgentRun,
} from "@/api/agent";
import type {
  AdminPageContext,
  AgentAttachmentReq,
  AgentMode,
  AgentModelDto,
  AgentSessionDto,
  DecideAgentApprovalReq,
  SetAgentFeedbackReq,
} from "@/api/agent/type";
import { useModelStore } from "@/store/model-store";
import { useAgentSettings } from "@/store/agent-settings";
import { ADMIN_SESSION_SCOPE, agentSessionScope, useAgentStore } from "@/store/agent";
import { visibleSessions } from "@/lib/agent/drama";
import { activeRunId, emptySession } from "@/lib/agent/session-state";
import { buildRunStrip, buildStatusLine, buildTimelineBase, withTimelineStream } from "@/lib/agent/timeline";
import { activeWatches, ensureNotificationPermission, summarizeWatches } from "@/lib/agent/watch";
import { AgentApiError } from "@/lib/agent/http";
import { toast } from "@/lib/agent/toast";

const reportError = (error: unknown) => {
  toast.error(error instanceof Error ? error.message : "Agent 请求失败，请稍后重试");
};

/** 没有会话时共用的空数组，免得每次渲染都是新引用 */
const NO_SESSIONS: AgentSessionDto[] = [];

/** 输入框不再提供任务模式切换：画布按全能创作运行（后端的另外几种模式和接口保留）；短剧助手传 drama */
const DEFAULT_MODE: AgentMode = "all";

/** 可用的 Agent 模型：打开浮窗时拉一次；没有已发布的模型时入口按钮变淡 */
export function useAgentModels() {
  const [models, setModels] = useState<AgentModelDto[] | null>(null);
  const configuredModels = useModelStore((s) => s.models);
  useEffect(() => {
    let active = true;
    const load = () => {
      void getAgentModels()
        .then((list) => active && setModels(list))
        .catch((error) => {
          if (active) setModels((current) => current ?? []);
          reportError(error);
        });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") load();
    };
    load();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [configuredModels]);
  return models;
}

/**
 * 画布 Agent 浮窗的全部状态和动作：会话列表与当前会话、发送 / 停止 / 插话、审批决定、撤销本轮、继续。
 * 数据都来自 agent store 的 HTTP 事件回放；这里只管「现在看哪个会话」和调用接口。
 * 接口失败的提示由全局请求拦截器弹出，这里只恢复状态。
 * 同一个控制器也驱动短剧助手：传 mode: "drama"，会话建在短剧画布上，只列 drama 会话，不带视口。
 * 还驱动后台助手：传 mode: "admin" 和 canvasId: ADMIN_SESSION_SCOPE，会话列表 / 新建走 /admin/assistant/sessions，
 * 不带视口，发起运行时带上 pageContext。
 */
export function useAgentController({
  canvasId,
  models,
  getViewport,
  mode = DEFAULT_MODE,
  pageContext,
  stageNodeId,
}: {
  canvasId: string;
  models: AgentModelDto[];
  /** 当前视口；没有画布视口的入口（短剧助手）不传 */
  getViewport?: () => { x: number; y: number; zoom: number };
  /** 会话与运行的任务模式，默认全能创作 */
  mode?: AgentMode;
  /** 后台助手（mode 为 admin）：发起运行时带上的页面上下文，没有为 undefined；其他入口忽略 */
  pageContext?: AdminPageContext;
  /** 导演台节点作用域；主画布和不同导演台的对话完全隔离 */
  stageNodeId?: string;
}) {
  const admin = mode === "admin" && canvasId === ADMIN_SESSION_SCOPE;
  const settings = useAgentSettings();
  const sessionScope = agentSessionScope(canvasId, stageNodeId);
  const allSessions = useAgentStore((s) => s.sessionsByScope[sessionScope]) ?? NO_SESSIONS;
  const sessions = useMemo(() => visibleSessions(allSessions, mode), [allSessions, mode]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  /** 用户点 ✕ 隐藏了计划的那几轮运行 */
  const [hiddenPlans, setHiddenPlans] = useState<ReadonlySet<string>>(new Set());
  /** 已经撤销过的运行（撤销在服务端只能做一次） */
  const [undone, setUndone] = useState<ReadonlySet<string>>(new Set());
  const session = sessions.find((s) => s.id === sessionId) ?? null;
  // 作用域切换时，重置 effect 可能还未执行；此时不展示上一作用域的历史、运行和审批状态。
  const state =
    useAgentStore((s) => (session ? s.sessions[session.id] : undefined)) ?? emptySession();
  const sendingRef = useRef(false);
  /** 本机发起的运行带的页面上下文（运行 id → 上下文）：事件里没带 page_context 时，消息下面的引用靠它 */
  const [sentContexts, setSentContexts] = useState<Record<string, AdminPageContext>>({});
  /** 画布上的会话列表拿到了（成功或失败都算）：之前正文区不该闪出「空会话」 */
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const listLoaded = loadedScope === sessionScope;

  const modelKey = models.some((m) => m.key === settings.modelKey)
    ? settings.modelKey
    : (models[0]?.key ?? "");

  /** 切到一个会话：先放上去，再取最新一页聊天记录（加载过的不重复取）；更早的往上翻时再取 */
  const openSession = useCallback(
    (target: AgentSessionDto | null) => {
      if (
        target &&
        (target.canvas_id !== canvasId ||
          (target.stage_node_id ?? null) !== (stageNodeId ?? null))
      )
        return;
      setSessionId(target?.id ?? null);
      if (target) {
        const loading = useAgentStore.getState().loadLatest(target.id);
        // 后台助手没有生成任务，不需要拉后台等待
        void (admin
          ? loading
          : loading.then(() => useAgentStore.getState().loadWatches(target.id)));
      }
    },
    [admin, canvasId, stageNodeId],
  );

  // 作用域切换时先清掉旧会话，避免异步列表加载期间短暂显示或操作另一块导演台的运行。
  useEffect(() => {
    setSessionId(null);
    setLoadedScope(null);
  }, [sessionScope]);

  // 打开画布：拉会话列表，默认接着最近的一个
  useEffect(() => {
    let active = true;
    const store = useAgentStore.getState();
    void (admin ? store.loadAdminSessions() : store.loadSessions(canvasId, stageNodeId))
      .then((list) => {
        if (!active) return;
        setLoadedScope(sessionScope);
        openSession(visibleSessions(list, mode)[0] ?? null);
      })
      .catch((error) => {
        if (active) setLoadedScope(sessionScope);
        reportError(error);
      });
    return () => {
      active = false;
    };
  }, [admin, canvasId, mode, openSession, sessionScope, stageNodeId]);

  /** 正在打开：会话列表或这个会话最近一页聊天记录还在加载（新建的会话没有历史，不算） */
  const opening =
    !listLoaded || (sessionId !== null && !state.historyReady && state.loading === "latest");
  /** 最近一页聊天记录加载失败，等用户点重试 */
  const openFailed = sessionId !== null && !state.historyReady && state.loadError;
  /** 重试加载聊天记录：最近一页没加载出来就重取最近一页，否则重取更早的一页 */
  const reload = useCallback(() => {
    if (!sessionId) return;
    const store = useAgentStore.getState();
    void (store.sessions[sessionId]?.historyReady
      ? store.loadOlder(sessionId)
      : store.loadLatest(sessionId));
  }, [sessionId]);
  /** 往上翻：取更早的一页 */
  const loadOlder = useCallback(() => {
    if (sessionId) void useAgentStore.getState().loadOlder(sessionId);
  }, [sessionId]);

  const activeRun = useMemo(() => activeRunId(state), [state.runs]);
  const retryableRunId = useMemo(() => {
    const lastUser = state.events.findLast(
      (event) => event.type === "message.user" && event.data.steer !== true && !!event.run_id,
    );
    const runId = lastUser?.run_id;
    return runId && ["failed", "timeout"].includes(state.runs[runId]?.status ?? "")
      ? runId
      : null;
  }, [state.events, state.runs]);
  const timelineBase = useMemo(
    () => buildTimelineBase(state, sentContexts),
    [state.events, state.optimisticUsers, state.runs, state.approvals, sentContexts],
  );
  const timeline = useMemo(() => withTimelineStream(timelineBase, state.stream), [timelineBase, state.stream]);
  const strip = useMemo(() => buildRunStrip(state, hiddenPlans), [state.events, state.runs, state.plans, hiddenPlans]);
  const hasStreamText = Boolean(state.stream.text);
  const statusLine = useMemo(() => buildStatusLine(state), [state.events, state.runs, state.compacting, hasStreamText]);
  /** 进行中那一轮在等你决定的审批或提问（运行到审批就暂停，同一时间最多一个）：决定框钉在输入框的位置 */
  const pending = useMemo(() => {
    if (!activeRun) return null;
    const list = Object.values(state.approvals).filter(
      (a) => a.run_id === activeRun && a.status === "pending",
    );
    return list.at(-1) ?? null;
  }, [activeRun, state.approvals]);
  /** 会话里进行中的后台等待（多批合并），没有为 null：监听条据此显示，标签页标题也用它 */
  const watch = useMemo(() => summarizeWatches(activeWatches(state)), [state]);
  /** 不用等了：取消还没交给 Agent 的等待，生成照常完成；接口失败的提示由全局请求拦截器弹出 */
  const cancelWatch = useCallback(async () => {
    if (!sessionId) return;
    try {
      await useAgentStore.getState().cancelWatches(sessionId);
    } catch (error) {
      reportError(error);
      // 全局提示已经弹了
    }
  }, [sessionId]);
  /** 当前会话的上下文用量：已用取最近一次对话调用的输入（新一轮开始前沿用上一轮的），上限是当前模型的窗口 */
  const context = {
    tokens: state.contextTokens,
    window: models.find((m) => m.key === modelKey)?.context_window ?? 0,
  };

  /** 确保有会话可发：没有就按当前模式和模型新建一个 */
  const ensureSession = useCallback(async () => {
    if (session) return session;
    const created = admin
      ? await createAdminAssistantSession({ model_key: modelKey || undefined })
      : await createAgentSession(canvasId, {
          mode,
          model_key: modelKey || undefined,
          ...(stageNodeId && { stage_node_id: stageNodeId }),
        });
    if (
      !admin &&
      (created.canvas_id !== canvasId ||
        (created.stage_node_id ?? null) !== (stageNodeId ?? null))
    ) {
      throw new Error("Agent 会话作用域不匹配");
    }
    useAgentStore.getState().upsertSession(created);
    setSessionId(created.id);
    return created;
  }, [admin, canvasId, mode, modelKey, session, stageNodeId]);

  /** 对审批做决定；接口失败的提示由全局请求拦截器弹出，返回是否成功 */
  const decide = useCallback(
    async (approvalId: string, req: DecideAgentApprovalReq): Promise<"ok" | "failed"> => {
      // 第一次批准生成时顺带问一次系统通知权限：之后生成结束、需要批准时页面在后台也能提醒；拒绝或不支持就算了
      if (req.decision === "approve" && state.approvals[approvalId]?.kind === "generate") {
        ensureNotificationPermission();
      }
      try {
        const decided = await decideAgentApproval(approvalId, req);
        if (sessionId && decided?.id && sessions.some((item) => item.id === sessionId)) {
          useAgentStore.getState().ingestApproval(sessionId, decided);
        }
        return "ok";
      } catch (error) {
        reportError(error);
        if (
          sessionId &&
          error instanceof AgentApiError &&
          Number(error.code) === 60004
        ) {
          const store = useAgentStore.getState();
          try {
            await store.sync(sessionId);
          } catch {}
          const current = useAgentStore.getState().sessions[sessionId]?.approvals[approvalId];
          if (current?.status === "pending") {
            useAgentStore.getState().ingestApproval(sessionId, { ...current, status: "expired" });
          }
        }
        return "failed";
      }
    },
    [sessionId, sessions, state.approvals],
  );

  /**
   * 发送：运行中就是插话，否则发起新一轮。返回是否发出去了（没发出去输入框要保留原文）。
   * 运行正停在一条提问上时，发消息视为新消息：先拒绝（不回答）这个提问，运行恢复后再把消息作为插话交给 Agent，
   * Agent 收到的工具结果是「用户没有回答」；拒绝没成功就不发，输入框保留原文。
 * 停在其他审批（生成、删除、变更单等）上时，输入框由决定卡片替代，不能插话。
   */
  const send = useCallback(
    async (text: string, attachments?: AgentAttachmentReq[]) => {
      const message = text.trim();
      if (!message || sendingRef.current) return false;
      sendingRef.current = true;
      setSending(true);
      let optimisticId: string | null = null;
      let optimisticSessionId: string | null = sessionId;
      try {
        if (activeRun) {
          if (sessionId) {
            optimisticId = useAgentStore
              .getState()
              .showOptimisticUser(sessionId, message, true, activeRun);
          }
          if (
            pending?.kind === "ask" &&
            (await decide(pending.id, { decision: "reject" })) !== "ok"
          ) {
            if (sessionId && optimisticId)
              useAgentStore.getState().clearOptimisticUser(sessionId, optimisticId);
            return false;
          }
          await interjectAgentRun(activeRun, message, attachments);
          if (sessionId) void useAgentStore.getState().sync(sessionId).catch(() => {});
          return true;
        }
        const target = await ensureSession();
        optimisticSessionId = target.id;
        const pendingId = useAgentStore
          .getState()
          .showOptimisticUser(target.id, message, false, undefined, admin ? pageContext : undefined);
        optimisticId = pendingId;
        const run = await startAgentRun(target.id, {
          message,
          mode,
          // 选中的节点不再整批带上：要引用哪个，就在输入框里变成消息里的 node: chip
          viewport: getViewport?.(),
          agent_model_key: modelKey || undefined,
          ...(attachments?.length && { attachments }),
          ...(admin && pageContext && { page_context: pageContext }),
        });
        if (admin && pageContext) setSentContexts((prev) => ({ ...prev, [run.id]: pageContext }));
        const store = useAgentStore.getState();
        store.bindOptimisticUser(target.id, pendingId, run.id);
        store.ingestRun(run);
        void store.sync(target.id).catch(() => {});
        return true;
      } catch (error) {
        if (optimisticId) {
          if (optimisticSessionId)
            useAgentStore.getState().clearOptimisticUser(optimisticSessionId, optimisticId);
        }
        reportError(error);
        return false;
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [activeRun, admin, canvasId, decide, ensureSession, getViewport, mode, modelKey, pageContext, pending, sessionId],
  );

  const stop = useCallback(async (runId = activeRun) => {
    if (!runId) return true;
    try {
      useAgentStore.getState().ingestRun(await cancelAgentRun(runId));
      return true;
    } catch (error) {
      reportError(error);
      return false;
    }
  }, [activeRun]);

  const resume = useCallback(async (runId: string) => {
    if (!sessionId || !state.runs[runId]) return;
    try {
      useAgentStore.getState().ingestRun(await resumeAgentRun(runId));
    } catch (error) {
      reportError(error);
      // 全局提示已经弹了
    }
  }, [sessionId, state.runs]);

  const retry = useCallback(async (runId: string) => {
    if (
      activeRun ||
      sendingRef.current ||
      !["failed", "timeout"].includes(state.runs[runId]?.status ?? "")
    )
      return;
    sendingRef.current = true;
    setSending(true);
    try {
      useAgentStore.getState().ingestRun(await retryAgentRun(runId));
    } catch (error) {
      reportError(error);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [activeRun, state.runs]);

  /** 撤销本轮；返回结果（成功）或 null */
  const undo = useCallback(async (runId: string) => {
    try {
      const result = await undoAgentRun(runId);
      if (!result.revision) {
        toast.error("本轮没有可撤销的画布改动");
        return null;
      }
      setUndone((prev) => new Set(prev).add(runId));
      window.dispatchEvent(new Event("agent:canvas-refresh"));
      return result;
    } catch (error) {
      reportError(error);
      return null;
    }
  }, []);

  /** 给一轮已结束的运行打分；返回是否保存成功（失败的回滚和提示在 store 里） */
  const rateRun = useCallback(
    (runId: string, req: SetAgentFeedbackReq) =>
      sessionId
        ? useAgentStore.getState().submitFeedback(sessionId, runId, req)
        : Promise.resolve(false),
    [sessionId],
  );

  /** 取消一轮运行的评价；返回是否成功 */
  const clearRunRating = useCallback(
    (runId: string) =>
      sessionId
        ? useAgentStore.getState().cancelFeedback(sessionId, runId)
        : Promise.resolve(false),
    [sessionId],
  );

  const newSession = useCallback(() => openSession(null), [openSession]);

  const rename = useCallback(
    async (title: string, target: AgentSessionDto | null | undefined = session) => {
      if (!target) return;
      const next = title.trim() || target.title;
      try {
        await renameAgentSession(target.id, next);
        useAgentStore.getState().upsertSession({ ...target, title: next });
      } catch (error) {
        reportError(error);
        // 全局提示已经弹了
      }
    },
    [session],
  );

  const remove = useCallback(
    async (target: AgentSessionDto) => {
      try {
        await deleteAgentSession(target.id);
      } catch (error) {
        reportError(error);
        return;
      }
      useAgentStore.getState().removeSession(canvasId, target.id);
      if (target.id === sessionId) {
        const rest = visibleSessions(
          useAgentStore.getState().sessionsByScope[sessionScope] ?? [],
          mode,
        ).filter((s) => s.id !== target.id);
        openSession(rest[0] ?? null);
      }
    },
    [canvasId, mode, openSession, sessionId, sessionScope],
  );

  const hidePlan = useCallback(
    (runId: string) => setHiddenPlans((prev) => new Set(prev).add(runId)),
    [],
  );

  return {
    /** 展示卡片里的 ref 能去哪：后台助手跳后台页面，其余在画布里定位节点 */
    scope: (admin ? "admin" : "canvas") as "admin" | "canvas",
    sessions,
    session,
    state,
    timeline,
    strip,
    statusLine,
    pending,
    watch,
    cancelWatch,
    context,
    activeRun,
    retryableRunId,
    busy: activeRun !== null,
    sending,
    opening,
    openFailed,
    reload,
    hasMoreOlder: state.hasMoreOlder,
    loadingOlder: state.loading === "older",
    olderFailed: state.historyReady && state.loadError,
    loadOlder,
    modelKey,
    undone,
    send,
    stop,
    resume,
    retry,
    decide,
    undo,
    rateRun,
    clearRunRating,
    openSession,
    newSession,
    rename,
    remove,
    hidePlan,
  };
}

export type AgentController = ReturnType<typeof useAgentController>;

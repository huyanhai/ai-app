"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { stageApi } from "@/lib/stage-api";
import { canvasHistoryApi } from "@/lib/canvas-history";
import { getStageStorageKey } from "./reference";
import { frameScene, normalizeStageSnapshot, stageError, syncStaticToDynamic } from "./state";
import { StageMode, StageObject, StageRevision, StageSceneState, StageSettings, StageSnapshot } from "./types";

const content = (snapshot: StageSnapshot) => JSON.stringify({ mode: snapshot.mode, activeCameraId: snapshot.activeCameraId, staticScene: snapshot.staticScene, dynamicScene: snapshot.dynamicScene, shots: snapshot.shots, captures: snapshot.captures, duration: snapshot.duration, frameRate: snapshot.frameRate });

export function useStageDocument(canvasId: string, nodeId: string) {
  const initial = useRef(normalizeStageSnapshot());
  const [settings, setSettings] = useState<StageSettings>(initial.current.settings);
  const [objects, setObjects] = useState<StageObject[]>(initial.current.objects);
  const [mode, setMode] = useState<StageMode>("static");
  const [shots, setShots] = useState(initial.current.shots);
  const [captures, setCaptures] = useState(initial.current.captures ?? []);
  const [duration, setDuration] = useState(20);
  const [frameRate, setFrameRate] = useState(30);
  const [activeCameraId, setActiveCameraIdState] = useState(initial.current.objects.find((object) => object.type === "camera")?.id ?? "");
  const [dirty, setDirty] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revisions, setRevisions] = useState<StageRevision[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const revision = useRef(0);
  const undoStack = useRef<StageSnapshot[]>([]);
  const redoStack = useRef<StageSnapshot[]>([]);
  const undoGroupPending = useRef(false);
  const undoGroupGeneration = useRef(0);
  const pendingValues = useRef(new Map<string, unknown>());
  const activeCameraIdRef = useRef(activeCameraId);
  activeCameraIdRef.current = activeCameraId;
  const scenes = useRef({ static: initial.current.staticScene, dynamic: initial.current.dynamicScene });
  const exported = useRef<Partial<StageSnapshot>>({});
  const savedContent = useRef("");
  const savingRef = useRef<Promise<void> | null>(null);
  const draftSuspended = useRef(false);
  const storageKey = getStageStorageKey(nodeId);
  const setActiveCameraId = useCallback((action: SetStateAction<string>) => {
    const next = typeof action === "function" ? action(activeCameraIdRef.current) : action;
    activeCameraIdRef.current = next;
    setActiveCameraIdState(next);
  }, []);
  const current = useRef<StageSnapshot>(initial.current);
  current.current = {
    ...exported.current,
    version: 2, mode, settings, objects, shots, captures, duration, frameRate, activeCameraId,
    staticScene: mode === "static" ? { settings, objects } : scenes.current.static,
    dynamicScene: mode === "dynamic" ? { settings, objects } : scenes.current.dynamic,
    ...(dirty ? { previewVideo: undefined, previewDuration: undefined, previewRatio: undefined, previewExportedAt: undefined } : {}),
  };

  const apply = useCallback((snapshot: StageSnapshot) => {
    const next = normalizeStageSnapshot(snapshot);
    scenes.current = { static: next.staticScene, dynamic: next.dynamicScene };
    exported.current = { preview: next.preview, previewVideo: next.previewVideo, previewDuration: next.previewDuration, previewRatio: next.previewRatio, previewExportedAt: next.previewExportedAt };
    current.current = next;
    setSettings(next.settings); setObjects(next.objects); setMode(next.mode ?? "static");
    setShots(next.shots); setDuration(next.duration ?? 20); setFrameRate(next.frameRate ?? 30);
    setCaptures(next.captures ?? []);
    setActiveCameraId(next.activeCameraId && next.objects.some((object) => object.id === next.activeCameraId && object.type === "camera") ? next.activeCameraId : next.objects.find((object) => object.type === "camera")?.id ?? "");
  }, []);

  const resetUndoHistory = useCallback(() => {
    undoStack.current = [];
    redoStack.current = [];
    undoGroupPending.current = false;
    undoGroupGeneration.current++;
    pendingValues.current.clear();
    setCanUndo(false);
    setCanRedo(false);
  }, []);

  const recordUndo = useCallback(() => {
    if (undoGroupPending.current) return;
    undoStack.current.push(structuredClone(current.current));
    if (undoStack.current.length > 100) undoStack.current.shift();
    redoStack.current = [];
    setCanUndo(true);
    setCanRedo(false);
    undoGroupPending.current = true;
    const generation = ++undoGroupGeneration.current;
    queueMicrotask(() => {
      if (generation !== undoGroupGeneration.current) return;
      undoGroupPending.current = false;
      pendingValues.current.clear();
    });
  }, []);

  const trackSetter = <T,>(key: string, setter: Dispatch<SetStateAction<T>>, value: T): Dispatch<SetStateAction<T>> => (action) => {
    const previous = pendingValues.current.has(key) ? pendingValues.current.get(key) as T : value;
    const next = typeof action === "function" ? (action as (current: T) => T)(previous) : action;
    if (Object.is(previous, next)) return;
    pendingValues.current.set(key, next);
    recordUndo();
    setter(next);
  };

  const undo = useCallback(() => {
    const previous = undoStack.current.pop();
    if (!previous) return;
    redoStack.current.push(structuredClone(current.current));
    const next = { ...previous, activeCameraId: activeCameraIdRef.current };
    apply(next);
    setDirty(content(next) !== savedContent.current);
    setCanUndo(undoStack.current.length > 0);
    setCanRedo(true);
  }, [apply]);

  const redo = useCallback(() => {
    const nextSnapshot = redoStack.current.pop();
    if (!nextSnapshot) return;
    undoStack.current.push(structuredClone(current.current));
    const next = { ...nextSnapshot, activeCameraId: activeCameraIdRef.current };
    apply(next);
    setDirty(content(next) !== savedContent.current);
    setCanUndo(true);
    setCanRedo(redoStack.current.length > 0);
  }, [apply]);

  const cache = useCallback((snapshot: StageSnapshot, clearDraft: boolean) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(snapshot));
      if (clearDraft) localStorage.removeItem(`${storageKey}:draft`);
    } catch { /* The server copy remains authoritative when browser storage is full. */ }
  }, [storageKey]);

  const write = useCallback((action: () => Promise<void>) => {
    const operation = (savingRef.current ?? Promise.resolve()).catch(() => undefined).then(async () => {
      setSaving(true); setError("");
      try { await action(); }
      catch (reason) { setError(stageError(reason)); throw reason; }
      finally { setSaving(false); }
    });
    savingRef.current = operation;
    void operation.finally(() => { if (savingRef.current === operation) savingRef.current = null; }).catch(() => undefined);
    return operation;
  }, []);

  const suspendDraft = (suspended: boolean) => {
    if (suspended && dirty) {
      try { localStorage.setItem(`${storageKey}:draft`, JSON.stringify({ snapshot: current.current, draftAt: Date.now() })); } catch { /* The current scene remains in memory when local recovery is unavailable. */ }
    }
    draftSuspended.current = suspended;
  };

  const load = useCallback(async (recover = false) => {
    if (savingRef.current) await savingRef.current.catch(() => undefined);
    const remote = await stageApi.load(canvasId, nodeId);
    revision.current = remote.revision;
    let snapshot = remote.snapshot as StageSnapshot | null;
    let needsSave = false;
    if (!snapshot) {
      try {
        const legacy = localStorage.getItem(storageKey);
        if (legacy) { snapshot = normalizeStageSnapshot(JSON.parse(legacy)); needsSave = true; }
      } catch { /* An invalid legacy cache must not block the server document. */ }
    }
    if (recover) {
      try {
        const draft = JSON.parse(localStorage.getItem(`${storageKey}:draft`) ?? "null");
        if (draft?.snapshot && draft.draftAt > Date.parse(snapshot?.savedAt ?? "1970-01-01")) {
          snapshot = normalizeStageSnapshot(draft.snapshot); needsSave = true;
          setNotice("已恢复上次未保存的场景草稿");
        }
      } catch { /* Keep a readable server snapshot when local recovery is unavailable. */ }
    }
    const next = normalizeStageSnapshot(snapshot);
    resetUndoHistory();
    apply(next); savedContent.current = needsSave ? "" : content(next);
    setDirty(needsSave); setLoaded(true); setError("");
    if (!needsSave) cache(next, true);
  }, [apply, cache, canvasId, nodeId, resetUndoHistory, storageKey]);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    void load(true).catch((reason) => { if (!cancelled) setError(stageError(reason)); });
    return () => { cancelled = true; };
  }, [load]);

  const save = useCallback(async (label = "保存场景", capture = false) => {
    if (!loaded) throw new Error("场景尚未加载完成，请稍后重试");
    await write(async () => {
      const snapshot = structuredClone(current.current);
      const key = content(snapshot);
      if (capture) {
        const canvas = document.querySelector<HTMLCanvasElement>(".stage-preview-canvas canvas") ?? document.querySelector<HTMLCanvasElement>(".stage-main-canvas canvas");
        if (canvas) {
          try { snapshot.preview = await canvasHistoryApi.uploadAsset(canvas.toDataURL("image/png")); }
          catch { setNotice("场景将保存；当前镜头参考图未能更新"); }
        }
      }
      snapshot.savedAt = new Date().toISOString();
      const result = await stageApi.save(canvasId, nodeId, snapshot, revision.current, label);
      revision.current = result.revision;
      savedContent.current = key;
      exported.current = { preview: snapshot.preview, previewVideo: snapshot.previewVideo, previewDuration: snapshot.previewDuration, previewRatio: snapshot.previewRatio, previewExportedAt: snapshot.previewExportedAt };
      const unchanged = content(current.current) === key;
      setDirty(!unchanged);
      cache(result.snapshot, unchanged);
    });
  }, [cache, canvasId, loaded, nodeId, write]);

  useEffect(() => {
    if (!loaded || !dirty) return;
    const timer = window.setTimeout(() => {
      if (draftSuspended.current) return;
      try { localStorage.setItem(`${storageKey}:draft`, JSON.stringify({ snapshot: current.current, draftAt: Date.now() })); } catch { /* Saving to the server still works without a local cache. */ }
    }, 150);
    return () => clearTimeout(timer);
  }, [loaded, dirty, settings, objects, mode, shots, captures, duration, frameRate, activeCameraId, storageKey]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  const switchScene = (nextMode: StageMode, synchronize: boolean, time = 0) => {
    scenes.current[mode] = structuredClone({ settings, objects });
    if (synchronize) scenes.current[nextMode] = nextMode === "dynamic"
      ? syncStaticToDynamic(scenes.current.static, scenes.current.dynamic)
      : frameScene(scenes.current.dynamic, time);
    const next = structuredClone(scenes.current[nextMode]);
    setSettings(next.settings); setObjects(next.objects); setMode(nextMode); setDirty(true);
    if (!next.objects.some((object) => object.id === activeCameraId && object.type === "camera")) setActiveCameraId(next.objects.find((object) => object.type === "camera")?.id ?? "");
    if (nextMode === "dynamic" && synchronize) {
      const cameras = new Set(next.objects.filter((object) => object.type === "camera").map((object) => object.id));
      setShots((current) => current.filter((shot) => shot.cameraId && cameras.has(shot.cameraId)));
    }
  };

  const persistExport = async (patch: Pick<StageSnapshot, "previewVideo" | "previewDuration" | "previewRatio" | "previewExportedAt">) => {
    if (!loaded) throw new Error("场景尚未加载完成，请稍后重试");
    await write(async () => {
      const snapshot = { ...current.current, ...patch, savedAt: new Date().toISOString() };
      const key = content(snapshot);
      const result = await stageApi.save(canvasId, nodeId, snapshot, revision.current, "导出预演");
      revision.current = result.revision;
      exported.current = { ...exported.current, ...patch };
      const unchanged = content(current.current) === key;
      if (unchanged) current.current = result.snapshot;
      savedContent.current = key; setDirty(!unchanged);
      cache(result.snapshot, unchanged);
    });
  };

  const loadRevisions = async () => { const list = await stageApi.revisions(canvasId, nodeId); setRevisions(list); return list; };
  const applyRevision = async (item: StageRevision) => {
    if (!loaded) throw new Error("场景尚未加载完成，请稍后重试");
    await write(async () => {
      const result = await stageApi.save(canvasId, nodeId, item.snapshot, revision.current, `恢复版本 ${item.revision}`);
      revision.current = result.revision; resetUndoHistory(); apply(result.snapshot); savedContent.current = content(current.current); setDirty(false); setNotice("");
      cache(result.snapshot, true);
    });
    await loadRevisions().catch(() => setNotice("版本已恢复，历史列表刷新失败，请重新打开修订历史"));
  };
  return {
    settings, setSettings: trackSetter("settings", setSettings, settings),
    objects, setObjects: trackSetter("objects", setObjects, objects),
    mode, setMode: trackSetter("mode", setMode, mode),
    shots, setShots: trackSetter("shots", setShots, shots),
    captures, setCaptures: trackSetter("captures", setCaptures, captures),
    duration, setDuration: trackSetter("duration", setDuration, duration),
    frameRate, setFrameRate: trackSetter("frameRate", setFrameRate, frameRate),
    activeCameraId, setActiveCameraId, dirty, setDirty, loaded, saving, error, notice,
    save, load, apply, switchScene, persistExport, revisions, loadRevisions, applyRevision,
    undo, redo, canUndo, canRedo, recordUndo, suspendDraft, current, revision,
  };
}

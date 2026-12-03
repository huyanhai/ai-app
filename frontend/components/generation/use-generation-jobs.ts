"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getGeneration, listGenerations, runGeneration } from "./api";
import type { GenerationJob } from "./types";

export function useGenerationJobs(workspaceId: string) {
  const [jobs, setJobs] = useState<GenerationJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requests = useRef(0);
  const running = useRef(new Map<string, AbortController>());
  const attempted = useRef(new Set<string>());

  const updateJob = useCallback((job: GenerationJob) => {
    if (job.workspaceId !== workspaceId) return;
    setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)]
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)));
  }, [workspaceId]);

  const refresh = useCallback(async () => {
    const request = ++requests.current;
    try {
      const next = await listGenerations(workspaceId);
      if (request !== requests.current) return;
      setJobs((current) => {
        const merged = new Map(current.map((job) => [job.id, job]));
        next.forEach((job) => {
          const previous = merged.get(job.id);
          if (!running.current.has(job.id) && (!previous || Date.parse(job.updatedAt) >= Date.parse(previous.updatedAt))) {
            merged.set(job.id, job);
          }
        });
        return [...merged.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
      });
      setError("");
    } catch (cause) {
      if (request === requests.current) setError(cause instanceof Error ? cause.message : "创作记录加载失败");
    } finally {
      if (request === requests.current) setLoading(false);
    }
  }, [workspaceId]);

  const start = useCallback(async (id: string) => {
    if (running.current.has(id)) return;
    const controller = new AbortController();
    running.current.set(id, controller);
    attempted.current.add(id);
    setError("");
    setJobs((current) => current.map((job) => job.id === id ? { ...job, status: "running", error: undefined, urls: [] } : job));
    try {
      await runGeneration(id, controller, (event) => {
        if (event.type === "msg_chunk" && typeof event.content === "object" && "status" in event.content && event.content.status === 2) {
          const media = event.content;
          const urls = media.urls?.length ? media.urls : media.url ? [media.url] : [];
          if (urls.length) setJobs((current) => current.map((job) => job.id === id ? { ...job, urls: [...new Set([...job.urls, ...urls])] } : job));
        }
        if (event.type === "msg_error") setJobs((current) => current.map((job) => job.id === id ? { ...job, error: event.error } : job));
      });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? `进度连接中断：${cause.message}` : "进度连接中断，正在同步任务状态");
    } finally {
      if (!controller.signal.aborted) {
        // The final status is persisted after the last SSE event.
        try {
          updateJob(await getGeneration(id));
          window.dispatchEvent(new Event("generation-workspaces-changed"));
        }
        catch { setError("任务状态同步失败，请刷新重试"); }
      }
      running.current.delete(id);
    }
  }, [updateJob]);

  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    const controllers = running.current;
    return () => {
      requests.current += 1;
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
    };
  }, [refresh]);

  useEffect(() => {
    jobs.forEach((job) => {
      if (job.status === "pending" && !attempted.current.has(job.id)) void start(job.id);
    });
  }, [jobs, start]);

  const active = jobs.some((job) => job.status === "pending" || job.status === "running");
  useEffect(() => {
    if (!active) return;
    const interval = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(interval);
  }, [active, refresh]);

  return { jobs, loading, error, refresh, updateJob, start };
}

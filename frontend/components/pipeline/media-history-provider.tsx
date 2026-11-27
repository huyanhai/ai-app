"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "@xyflow/react";
import { canvasHistoryApi, type GenerationRecord } from "@/lib/canvas-history";
import { useCanvasId } from "./canvas-workspace-context";
import { NodeType } from "./types";
import MediaHistoryController from "./media-history-controller";

const EMPTY_RECORDS: GenerationRecord[] = [];
const MediaHistoryContext = createContext({
  records: EMPTY_RECORDS,
  loading: false,
  error: "",
  refresh: () => {},
  openHistory: (_id: string) => {},
});

export function MediaHistoryProvider({ children }: { children: ReactNode }) {
  const canvasId = useCanvasId();
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const { data = EMPTY_RECORDS, isPending, error, refetch } = useQuery({
    queryKey: ["canvas-media-history", canvasId],
    queryFn: () => canvasHistoryApi.generations(canvasId, undefined, true),
    staleTime: 30_000,
  });
  // Compare URL references without serializing large uploaded data URLs on every drag.
  const results = useStore((state) => state.nodes
    .filter((node) => node.type === NodeType.ImageNode || node.type === NodeType.VideoNode)
    .map((node) => ({ id: node.id, url: node.data.url, status: node.data.status })),
  (previous, next) => previous.length === next.length && previous.every((item, index) =>
    item.id === next[index].id && item.url === next[index].url && item.status === next[index].status));
  const refresh = useCallback(() => { void refetch(); }, [refetch]);
  useEffect(() => {
    refresh();
  }, [results, refresh]);
  useEffect(() => {
    window.addEventListener("canvas-generation-recorded", refresh);
    return () => window.removeEventListener("canvas-generation-recorded", refresh);
  }, [refresh]);
  const value = useMemo(() => ({
    records: data,
    loading: isPending,
    error: error ? "历史记录加载失败，请重试" : "",
    refresh,
    openHistory: setActiveNodeId,
  }), [data, isPending, error, refresh]);
  return <MediaHistoryContext.Provider value={value}>
    {children}
    {activeNodeId && <MediaHistoryController
      key={activeNodeId}
      id={activeNodeId}
      records={data}
      loading={isPending}
      error={value.error}
      refresh={refresh}
      onClose={() => setActiveNodeId(null)}
    />}
  </MediaHistoryContext.Provider>;
}

export const useMediaHistory = () => useContext(MediaHistoryContext);

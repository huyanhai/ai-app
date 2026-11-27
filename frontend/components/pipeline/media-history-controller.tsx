"use client";

import { useState } from "react";
import { useReactFlow, useStore } from "@xyflow/react";
import { ChunkStatus } from "backend/src/common/utils/ai-stream-utils";
import { canvasHistoryApi, type GenerationRecord } from "@/lib/canvas-history";
import { applyMediaHistory, nodeMediaHistory } from "@/lib/media-history";
import { useCanvasId } from "./canvas-workspace-context";
import MediaHistoryDialog, { type MediaHistoryItem } from "./media-history-dialog";
import { NodeType, type TAllNodes, type TNodeImage } from "./types";

export default function MediaHistoryController({ id, records, loading, error, refresh, onClose }: {
  id: string;
  records: GenerationRecord[];
  loading: boolean;
  error: string;
  refresh: () => void;
  onClose: () => void;
}) {
  const canvasId = useCanvasId();
  const { getNode, setNodes } = useReactFlow<TAllNodes>();
  const current = useStore((state) => state.nodes.find((node) => node.id === id)) as TNodeImage | undefined;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const type = current?.type as NodeType;
  const select = async (item: MediaHistoryItem) => {
    const node = getNode(id) as TNodeImage | undefined;
    if (!node || saving || node.data.status === ChunkStatus.PROCESSING || node.data.url === item.url) return;
    setSaving(true);
    setSaveError("");
    try {
      // Uploaded and legacy results also remain available after switching away.
      if (node.data.url && !records.some((record) => record.nodeId === id && record.url === node.data.url)) {
        await canvasHistoryApi.recordGeneration(canvasId, {
          nodeId: id, nodeType: type, title: node.data.title || id,
          model: node.data.config?.model, url: node.data.url,
        });
      }
      const latest = getNode(id);
      if (!latest || latest.type !== type || !("url" in latest.data) || latest.data.url !== node.data.url) {
        setSaveError("当前结果已更新，请重新选择历史版本");
        return;
      }
      setNodes((nodes) => nodes.map((current) => current.id === id && current.type === type &&
        "url" in current.data && current.data.url === node.data.url
        ? applyMediaHistory(current as TNodeImage, item.url) : current) as TAllNodes[]);
    } catch {
      setSaveError("当前结果保存失败，请重试后切换");
    } finally {
      setSaving(false);
    }
  };
  if (!current) return null;
  return <MediaHistoryDialog
    open
    onOpenChange={(open) => { if (!open) onClose(); }}
    items={nodeMediaHistory(records, current)}
    currentUrl={current.data.url}
    kind={type === NodeType.VideoNode ? "video" : "image"}
    loading={loading}
    error={saveError || error}
    onRetry={() => { setSaveError(""); refresh(); }}
    onSelect={(item) => { void select(item); }}
    disabled={current.data.status === ChunkStatus.PROCESSING || saving}
  />;
}

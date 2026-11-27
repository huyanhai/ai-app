"use client";

import { useMemo } from "react";
import { ChevronDown } from "lucide-react";
import { nodeMediaHistory } from "@/lib/media-history";
import { useMediaHistory } from "./media-history-provider";
import { NodeType, type TNodeImage } from "./types";

export default function NodeMediaHistory({ id, type, data }: { id: string; type: NodeType; data: TNodeImage["data"] }) {
  const { records, loading, refresh, openHistory } = useMediaHistory();
  const items = useMemo(() => nodeMediaHistory(records, { id, type, data } as TNodeImage), [records, id, type, data]);
  return <button
    type="button"
    aria-label={`${type === NodeType.VideoNode ? "视频" : "图片"}历史记录${items.length ? `，${items.length} 个版本` : ""}`}
    aria-haspopup="dialog"
    className="nodrag nopan absolute right-2 top-2 z-20 flex h-8 min-w-12 cursor-pointer items-center justify-center gap-1 rounded-lg border border-white/10 bg-black/45 px-2 text-sm text-white shadow-sm backdrop-blur-md transition-colors hover:bg-black/65 focus-visible:outline-2 focus-visible:outline-white"
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => { event.stopPropagation(); openHistory(id); refresh(); }}
  >
    {loading && !items.length ? "…" : items.length}
    <ChevronDown size={14} />
  </button>;
}

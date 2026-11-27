import { ChunkStatus } from "backend/src/common/utils/ai-stream-utils";
import { NodeType, type TNodeImage } from "@/components/pipeline/types";
import type { GenerationRecord } from "./canvas-history";

export function nodeMediaHistory(records: GenerationRecord[], node: TNodeImage) {
  const seen = new Set<string>();
  const items = records.filter((record) => {
    if (record.nodeId !== node.id || record.nodeType !== node.type || !record.url || seen.has(record.url)) return false;
    seen.add(record.url);
    return true;
  });
  if (node.data.url && !seen.has(node.data.url)) {
    return [{ id: `current-${node.id}`, url: node.data.url }, ...items];
  }
  return items;
}

export function applyMediaHistory(node: TNodeImage, url: string): TNodeImage {
  if (![NodeType.ImageNode, NodeType.VideoNode].includes(node.type as NodeType) ||
    !url || node.data.url === url || node.data.status === ChunkStatus.PROCESSING) return node;
  return {
    ...node,
    data: {
      ...node.data,
      url,
      status: ChunkStatus.SUCCESS,
      error: undefined,
      ...(node.type === NodeType.ImageNode ? { editMarkers: [], editPast: [], editFuture: [], editPrompt: undefined } : {}),
      ...(node.data.production ? {
        production: {
          ...node.data.production,
          ...(node.data.production.previzScope ? { reviewStatus: "pending" as const } : {}),
          // A previous result's tail frame must never be used for the selected video.
          ...(node.type === NodeType.VideoNode ? { lastFrameUrl: undefined, continuityError: undefined } : {}),
        },
      } : {}),
    },
  };
}

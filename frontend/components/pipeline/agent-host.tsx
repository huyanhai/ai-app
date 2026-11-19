"use client";

import { useEffect, useMemo } from "react";
import { useReactFlow } from "@xyflow/react";
import { AgentPanel } from "@/components/agent/agent-panel";
import type { NodeOption } from "@/components/agent/agent-editor";
import { useAgentController, useAgentModels } from "@/hooks/use-agent-controller";
import type { RefNode } from "@/lib/agent/selection-refs";
import { NODE_TYPE_LABEL } from "./constants";
import { NodeType, type TAllNodes, type TNodeBase } from "./types";

const REFERENCE_KINDS: Partial<Record<NodeType, NodeOption["kind"]>> = {
  [NodeType.TextNode]: "script",
  [NodeType.ImageNode]: "image",
  [NodeType.VideoNode]: "video",
  [NodeType.AudioNode]: "audio",
  [NodeType.SubjectNode]: "character",
};

type AgentHostProps = {
  canvasId: string;
  open: boolean;
  nodes: TAllNodes[];
  onClose: () => void;
  beforeSend: () => Promise<number | undefined>;
};

export default function AgentHost({
  canvasId,
  open,
  nodes,
  onClose,
  beforeSend,
}: AgentHostProps) {
  const { getViewport, setNodes } = useReactFlow();
  const models = useAgentModels();
  const controller = useAgentController({
    canvasId,
    models: models ?? [],
    getViewport,
  });
  const ctl = useMemo(
    () => ({
      ...controller,
      send: async (...args: Parameters<typeof controller.send>) => {
        try {
          await beforeSend();
          const sent = await controller.send(...args);
          if (sent) {
            setNodes((current) =>
              current.map((node) => node.selected ? { ...node, selected: false } : node),
            );
          }
          return sent;
        } catch {
          return false;
        }
      },
    }),
    [beforeSend, controller, setNodes],
  );

  useEffect(() => {
    const continueAfterReview = (event: Event) => {
      if (!open) return;
      const detail = (event as CustomEvent<{ nodeId: string; scope: "sequence" | "shot"; title?: string }>).detail;
      const message = detail.scope === "sequence"
        ? `用户已确认全篇草稿「${detail.title || detail.nodeId}」。请继续创建各镜头的多格分镜草稿并提交生成；每镜草稿完成后仍需等待对应确认，不要创建正式分镜或视频。`
        : `用户已确认分镜草稿「${detail.title || detail.nodeId}」（节点 ${detail.nodeId}）。请仅继续该镜头的正式单幅分镜图与视频制作，其他未确认镜头继续保持暂停。`;
      void ctl.send(message, []);
    };
    window.addEventListener("agent:previz-confirmed", continueAfterReview);
    return () => window.removeEventListener("agent:previz-confirmed", continueAfterReview);
  }, [ctl, open]);

  const options = useMemo(() => {
    const referable = nodes.flatMap((node) => {
      const kind = REFERENCE_KINDS[node.type as NodeType];
      if (!kind) return [];
      const data = node.data as TNodeBase & { name?: string; url?: string };
      const label = data.title || data.name || NODE_TYPE_LABEL[node.type as NodeType] || node.id;
      return [{ node, option: { id: node.id, label, kind, url: data.url } as NodeOption }];
    });
    return {
      nodes: referable.map((item) => item.option),
      refs: referable.map((item) => item.option) as RefNode[],
      selection: referable.filter((item) => item.node.selected).map((item) => item.node.id),
    };
  }, [nodes]);

  if (!open || !models || models.length === 0) return null;
  return (
    <AgentPanel
      ctl={ctl}
      models={models}
      selection={options.selection}
      nodes={options.nodes}
      refNodes={options.refs}
      onClose={onClose}
    />
  );
}

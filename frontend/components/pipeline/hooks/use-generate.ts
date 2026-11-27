"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNodeConnections, useNodes, useReactFlow } from "@xyflow/react";
import { sseFetch } from "@/lib/sse";
import {
  ChunkStatus,
  IMediaData,
} from "backend/src/common/utils/ai-stream-utils";
import {
  getAudioModel,
  getImageModel,
  getTextModel,
  getVideoModel,
  isModelReady,
} from "@/store/model-store";
import { NodeType, TAllNodes, TNodeImage, TNodeStage, TNodeSubject, TNodeText } from "../types";
import { IEditorRef } from "../editor";
import { usePipelineStore } from "@/store/pipeline-store";
import { getImagePreset } from "../nodes/node/image/presets";
import { SOURCE_HANDLE, TARGET_HANDLE } from "../constants";
import { canvasHistoryApi } from "@/lib/canvas-history";
import { readStageReference } from "@/components/stage/reference";
import { useCanvasId } from "@/components/pipeline/canvas-workspace-context";
import { TextScene } from "backend/src/common/utils/text-scene";
import { storyboardImageLayoutPrompt } from "backend/src/common/llm/prompts/storyboard-image";
import { previzReviewError } from "backend/src/common/utils/previz-rules";
import { visualReferenceMessages, visualReferenceNodes } from "backend/src/common/utils/visual-references";

// 文本节点走会话接口（见 chat），不在此表中
const SUBMIT_URL: Partial<Record<NodeType, string>> = {
  [NodeType.ImageNode]: "/pipeline/image",
  [NodeType.VideoNode]: "/pipeline/video",
  [NodeType.AudioNode]: "/pipeline/audio",
};

// 节点卡片内嵌的生成逻辑（从 ChatInput 抽取，对齐即梦「节点内直接生成」的交互）
export const useGenerate = (
  nodeId: string,
  nodeType: NodeType | undefined,
  nodeData: TAllNodes["data"] | undefined,
) => {
  const canvasId = useCanvasId();
  const editorRef = useRef<IEditorRef>(null);
  // 切换工具栏当前节点时保留其它节点正在运行的请求。
  const abortControllersRef = useRef(new Map<string, AbortController>());
  const optimizeAbortRef = useRef<AbortController | null>(null);
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [optimizationError, setOptimizationError] = useState("");
  const legacyPrompt = nodeData && "text" in nodeData ? nodeData.text : "";
  const initialPrompt = nodeData?.draftText ?? nodeData?.production?.prompt ?? legacyPrompt ?? "";
  const [isEmpty, setIsEmpty] = useState(!initialPrompt.trim());
  useEffect(() => {
    setIsEmpty(!initialPrompt.trim());
  }, [nodeId, initialPrompt]);
  const imageEditorMode = usePipelineStore((state) =>
    state.imageEditor?.nodeId === nodeId && nodeType === NodeType.ImageNode
      ? state.imageEditor.mode
      : null,
  );
  const isImageEditing = imageEditorMode === "edit";
  const isOutpainting = imageEditorMode === "outpaint";
  const isUpscaling = imageEditorMode === "upscale";
  const { getNode, getEdges, setNodes } = useReactFlow<TAllNodes>();
  const nodes = useNodes<TAllNodes>();

  // 左侧上游节点是当前节点的参考素材，右侧子节点不参与当前节点生成。
  const incomingConnections = useNodeConnections({
    id: nodeId,
    handleType: "target",
  });
  const outgoingConnections = useNodeConnections({
    id: nodeId,
    handleType: "source",
  });
  const continuityEdges = getEdges().filter((edge) => edge.data?.kind === "continuity");
  const sceneMembershipEdges = getEdges().filter((edge) => edge.data?.kind === "sceneMembership");
  const previousContinuityEdge = continuityEdges.find((edge) => edge.target === nodeId);
  const previousContinuityNode = previousContinuityEdge
    ? getNode(previousContinuityEdge.source)
    : undefined;
  const hasOutgoingContinuity = continuityEdges.some((edge) => edge.source === nodeId);
  const ignoredConnectionKeys = new Set([
    ...continuityEdges,
    ...sceneMembershipEdges,
  ].map((edge) => `${edge.source}:${edge.target}`));

  const { textNodes, imageNodes, videoNodes, stageNodes, subjectNodes } = useMemo(() => {
    const textNodes: TNodeText[] = [];
    const imageNodes: TNodeImage[] = [];
    const videoNodes: TNodeImage[] = [];
    const stageNodes: TNodeStage[] = [];
    const subjectNodes: TNodeSubject[] = [];
    const referenceIds = incomingConnections
      .filter((connection) => !ignoredConnectionKeys.has(`${connection.source}:${connection.target}`))
      .map((connection) => connection.source);
    outgoingConnections.forEach((connection) => {
      if (connection.sourceHandle === TARGET_HANDLE && connection.targetHandle === SOURCE_HANDLE) {
        referenceIds.push(connection.target);
      }
    });
    new Set(referenceIds).forEach((referenceId) => {
      const node = nodes.find((item) => item.id === referenceId);
      if (node?.type === NodeType.TextNode) {
        textNodes.push(node as TNodeText);
      }
      if (node?.type === NodeType.ImageNode) {
        imageNodes.push(node as TNodeImage);
      }
      if (node?.type === NodeType.StageNode) {
        stageNodes.push(node as TNodeStage);
      }
      if (node?.type === NodeType.SubjectNode) {
        subjectNodes.push(node as TNodeSubject);
      }
      if (node?.type === NodeType.VideoNode) {
        videoNodes.push(node as TNodeImage);
      }
    });
    return { textNodes, imageNodes, videoNodes, stageNodes, subjectNodes };
  }, [incomingConnections, outgoingConnections, nodes, continuityEdges, sceneMembershipEdges]);

  const disabled = useMemo(() => {
    const hasStageReference = nodeType === NodeType.VideoNode && stageNodes.length > 0;
    const hasVideoReference = nodeType === NodeType.VideoNode && videoNodes.length > 0;
    const hasSubjectReference = subjectNodes.some((node) => node.data.url);
    return !textNodes.length && !imageNodes.length && !hasSubjectReference && !hasStageReference && !hasVideoReference && isEmpty;
  }, [nodeType, textNodes, imageNodes, subjectNodes, videoNodes, stageNodes, isEmpty]);

  const updateNodeData = useCallback(
    <T extends TAllNodes["data"]>(id: string, data: T) => {
      setNodes((nodes) =>
        nodes.map((node) =>
          node.id === id
            ? { ...node, data: { ...node.data, ...data } }
            : node,
        ) as TAllNodes[],
      );
    },
    [setNodes],
  );

  // 文本节点：调用会话接口，用模型配置页选中的文本模型流式写入节点
  const chat = useCallback(async () => {
    const parts = (await editorRef.current?.getEditor()) ?? [];
    // 会话接口只接收文本，@ 引用的图片暂不下发
    const prompt = parts
      .map((part) =>
        typeof part === "string" ? part : part.type === "text" ? part.text : "",
      )
      .filter(Boolean)
      .join("\n");
    // 相连的文本节点作为参考资料
    const references = textNodes
      .map((node) => node.data.text?.trim())
      .filter(Boolean);
    const content = [
      references.length
        ? `参考资料：\n${references.map((text, i) => `[${i + 1}] ${text}`).join("\n\n")}`
        : "",
      prompt,
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!content) return;

    const model = getTextModel(nodeData?.config?.model);
    if (!model || !isModelReady(model)) {
      updateNodeData(nodeId, {
        status: ChunkStatus.FAILED,
        error: "未配置可用的文本模型，请先在 配置 → 模型配置 中完善",
      });
      return;
    }

    editorRef.current?.clear();
    updateNodeData(nodeId, { draftText: "" });
    abortControllersRef.current.get(nodeId)?.abort();
    const abortController = new AbortController();
    abortControllersRef.current.set(nodeId, abortController);
    const isCurrentRequest = () => abortControllersRef.current.get(nodeId) === abortController && !abortController.signal.aborted;

    let text = "";
    updateNodeData(nodeId, {
      text,
      status: ChunkStatus.PROCESSING,
      error: undefined,
    });
    try {
      await sseFetch({
        url: "/pipeline/chat",
        body: JSON.stringify({
          modelId: model.id,
          scene: nodeData?.config?.scene,
          messages: [{ role: "user", content }],
        }),
        abortController,
        cb: (event) => {
          if (!isCurrentRequest()) return;
          if (event.type === "msg_chunk") {
            text += event.content as string;
            updateNodeData(nodeId, { text });
          }
          if (event.type === "msg_end") {
            updateNodeData(nodeId, { status: ChunkStatus.SUCCESS });
          }
          if (event.type === "msg_error") {
            updateNodeData(nodeId, {
              status: ChunkStatus.FAILED,
              error: event.error,
            });
          }
        },
      });
    } catch (err) {
      if (!isCurrentRequest()) return;
      updateNodeData(nodeId, {
        status: ChunkStatus.FAILED,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (abortControllersRef.current.get(nodeId) === abortController) {
        abortControllersRef.current.delete(nodeId);
      }
    }
  }, [nodeData, textNodes, nodeId, updateNodeData]);

  const submit = useCallback(async () => {
    if (!nodeType) return;
    if (nodeType === NodeType.TextNode) return chat();
    const reviewError = previzReviewError(nodes, getNode(nodeId));
    if (reviewError) {
      updateNodeData(nodeId, { status: ChunkStatus.FAILED, error: reviewError });
      return;
    }
    optimizeAbortRef.current?.abort();
    const url = SUBMIT_URL[nodeType];
    if (!url) return;
    const sceneReference = nodeType === NodeType.ImageNode &&
      nodeData?.production?.kind === "sceneReference";
    const previzScope = nodeType === NodeType.ImageNode ? nodeData?.production?.previzScope : undefined;
    const storyboard = nodeType === NodeType.ImageNode &&
      (previzScope || ["storyboard", "storyboardPreviz"].includes(nodeData?.production?.kind ?? ""));
    const storyboardSceneReference = storyboard &&
      imageNodes.some((node) => node.data.production?.kind === "sceneReference");

    let stageReferences: Awaited<ReturnType<typeof readStageReference>>[] = [];
    try {
      if (nodeType === NodeType.VideoNode) {
        stageReferences = await Promise.all(stageNodes.map((node, index) => readStageReference(canvasId, node.id, index, node.data.title)));
      }
    } catch (error) {
      updateNodeData(nodeId, {
        status: ChunkStatus.FAILED,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const editorMessages = (await editorRef.current?.getEditor()) ?? [];
    const fallbackPrompt = initialPrompt.trim();
    const promptMessages = editorMessages.length
      ? editorMessages
      : fallbackPrompt
        ? [{ type: "text" as const, text: fallbackPrompt }]
        : [];
    if (nodeType === NodeType.VideoNode && previousContinuityEdge) {
      const previousFrame = previousContinuityNode?.data.production?.lastFrameUrl;
      const previousReady = previousContinuityNode &&
        "status" in previousContinuityNode.data &&
        previousContinuityNode.data.status === ChunkStatus.SUCCESS &&
        "url" in previousContinuityNode.data &&
        previousContinuityNode.data.url;
      if (!previousReady || !previousFrame) {
        updateNodeData(nodeId, {
          status: ChunkStatus.FAILED,
          error: previousContinuityNode?.data.production?.continuityError || "请先成功生成上一镜并等待尾帧就绪，或断开续接连线后独立生成",
        });
        return;
      }
    }
    if (stageReferences.length === 1 && !textNodes.length && !imageNodes.length && !subjectNodes.length && !videoNodes.length && !promptMessages.length) {
      const reference = stageReferences[0];
      editorRef.current?.clear();
      updateNodeData(nodeId, {
        draftText: "",
        url: reference.video,
        status: ChunkStatus.SUCCESS,
        error: undefined,
        config: { ...nodeData?.config, ratio: reference.ratio ?? "16:9", duration: reference.duration ?? nodeData?.config?.duration },
      });
      void canvasHistoryApi.recordGeneration(canvasId, {
        nodeId,
        nodeType,
        title: nodeData?.title || nodeId,
        model: "3D 几何预演",
        url: reference.video,
      }).catch(() => undefined);
      return;
    }
    if (nodeType === NodeType.VideoNode && videoNodes.some((node) => !node.data.url || node.data.status !== ChunkStatus.SUCCESS)) {
      updateNodeData(nodeId, {
        status: ChunkStatus.FAILED,
        error: "上游视频尚未生成完成，请先生成几何预演",
      });
      return;
    }
    const imagePreset = nodeData && "preset" in nodeData
      ? getImagePreset(nodeData.preset)
      : undefined;
    const editMarkers =
      nodeData && "editMarkers" in nodeData ? nodeData.editMarkers : undefined;
    const editPrompt =
      nodeData && "editPrompt" in nodeData ? nodeData.editPrompt : undefined;
    const outpaintPrompt =
      nodeData && "outpaintPrompt" in nodeData ? nodeData.outpaintPrompt : undefined;
    const upscaleDetail =
      nodeData && "upscaleDetail" in nodeData ? nodeData.upscaleDetail ?? 50 : 50;
    const upscaleResolution =
      nodeData && "upscaleResolution" in nodeData ? nodeData.upscaleResolution ?? "4K" : "4K";
    const inlineImageUrls = new Set(promptMessages.flatMap((message) =>
      message &&
      typeof message === "object" &&
      "type" in message &&
      message.type === "image_url" &&
      "image_url" in message &&
      typeof message.image_url === "string"
        ? [message.image_url]
        : [],
    ));
    const referenceNodes = visualReferenceNodes([...imageNodes, ...subjectNodes]);
    const orderedReferences = nodeType === NodeType.VideoNode
      ? [...referenceNodes].sort((left, right) => {
          const rank = (node: TNodeImage | TNodeSubject) => {
            if (node.data.production?.kind === "storyboard" || node.data.title?.includes("分镜图")) return 0;
            if (node.data.production?.previzScope) return 1;
            return 2;
          };
          return rank(left) - rank(right);
        })
      : referenceNodes;
    const referenceMessages = sceneReference || nodeType === NodeType.VideoNode && previousContinuityEdge
      ? []
      : visualReferenceMessages(orderedReferences, inlineImageUrls);
    let videoReferenceMessages: { type: "video_url"; video_url: string }[] = [];
    if (nodeType === NodeType.VideoNode) {
      try {
        videoReferenceMessages = await Promise.all(videoNodes.map(async (video) => {
          const url = await canvasHistoryApi.ensureMp4(video.data.url);
          if (url !== video.data.url) updateNodeData(video.id, { url });
          return { type: "video_url" as const, video_url: url };
        }));
        videoReferenceMessages.push(...await Promise.all(stageReferences.map(async (reference) => ({
          type: "video_url" as const, video_url: await canvasHistoryApi.ensureMp4(reference.video),
        }))));
      } catch (error) {
        updateNodeData(nodeId, {
          status: ChunkStatus.FAILED,
          error: `预演视频转码失败，请检查网络后重试：${error instanceof Error ? error.message : String(error)}`,
        });
        return;
      }
    }
    const messages =
      isImageEditing && nodeData && "url" in nodeData && nodeData.url
        ? [
            { type: "image_url" as const, image_url: nodeData.url },
            {
              type: "text" as const,
              text: `对图片进行智能优化，保持未标记区域和主体特征不变。${editPrompt ? `修改要求：${editPrompt}。` : ""}标记区域：${(editMarkers ?? [])
                .map((marker, index) =>
                  marker.type === "pin"
                    ? `${index + 1}: 点(${(marker.x * 100).toFixed(0)}%, ${(marker.y * 100).toFixed(0)}%)`
                    : `${index + 1}: 矩形(${(marker.x * 100).toFixed(0)}%, ${(marker.y * 100).toFixed(0)}%, 宽${((marker.width ?? 0) * 100).toFixed(0)}%, 高${((marker.height ?? 0) * 100).toFixed(0)}%)`,
                )
                .join("；")}`,
            },
          ]
        : isOutpainting && nodeData && "url" in nodeData && nodeData.url
          ? [
              { type: "image_url" as const, image_url: nodeData.url },
              {
                type: "text" as const,
                text: `以原图中心内容为基础向外扩展画面，保持原始图片内容、主体位置、色彩和风格不变，仅自然补全新增区域。${outpaintPrompt ? `扩展要求：${outpaintPrompt}` : ""}`,
              },
            ]
          : isUpscaling && nodeData && "url" in nodeData && nodeData.url
            ? [
                { type: "image_url" as const, image_url: nodeData.url },
                {
                  type: "text" as const,
                  text: `对原图进行智能超清，保持画面内容、构图、主体特征、色彩和风格不变，提升清晰度并自然补充细节。目标分辨率：${upscaleResolution}；细节生成程度：${upscaleDetail}。`,
                },
              ]
            : imagePreset
              ? [
                  ...referenceMessages,
                  {
                    type: "text" as const,
                    text: `${imagePreset.prompt}\n画面比例：${nodeData?.config?.ratio ?? imagePreset.ratio}，完整展示所有主体和画面内容，不要裁切。`,
                  },
                  ...promptMessages,
                ]
              : [...referenceMessages, ...promptMessages];

    const selectedModel =
      nodeType === NodeType.ImageNode
        ? getImageModel(nodeData?.config?.model)
        : nodeType === NodeType.VideoNode
          ? getVideoModel(nodeData?.config?.model)
          : nodeType === NodeType.AudioNode
            ? getAudioModel(nodeData?.config?.model)
            : undefined;
    if (
      (nodeType === NodeType.ImageNode ||
        nodeType === NodeType.VideoNode ||
        nodeType === NodeType.AudioNode) &&
      (!selectedModel || !isModelReady(selectedModel))
    ) {
      updateNodeData(nodeId, {
        status: ChunkStatus.FAILED,
        error: "未配置可用的模型，请先在 配置 → 模型配置 中完善",
      });
      return;
    }

    abortControllersRef.current.get(nodeId)?.abort();
    const abortController = new AbortController();
    abortControllersRef.current.set(nodeId, abortController);
    const isCurrentRequest = () => abortControllersRef.current.get(nodeId) === abortController && !abortController.signal.aborted;
    const toolbox = nodeData?.config?.toolbox;
    const palettePrompt = !previzScope && toolbox?.palette
      ? typeof toolbox.palette === "string"
        ? `配色方案：${toolbox.palette}`
        : `配色方案：${toolbox.palette.name}\n色板：${toolbox.palette.colors.join("、")}`
      : "";
    const toolboxPrompt = [
      toolbox?.camera?.camera && `相机：${toolbox.camera.camera}`,
      toolbox?.camera?.lens && `镜头：${toolbox.camera.lens}`,
      toolbox?.camera?.focal && `焦距：${toolbox.camera.focal}`,
      toolbox?.camera?.aperture && `光圈：${toolbox.camera.aperture}`,
      palettePrompt,
      !previzScope && toolbox?.style && `画面风格：${toolbox.style}`,
      toolbox?.movement && `运镜方式：${toolbox.movement}`,
    ].filter(Boolean).join("\n");
    const videoReferencePrompt = videoReferenceMessages.length
      ? "视频参考用于保持角色动作、移动路径、相机运镜和时序；图片参考仅用于人物外观、服装、材质和环境。不要改变预演视频的动作与镜头设计。"
      : "";
    const storyboardLayoutPrompt = storyboard && !previzScope ? storyboardImageLayoutPrompt(
      promptMessages.map((message) => {
        if (typeof message === "string") return message;
        return message && typeof message === "object" && "text" in message ? String(message.text) : "";
      }).join("\n"),
    ) : "";
    const requestMessages = [
      ...videoReferenceMessages,
      ...(messages ?? []),
      ...(videoReferencePrompt ? [{ type: "text" as const, text: videoReferencePrompt }] : []),
      ...(previousContinuityEdge && nodeData?.production?.continuity?.prompt ? [{ type: "text" as const, text: nodeData.production.continuity.prompt }] : []),
      ...(hasOutgoingContinuity && nodeData?.production?.outgoingContinuity?.prompt ? [{ type: "text" as const, text: nodeData.production.outgoingContinuity.prompt }] : []),
      ...(storyboardLayoutPrompt ? [{ type: "text" as const, text: storyboardLayoutPrompt }] : []),
      ...(storyboardSceneReference && !previzScope ? [{ type: "text" as const, text: "场景参考图只提供地点、空间布局、材质、光线与色彩，不继承其无人空景状态、机位、构图或生成提示词；当前分镜的角色、动作、机位和构图以当前提示词为准。" }] : []),
      ...(toolboxPrompt ? [{ type: "text" as const, text: toolboxPrompt }] : []),
    ];
    const requestDuration = (videoNodes.length || stageReferences.length) && !nodeData?.config?.durationTouched
      ? stageReferences[0]?.duration ?? videoNodes[0]?.data.config?.duration ?? nodeData?.config?.duration
      : nodeData?.config?.duration;
    const requestRatio = (videoNodes.length || stageReferences.length) && !nodeData?.config?.ratioTouched
      ? stageReferences[0]?.ratio ?? videoNodes[0]?.data.config?.ratio ?? "16:9"
      : nodeData?.config?.ratio;
    updateNodeData(nodeId, {
      status: ChunkStatus.PROCESSING,
      error: undefined,
      ...(nodeData?.production && (hasOutgoingContinuity || nodeData.production.previzScope) ? {
        production: {
          ...nodeData.production,
          ...(hasOutgoingContinuity ? { lastFrameUrl: undefined, continuityError: undefined } : {}),
          ...(nodeData.production.previzScope ? { reviewStatus: "pending" as const } : {}),
        },
      } : {}),
      ...(videoNodes.length || stageReferences.length ? { config: { ...nodeData?.config, duration: requestDuration, ratio: requestRatio } } : {}),
    });
    let generationRecorded = false;
    sseFetch({
      url,
      body: JSON.stringify({
        message: requestMessages,
        assetKind: sceneReference ? "sceneReference" : undefined,
        config: {
          ...nodeData?.config,
          previzScope,
          firstFrameUrl: previousContinuityEdge
            ? previousContinuityNode?.data.production?.lastFrameUrl
            : nodeData?.config?.firstFrameUrl,
          lastFrameUrl: previousContinuityEdge
            ? undefined
            : nodeData?.config?.lastFrameUrl,
          extractLastFrame: hasOutgoingContinuity,
          promptExtend: !(previousContinuityEdge || hasOutgoingContinuity),
          duration: requestDuration,
          ratio: isOutpainting && nodeData && "outpaintRatio" in nodeData && nodeData.outpaintRatio !== "original"
            ? nodeData.outpaintRatio
            : requestRatio,
          resolution: isUpscaling ? upscaleResolution : nodeData?.config?.resolution,
          edit: isImageEditing || isOutpainting || isUpscaling || Boolean(imagePreset) || referenceMessages.length > 0 || inlineImageUrls.size > 0,
          outpaint: isOutpainting,
          upscale: isUpscaling,
          preset: imagePreset?.id,
          upscaleDetail: isUpscaling ? upscaleDetail : undefined,
        },
        modelId: selectedModel?.id,
        textList: (sceneReference ? [] : textNodes).map((node) => {
          try {
            return JSON.parse(node.data.text);
          } catch {
            return {
              action: "文本",
              action_input: node.data.text,
              supplementary: {
                style: "",
                ratio: nodeData?.config?.ratio ?? "1:1",
              },
            };
          }
        }),
      }),
      abortController,
      cb: (data) => {
        if (!isCurrentRequest()) return;
        if (data.type === "msg_chunk" && typeof data.content === "object" && "status" in data.content) {
          const { url, urls, status, lastFrameUrl, lastFrameError } = data.content as IMediaData;
          updateNodeData(nodeId, { url, status });
          if (status === ChunkStatus.SUCCESS && url && !generationRecorded && nodeType) {
            if (nodeData?.production) {
              updateNodeData(nodeId, {
                production: {
                  ...nodeData.production,
                  lastFrameUrl,
                  continuityError: lastFrameError,
                },
              });
            }
            generationRecorded = true;
            for (const resultUrl of new Set([url, ...(urls ?? [])].filter(Boolean))) {
              void canvasHistoryApi.recordGeneration(canvasId, {
                nodeId,
                nodeType,
                title: nodeData?.title || nodeId,
                model: nodeData?.config?.model,
                url: resultUrl,
              }).catch(() => undefined);
            }
          }
        }
        if (data.type === "msg_error") {
          updateNodeData(nodeId, {
            status: ChunkStatus.FAILED,
            error: data.error,
          });
        }
      },
    }).catch((error) => {
      if (!isCurrentRequest()) return;
      updateNodeData(nodeId, {
        status: ChunkStatus.FAILED,
        error: error instanceof Error ? error.message : String(error),
      });
    }).finally(() => {
      if (abortControllersRef.current.get(nodeId) === abortController) {
        abortControllersRef.current.delete(nodeId);
      }
    });
  }, [canvasId, nodeType, nodeData, textNodes, imageNodes, subjectNodes, videoNodes, stageNodes, nodes, getNode, nodeId, updateNodeData, chat, isImageEditing, isOutpainting, isUpscaling, previousContinuityEdge, previousContinuityNode, hasOutgoingContinuity]);

  const stop = useCallback(() => {
    abortControllersRef.current.get(nodeId)?.abort();
    abortControllersRef.current.delete(nodeId);
    updateNodeData(nodeId, {
      status: ChunkStatus.FAILED,
      error: "已停止生成",
    });
  }, [nodeId, updateNodeData]);

  const optimizePrompt = useCallback(async () => {
    if (nodeType !== NodeType.ImageNode && nodeType !== NodeType.VideoNode) return;
    const parts = (await editorRef.current?.getEditor()) ?? [];
    const prompt = parts
      .map((part) => typeof part === "string" ? part : part.type === "text" ? part.text : "")
      .filter(Boolean)
      .join("\n");
    const references = textNodes.map((node) => node.data.text?.trim()).filter(Boolean);
    const content = [
      references.length ? `参考资料：\n${references.map((text, index) => `[${index + 1}] ${text}`).join("\n\n")}` : "",
      prompt,
    ].filter(Boolean).join("\n\n");
    if (!content.trim()) {
      setOptimizationError("请先输入提示词或连接文本参考");
      return;
    }
    const model = getTextModel();
    if (!model || !isModelReady(model)) {
      setOptimizationError("未配置可用的文本模型，请先在模型配置中完善");
      return;
    }

    optimizeAbortRef.current?.abort();
    const abortController = new AbortController();
    optimizeAbortRef.current = abortController;
    setIsOptimizing(true);
    setOptimizationError("");
    let optimized = "";
    let streamError = "";
    try {
      await sseFetch({
        url: "/pipeline/chat",
        body: JSON.stringify({
          modelId: model.id,
          scene: nodeType === NodeType.ImageNode ? TextScene.Image : TextScene.Video,
          messages: [{
            role: "user",
            content: `请在保持创作意图的前提下优化以下内容，保留 [角色]、[场景] 标记和已有时间段：\n\n${content}`,
          }],
        }),
        abortController,
        cb: (event) => {
          if (event.type === "msg_chunk") {
            optimized += event.content as string;
            editorRef.current?.replaceText(optimized);
          }
          if (event.type === "msg_error") {
            streamError = String(event.error || "提示词优化失败");
            setOptimizationError(streamError);
          }
        },
      });
      if (!optimized.trim() && !streamError) {
        setOptimizationError("模型未返回优化结果，请重试");
      }
    } catch (error) {
      if (!abortController.signal.aborted) {
        setOptimizationError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (optimizeAbortRef.current === abortController) {
        optimizeAbortRef.current = null;
        setIsOptimizing(false);
      }
    }
  }, [nodeType, textNodes]);

  useEffect(() => () => optimizeAbortRef.current?.abort(), []);

  return { editorRef, submit, stop, disabled, setIsEmpty, imageNodes, videoNodes, subjectNodes, optimizePrompt, isOptimizing, optimizationError };
};

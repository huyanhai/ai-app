import { Node } from "@xyflow/react";
import { IMediaData } from "backend/src/common/utils/ai-stream-utils";
import { TextScene } from "backend/src/common/utils/text-scene";

export type TRatio = `${number}:${number}`;

// 导演工具箱选择（相机 / 运镜 / 配色 / 风格）
export type TPaletteSelection = {
  name: string;
  colors: string[];
};

export type TNodeToolbox = {
  camera?: {
    camera?: string; // 相机
    lens?: string; // 镜头
    focal?: string; // 焦距
    aperture?: string; // 光圈
  };
  movement?: string; // 运镜名称
  palette?: string | TPaletteSelection; // 配色方案名称与色值
  style?: string; // 风格名称
};

export enum Placement {
  Top = "top",
  Bottom = "bottom",
}

export enum NodeType {
  TextNode = "textNode",
  ImageNode = "imageNode",
  VideoNode = "videoNode",
  AudioNode = "audioNode",
  TimelineNode = "timelineNode",
  SubjectNode = "subjectNode",
  CameraNode = "cameraNode",
  PaletteNode = "paletteNode",
  StyleNode = "styleNode",
  MovementNode = "movementNode",
  StageNode = "stageNode",
  ShotTableNode = "shotTableNode",
  Group = "group",
}

export enum VideoModeType {
  // 文生视频
  TextToVideo = "textToVideo",
  // 图生成视频
  ImageToVideo = "imageToVideo",
  // 首尾帧生成视频
  FirstAndLastFrameToVideo = "firstAndLastFrameToVideo",
}

export type TNodeBase = {
  title?: string; // 节点标题（创建时自动编号，如 图片 1）
  canvasCover?: boolean; // 是否为当前画布封面
  labelColor?: string; // 节点右上角标签色
  draftText?: string; // 生成卡片中尚未提交的输入内容
  draftState?: string; // 生成卡片中包含 @ 引用的编辑器状态
  config?: {
    ratio?: TRatio; // 比例
    videoMode?: VideoModeType; // 生图模式
    duration?: number; // 视频时长
    durationTouched?: boolean; // 是否手动修改视频时长
    ratioTouched?: boolean; // 是否手动修改画面比例
    firstFrameUrl?: string; // 首帧图片
    lastFrameUrl?: string; // 尾帧图片
    resolution?: string; // 清晰度
    count?: number; // 生成数量
    model?: string; // 模型
    scene?: TextScene; // 文本节点生成场景
    toolbox?: TNodeToolbox; // 导演工具箱选择
    edit?: boolean; // 基于当前图片进行智能改图
  };
  production?: {
    kind?: string;
    previzScope?: "sequence" | "shot";
    reviewStatus?: "pending" | "approved";
    previzRequired?: boolean;
    prompt?: string;
    stale?: boolean;
    sourceHash?: string;
    taskId?: string;
    lastFrameUrl?: string;
    continuityError?: string;
    continuity?: {
      previousVideoId?: string;
      prompt: string;
    };
    outgoingContinuity?: {
      nextVideoId?: string;
      prompt: string;
    };
  };
};

export type TNodeTextData = {
  text: string;
  bg?: string; // 背景色（选中工具条可切换）
  status?: IMediaData["status"]; // 生成状态
  error?: string; // 生成失败原因
} & TNodeBase;

export type TNodeImageData = {
  url: string;
  status?: IMediaData["status"];
  error?: string;
  editMarkers?: TImageEditMarker[];
  editPast?: TImageEditMarker[][];
  editFuture?: TImageEditMarker[][];
  editPrompt?: string;
  outpaintPrompt?: string;
  outpaintRatio?: string;
  outpaintWidth?: number;
  outpaintHeight?: number;
  outpaintZoom?: number;
  outpaintX?: number;
  outpaintY?: number;
  upscaleResolution?: string;
  upscaleDetail?: number;
  preset?: string;
} & TNodeBase;

export type TImageEditMarker = {
  id: string;
  type: "pin" | "rectangle";
  x: number;
  y: number;
  width?: number;
  height?: number;
  note?: string;
};

// 音频生成节点数据
export type TNodeAudioData = {
  url?: string;
  status?: IMediaData["status"];
  error?: string;
} & TNodeBase;

// 时间线节点数据
export type TNodeTimelineData = TNodeBase;

// 主体节点数据
export type TNodeSubjectData = {
  name: string;
  description?: string;
  url?: string;
  voiceUrl?: string;
} & TNodeBase;

export type TNodeToolboxData = TNodeBase;

// 导演台（外部）节点数据
export type TNodeStageData = TNodeBase;

export type TNodeShotTableData = {
  shots: {
    id: string;
    sceneId: string;
    sceneTitle: string;
    title: string;
    description: string;
    movement: string;
    duration: number;
    visualPrompt?: string;
    motionPrompt?: string;
    transitionFromPrevious?: {
      mode: "continuous" | "cut";
      rationale: string;
      bridge: string;
      previousOutro: string;
      currentIntro: string;
      cameraPath: string;
      consistency: string;
    };
  }[];
} & TNodeBase;

export type TNodeGroupData = TNodeBase;

// 文本生成节点
export type TNodeText = Node<TNodeTextData>;

// 图片生成节点
export type TNodeImage = Node<TNodeImageData>;

// 音频生成节点
export type TNodeAudio = Node<TNodeAudioData>;

// 时间线节点
export type TNodeTimeline = Node<TNodeTimelineData>;

// 主体节点
export type TNodeSubject = Node<TNodeSubjectData>;

export type TDirectorNode = Node<TNodeToolboxData>;

// 导演台节点
export type TNodeStage = Node<TNodeStageData>;

export type TNodeShotTable = Node<TNodeShotTableData>;

export type TNodeGroup = Node<TNodeGroupData>;

export type TAllNodes =
  | TNodeText
  | TNodeImage
  | TNodeAudio
  | TNodeTimeline
  | TNodeSubject
  | TDirectorNode
  | TNodeStage
  | TNodeShotTable
  | TNodeGroup;

export type TSendMessageContent = {
  type: string;
  text?: string;
  image_url?: string | { url: string };
  video_url?: string | { url: string };
  [key: string]: unknown;
};

export type GenerationKind = "image" | "video" | "music" | "audio";

export type GenerationConfig = {
  ratio?: string;
  resolution?: string;
  count?: number;
  duration?: number;
  referenceUrls?: string[];
};

export type GenerationInput = {
  workspaceId?: string;
  kind: GenerationKind;
  prompt: string;
  modelId: string;
  modelName: string;
  config: GenerationConfig;
  referenceUrl?: string;
};

export type GenerationJob = GenerationInput & {
  id: string;
  status: "pending" | "running" | "succeeded" | "failed";
  urls: string[];
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type GenerationWorkspaceSummary = {
  id: string;
  title: string;
  previewUrl?: string;
  previewKind?: GenerationKind;
  createdAt: string;
  updatedAt: string;
};

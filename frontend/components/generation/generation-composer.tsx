"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { ArrowUp, AudioLines, Box, Check, ChevronDown, Clock3, Image, Images, LoaderCircle, Music2, Plus, Scan, Video, X } from "lucide-react";
import { ModelCategory } from "@/components/models/types";
import { isModelReady, useModelStore } from "@/store/model-store";
import { createGeneration, generationMediaUrl, uploadGenerationAsset } from "./api";
import type { GenerationConfig, GenerationInput, GenerationJob, GenerationKind } from "./types";

const KIND_OPTIONS = [
  { value: "image" as const, label: "图片生成", icon: Image },
  { value: "video" as const, label: "视频生成", icon: Video },
  { value: "music" as const, label: "音乐生成", icon: Music2 },
  { value: "audio" as const, label: "音频生成", icon: AudioLines },
];
const DEFAULT_RATIOS = ["1:1", "3:4", "16:9", "4:3", "9:16"];
const MAX_REFERENCES = 8;
const toolbarButton = "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-white/80 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-sky-300 data-popup-open:bg-white/10";

const defaultConfig = (kind: GenerationKind): GenerationConfig => kind === "image"
  ? { ratio: "1:1", resolution: "2K", count: 4 }
  : kind === "video" ? { ratio: "16:9", resolution: "720P", duration: 5 } : {};
const referencesOf = (value?: GenerationInput) => [...new Set([
  value?.referenceUrl, ...(value?.config.referenceUrls ?? []),
].filter((url): url is string => Boolean(url)))].slice(0, MAX_REFERENCES);
const readFile = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error("参考图读取失败"));
  reader.readAsDataURL(file);
});

export type GenerationComposerHandle = {
  setValue: (input: GenerationInput) => void;
  setPrompt: (prompt: string) => void;
  addReference: (url: string) => void;
  focus: () => void;
};

function ComposerMenu({ label, trigger, children, open, onOpenChange, className = "" }: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  className?: string;
}) {
  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    <Popover.Trigger aria-label={label} className={toolbarButton}>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Positioner side="top" align="start" sideOffset={12} collisionPadding={12} className="z-50">
        <Popover.Popup aria-label={label} className={`max-h-[min(480px,var(--available-height))] max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl border border-white/[0.06] bg-[#252525] p-4 text-sm text-white shadow-2xl outline-none ${className}`}>
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

function RatioShape({ ratio }: { ratio: string }) {
  const [width, height] = ratio.split(":").map(Number);
  if (!width || !height) return <Scan size={17} aria-hidden="true" />;
  const max = Math.max(width || 1, height || 1);
  return <span aria-hidden="true" className="block rounded-[2px] border border-current" style={{ width: Math.max(8, width / max * 17), height: Math.max(8, height / max * 17) }} />;
}

const GenerationComposer = forwardRef<GenerationComposerHandle, {
  initialValue?: GenerationInput;
  workspaceId?: string;
  onCreated: (job: GenerationJob) => void;
  className?: string;
}>(function GenerationComposer({ initialValue, workspaceId, onCreated, className = "" }, ref) {
  const [kind, setKind] = useState<GenerationKind>(initialValue?.kind ?? "image");
  const [prompt, setPrompt] = useState(initialValue?.prompt ?? "");
  const [modelId, setModelId] = useState(initialValue?.modelId ?? "");
  const [config, setConfig] = useState<GenerationConfig>({ ...defaultConfig(initialValue?.kind ?? "image"), ...initialValue?.config });
  const [referenceUrls, setReferenceUrls] = useState<string[]>(() => referencesOf(initialValue));
  const [openMenu, setOpenMenu] = useState<"kind" | "model" | "settings" | "count" | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [valueRevision, setValueRevision] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const uploadVersion = useRef(0);
  const uploadLock = useRef(false);
  const submitLock = useRef(false);
  const dragDepth = useRef(0);
  const models = useModelStore((state) => state.models);
  const defaults = useModelStore((state) => state.defaults);
  const loaded = useModelStore((state) => state.loaded);
  const loadModels = useModelStore((state) => state.loadModels);

  useEffect(() => { void loadModels(); }, [loadModels]);
  useEffect(() => () => { uploadVersion.current += 1; }, []);

  const category = kind === "image" ? ModelCategory.Image : kind === "video" ? ModelCategory.Video : ModelCategory.Audio;
  const availableModels = useMemo(() => {
    const candidates = models.filter((model) => model.enabled && model.category === category);
    if (kind !== "audio" && kind !== "music") return candidates;
    const filtered = candidates.filter((model) => /music|音乐/i.test(`${model.name} ${model.modelId}`) === (kind === "music"));
    return filtered.length ? filtered : candidates;
  }, [category, kind, models]);
  const selectedModel = availableModels.find((model) => model.id === modelId);
  const selectedKind = KIND_OPTIONS.find((item) => item.value === kind) ?? KIND_OPTIONS[0];
  const KindIcon = selectedKind.icon;
  const mediaKind = kind === "image" || kind === "video";
  const modelParams = selectedModel?.params as { resolutions?: string[]; ratios?: string[]; maxCount?: number; durations?: number[]; formats?: string[]; supportReference?: boolean } | undefined;
  const supportsReference = mediaKind && modelParams?.supportReference !== false;
  const ratios = modelParams?.ratios?.length ? modelParams.ratios : DEFAULT_RATIOS;
  const resolutions = modelParams?.resolutions?.length ? modelParams.resolutions : [kind === "image" ? "2K" : "720P"];
  const durations = modelParams?.durations?.length ? modelParams.durations : [4, 5, 10, 15];
  const maxCount = Math.max(1, Math.min(8, Math.floor(modelParams?.maxCount ?? 4)));

  useEffect(() => {
    if (!loaded) return;
    const next = availableModels.find((model) => model.id === modelId)
      ?? availableModels.find((model) => model.id === defaults[category]) ?? availableModels[0];
    if ((next?.id ?? "") !== modelId) setModelId(next?.id ?? "");
  }, [availableModels, category, defaults, loaded, modelId]);

  useEffect(() => {
    if (!loaded || !mediaKind) return;
    setConfig((current) => ({
      ...current,
      resolution: current.resolution && resolutions.includes(current.resolution) ? current.resolution : resolutions[0],
      ratio: current.ratio && ratios.includes(current.ratio) ? current.ratio : ratios[0],
      count: kind === "image" ? Math.max(1, Math.min(Number.isFinite(current.count) ? Math.floor(current.count!) : 4, maxCount)) : current.count,
      duration: kind === "video" && (!current.duration || !durations.includes(current.duration)) ? durations[0] : current.duration,
    }));
  }, [kind, loaded, selectedModel?.id, valueRevision]);

  const cancelUpload = () => {
    uploadVersion.current += 1;
    uploadLock.current = false;
    setUploading(false);
  };
  useImperativeHandle(ref, () => ({
    setValue(input) {
      cancelUpload();
      setKind(input.kind);
      setPrompt(input.prompt);
      setModelId(input.modelId);
      setConfig({ ...defaultConfig(input.kind), ...input.config });
      setValueRevision((current) => current + 1);
      setReferenceUrls(referencesOf(input));
      setOpenMenu(null);
      setError("");
      textareaRef.current?.focus();
    },
    addReference(url) {
      if (!supportsReference) {
        setError("当前模型不支持参考图，请选择支持参考图的模型");
        return;
      }
      setReferenceUrls((current) => [...new Set([...current, url])].slice(0, MAX_REFERENCES));
      textareaRef.current?.focus();
    },
    setPrompt(value) { setPrompt(value); textareaRef.current?.focus(); },
    focus() { textareaRef.current?.focus(); },
  }));

  const uploadReferences = async (files: File[]) => {
    if (!files.length || uploadLock.current) return;
    if (!supportsReference) { setError("当前模型不支持参考图"); return; }
    const images = files.filter((file) => file.type.startsWith("image/"));
    if (!images.length) { setError("参考素材仅支持图片"); return; }
    const remaining = MAX_REFERENCES - referenceUrls.length;
    if (remaining <= 0) { setError(`最多添加 ${MAX_REFERENCES} 张参考图`); return; }
    const version = ++uploadVersion.current;
    uploadLock.current = true;
    setUploading(true);
    setError(files.length > remaining ? `最多添加 ${MAX_REFERENCES} 张参考图，已选取前 ${remaining} 张` : "");
    const results = await Promise.allSettled(images.slice(0, remaining).map(async (file) => uploadGenerationAsset(await readFile(file))));
    if (version !== uploadVersion.current) return;
    const urls = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
    setReferenceUrls((current) => [...new Set([...current, ...urls])].slice(0, MAX_REFERENCES));
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") setError(failed.reason instanceof Error ? failed.reason.message : "参考图上传失败，请重试");
    uploadLock.current = false;
    setUploading(false);
  };

  const submit = async () => {
    if (!prompt.trim() || submitLock.current || uploadLock.current) return;
    if (!selectedModel || !isModelReady(selectedModel)) { setError("请先在模型配置中启用并完善对应模型"); return; }
    if (referenceUrls.length && !supportsReference) { setError("当前模型不支持参考图，请移除参考图或切换模型"); return; }
    submitLock.current = true;
    setSubmitting(true);
    setError("");
    try {
      const { referenceUrls: _previousReferences, ...settings } = config;
      const job = await createGeneration({
        workspaceId,
        kind, prompt: prompt.trim(), modelId: selectedModel.id, modelName: selectedModel.name,
        config: { ...settings, ...(referenceUrls.length ? { referenceUrls } : {}) },
        referenceUrl: referenceUrls[0],
      });
      onCreated(job);
      setPrompt("");
      setReferenceUrls([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建生成任务失败");
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  const menuProps = (name: NonNullable<typeof openMenu>) => ({
    open: openMenu === name,
    onOpenChange: (open: boolean) => setOpenMenu(open ? name : null),
  });
  const uploadButton = <button type="button" aria-label="上传参考图" title={supportsReference ? "上传参考图，也支持拖放和粘贴" : "当前模型不支持参考图"} disabled={uploading || !supportsReference} onClick={() => fileRef.current?.click()} className="flex h-16 w-12 shrink-0 -rotate-[8deg] cursor-pointer items-center justify-center rounded-sm border border-white/[0.03] bg-white/[0.055] text-white/45 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300 disabled:cursor-not-allowed disabled:opacity-35">
    {uploading ? <LoaderCircle size={18} className="animate-spin" /> : <Plus size={20} />}
  </button>;

  return <div className={className}>
    <div
      onDragEnter={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); dragDepth.current += 1; setDragging(true); } }}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
      onDrop={(event) => { event.preventDefault(); dragDepth.current = 0; setDragging(false); void uploadReferences(Array.from(event.dataTransfer.files)); }}
      className={`relative rounded-[24px] border bg-gradient-to-b from-[#1b1b1b] to-[#222222] p-4 transition-colors sm:p-5 ${dragging ? "border-sky-300 bg-sky-300/10" : "border-white/[0.07] focus-within:border-white/15"}`}
    >
      <input ref={fileRef} type="file" multiple accept="image/*" className="hidden" onChange={(event) => { void uploadReferences(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      {referenceUrls.length > 0 && <div aria-label="参考图片" className="mb-3 flex gap-3 overflow-x-auto px-1 pb-2 pt-1">
        {referenceUrls.map((url, index) => <div key={url} className="group relative size-16 shrink-0">
          <img src={generationMediaUrl(url)} alt={`参考图 ${index + 1}`} className="size-16 rounded-lg border border-white/10 object-cover" />
          <span className="absolute bottom-1 left-1 rounded bg-black/50 px-1 text-[10px] text-white/80">{index + 1}</span>
          <button type="button" aria-label={`移除参考图 ${index + 1}`} onClick={() => { cancelUpload(); setReferenceUrls((current) => current.filter((item) => item !== url)); }} className="absolute -right-1 -top-1 flex size-5 cursor-pointer items-center justify-center rounded-full bg-[#444] text-white hover:bg-[#666] focus-visible:outline-2 focus-visible:outline-sky-300"><X size={11} /></button>
        </div>)}
        {referenceUrls.length < MAX_REFERENCES && supportsReference && uploadButton}
      </div>}
      <div className="flex min-h-20 items-start gap-5 px-1">
        {mediaKind && !referenceUrls.length && uploadButton}
        <textarea
          ref={textareaRef}
          aria-label="提示词"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onPaste={(event) => { const files = Array.from(event.clipboardData.items).filter((item) => item.kind === "file" && item.type.startsWith("image/")).flatMap((item) => { const file = item.getAsFile(); return file ? [file] : []; }); if (files.length) { event.preventDefault(); void uploadReferences(files); } }}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void submit(); } }}
          placeholder={kind === "image" ? "上传参考图、输入文字，描述你想生成的图片。" : kind === "video" ? "上传参考图或输入文字，描述你想生成的视频。" : kind === "music" ? "输入音乐风格、情绪、乐器和节奏，描述你想生成的音乐。" : "输入需要生成的台词、声音或音频内容。"}
          className="h-20 min-w-0 flex-1 resize-none bg-transparent py-0 text-sm leading-6 text-white/90 outline-none placeholder:text-white/30"
        />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-0.5 sm:gap-1">
        <ComposerMenu label="创作类型" {...menuProps("kind")} trigger={<><KindIcon size={15} className="text-[#62c7f2]" /><span className="text-[#62c7f2]">{selectedKind.label}</span><ChevronDown size={12} className="text-[#62c7f2]" /></>} className="w-56 p-2">
          <p className="px-3 py-2 text-xs text-white/35">创作类型</p>
          {KIND_OPTIONS.map((item) => <button type="button" key={item.value} aria-pressed={kind === item.value} onClick={() => { cancelUpload(); setKind(item.value); setConfig(defaultConfig(item.value)); setReferenceUrls([]); setOpenMenu(null); setError(""); }} className={`flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-3 text-left text-sm outline-none hover:bg-white/[0.06] focus-visible:bg-white/10 ${kind === item.value ? "bg-white/10" : "text-white/70"}`}><item.icon size={17} /><span className="flex-1">{item.label}</span>{kind === item.value && <Check size={15} />}</button>)}
        </ComposerMenu>
        <ComposerMenu label="模型" {...menuProps("model")} trigger={<><Box size={15} /><span className="max-w-[140px] truncate sm:max-w-[220px]">{selectedModel?.name ?? (loaded ? "未配置模型" : "加载模型中…")}</span></>} className="w-[440px] p-2">
          <p className="px-2 py-2 text-xs text-white/35">选择模型：{selectedModel?.name ?? "未选择"}</p>
          {availableModels.map((model) => <button type="button" key={model.id} aria-pressed={model.id === modelId} onClick={() => { setModelId(model.id); setOpenMenu(null); }} className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-3 text-left outline-none hover:bg-white/[0.06] focus-visible:bg-white/10 ${model.id === modelId ? "bg-white/10" : ""}`}>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.04] bg-white/[0.025]"><Box size={20} strokeWidth={1.5} /></span>
            <span className="min-w-0 flex-1"><span className="block truncate text-sm text-white/90">{model.name}</span>{model.description && <span className="mt-1 block truncate text-xs text-white/35">{model.description}</span>}</span>
            {model.id === modelId && <Check size={17} />}
          </button>)}
          {!availableModels.length && <p className="px-3 py-5 text-center text-xs text-white/35">暂无该类型的启用模型</p>}
        </ComposerMenu>
        {mediaKind && <ComposerMenu label="画面比例和分辨率" {...menuProps("settings")} trigger={<><Scan size={14} /><span>{config.ratio} · {config.resolution}</span></>} className="w-[480px]">
          <fieldset>
            <legend className="mb-3 text-xs text-white/40">画面比例</legend>
            <div className="grid gap-1 rounded-xl bg-white/[0.06] p-1" style={{ gridTemplateColumns: `repeat(${Math.min(ratios.length, 9)}, minmax(0, 1fr))` }}>
              {ratios.map((ratio) => <label key={ratio} className={`relative flex min-h-14 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg text-[11px] text-white/80 transition-colors hover:bg-white/5 has-focus-visible:ring-2 has-focus-visible:ring-sky-300 ${config.ratio === ratio ? "bg-white/10" : ""}`}>
                <input type="radio" name="generation-ratio" value={ratio} checked={config.ratio === ratio} onChange={() => setConfig((current) => ({ ...current, ratio }))} className="absolute inset-0 size-full cursor-pointer opacity-0" />
                <RatioShape ratio={ratio} />{ratio}
              </label>)}
            </div>
          </fieldset>
          <fieldset className="mt-5">
            <legend className="mb-3 text-xs text-white/40">分辨率</legend>
            <div className="flex gap-1 rounded-xl bg-white/[0.06] p-1">{resolutions.map((resolution) => <label key={resolution} className={`relative flex min-h-9 flex-1 cursor-pointer items-center justify-center rounded-lg text-xs text-white/85 hover:bg-white/5 has-focus-visible:ring-2 has-focus-visible:ring-sky-300 ${config.resolution === resolution ? "bg-white/10" : ""}`}><input type="radio" name="generation-resolution" value={resolution} checked={config.resolution === resolution} onChange={() => setConfig((current) => ({ ...current, resolution }))} className="absolute inset-0 size-full cursor-pointer opacity-0" />{resolution}</label>)}</div>
          </fieldset>
        </ComposerMenu>}
        {mediaKind && <ComposerMenu label={kind === "image" ? "选择生成数量" : "视频时长"} {...menuProps("count")} trigger={kind === "image" ? <><Images size={15} /><span>{config.count}张</span></> : <><Clock3 size={15} /><span>{config.duration}s</span></>} className="w-80">
          <p className="mb-3 text-xs text-white/40">{kind === "image" ? "选择生成数量" : "视频时长"}</p>
          <div className="flex gap-0.5 rounded-xl bg-white/[0.06] p-1">
            {(kind === "image" ? Array.from({ length: maxCount }, (_, index) => index + 1) : durations).map((value) => <label key={value} className={`relative flex min-h-9 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-lg text-xs text-white/85 hover:bg-white/5 has-focus-visible:ring-2 has-focus-visible:ring-sky-300 ${(kind === "image" ? config.count : config.duration) === value ? "bg-white/10" : ""}`}><input type="radio" name="generation-count" value={value} checked={(kind === "image" ? config.count : config.duration) === value} onChange={() => { setConfig((current) => ({ ...current, [kind === "image" ? "count" : "duration"]: value })); setOpenMenu(null); }} className="absolute inset-0 size-full cursor-pointer opacity-0" />{value}{kind === "video" ? "s" : ""}</label>)}
          </div>
        </ComposerMenu>}
        {kind === "music" && <span className={`${toolbarButton} cursor-default`}><Clock3 size={15} />智能时长</span>}
        {kind === "audio" && modelParams?.formats?.[0] && <span className={`${toolbarButton} cursor-default uppercase`}>{modelParams.formats[0]}</span>}
        <button type="button" aria-label="生成" title="生成（Enter），Shift+Enter 换行" disabled={!prompt.trim() || submitting || uploading} onClick={() => void submit()} className="ml-auto flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-[#171717] transition-colors hover:bg-white/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-white/25">
          {submitting ? <LoaderCircle size={16} className="animate-spin" /> : <ArrowUp size={19} strokeWidth={2.5} />}
        </button>
      </div>
      {dragging && <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[24px] border border-sky-300/60 bg-[#1b1b1b]/95 text-sm text-sky-200">松开以添加参考图</div>}
    </div>
    {(error || (loaded && !selectedModel)) && <p role="alert" className="mt-2 px-3 text-xs text-red-300/80">{error || "请先在模型配置中添加并启用对应模型"}</p>}
  </div>;
});

export default GenerationComposer;

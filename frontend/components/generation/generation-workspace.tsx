"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowDown, Copy, Download, ImagePlus, LoaderCircle, PencilLine, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import { Popover } from "@base-ui/react/popover";
import GenerationComposer, { type GenerationComposerHandle } from "./generation-composer";
import GenerationPreview from "./generation-preview";
import { createGeneration, generationMediaUrl } from "./api";
import { downloadGenerationMedia } from "./generation-media";
import { useGenerationJobs } from "./use-generation-jobs";
import type { GenerationInput, GenerationJob, GenerationKind } from "./types";

const jobInput = (job: GenerationJob): GenerationInput => ({
  kind: job.kind, prompt: job.prompt, modelId: job.modelId, modelName: job.modelName,
  config: job.config, referenceUrl: job.referenceUrl,
});
const dateKey = (date: string) => new Date(date).toLocaleDateString("sv-SE");
const dateLabel = (date: string) => dateKey(date) === dateKey(new Date().toISOString()) ? "今天" : new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(new Date(date));
const metadata = (job: GenerationJob) => [job.modelName, job.config.ratio, job.config.resolution].filter(Boolean).join("  ·  ");
const KINDS: { value: GenerationKind | "all"; label: string }[] = [
  { value: "all", label: "全部创作" }, { value: "image", label: "图片" }, { value: "video", label: "视频" },
  { value: "music", label: "音乐" }, { value: "audio", label: "音频" },
];
const actionClass = "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-white/[0.07] px-3 text-xs text-white/75 transition-colors hover:bg-white/[0.13] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-400 disabled:cursor-wait disabled:opacity-40";

export default function GenerationWorkspace({ workspaceId }: { workspaceId: string }) {
  const { jobs, loading, error, refresh, updateJob, start } = useGenerationJobs(workspaceId);
  const composer = useRef<GenerationComposerHandle>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [kind, setKind] = useState<GenerationKind | "all">("all");
  const [preview, setPreview] = useState<{ id: string; index: number } | null>(null);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState<string | null>(null);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const previousCount = useRef(0);
  const visibleJobs = jobs.filter((job) => (kind === "all" || job.kind === kind) && `${job.prompt} ${job.modelName}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const previewJob = jobs.find((job) => job.id === preview?.id) ?? null;

  const scrollToBottom = (smooth = true) => {
    scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant" });
  };
  useEffect(() => {
    if (jobs.length !== previousCount.current) {
      previousCount.current = jobs.length;
      scrollToBottom(false);
    }
  }, [jobs.length]);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 2200);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const onCreated = (job: GenerationJob) => {
    setSearch(""); setKind("all"); setActionError(""); updateJob(job);
  };
  const edit = (job: GenerationJob) => { composer.current?.setValue(jobInput(job)); setPreview(null); };
  const useReference = (url: string) => { setPreview(null); composer.current?.addReference(url); };
  const regenerate = async (job: GenerationJob) => {
    if (creating) return;
    setCreating(job.id); setActionError("");
    try { onCreated(await createGeneration({ ...jobInput(job), workspaceId })); setPreview(null); }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : "创建生成任务失败"); }
    finally { setCreating(null); }
  };
  const download = async (job: GenerationJob, url: string, index: number) => {
    try { await downloadGenerationMedia(url, `创作-${job.id}-${index + 1}.png`); }
    catch { setActionError("图片下载失败，请重试"); }
  };
  const copyPrompt = async (job: GenerationJob) => {
    try { await navigator.clipboard.writeText(job.prompt); setNotice("提示词已复制"); }
    catch { setActionError("提示词复制失败，请重试"); }
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="absolute right-5 top-0 z-10 flex items-center gap-1 rounded-xl border border-white/[0.06] bg-[#171717] p-1 lg:right-16">
        {searchOpen && <input autoFocus aria-label="搜索创作" value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { setSearchOpen(false); setSearch(""); } }} placeholder="搜索提示词" className="h-7 w-40 bg-transparent px-2 text-xs text-white/80 outline-none placeholder:text-white/35" />}
        <button type="button" aria-label={searchOpen ? "关闭搜索" : "搜索创作"} onClick={() => { setSearchOpen(!searchOpen); setSearch(""); }} className="flex size-7 cursor-pointer items-center justify-center rounded-md text-white/65 hover:bg-white/10 hover:text-white">{searchOpen ? <X size={16} /> : <Search size={16} />}</button>
        <Popover.Root>
          <Popover.Trigger aria-label="筛选创作" className={`flex size-7 cursor-pointer items-center justify-center rounded-md hover:bg-white/10 ${kind === "all" ? "text-white/65" : "text-sky-400"}`}><SlidersHorizontal size={16} /></Popover.Trigger>
          <Popover.Portal><Popover.Positioner side="bottom" align="end" sideOffset={8} className="z-30"><Popover.Popup className="w-36 rounded-xl border border-white/10 bg-[#262626] p-1.5 text-xs text-white/70 shadow-xl outline-none">
            <div role="radiogroup" aria-label="创作类型筛选">{KINDS.map((item) => <button role="radio" aria-checked={kind === item.value} type="button" key={item.value} onClick={() => setKind(item.value)} className={`block w-full cursor-pointer rounded-lg px-3 py-2 text-left hover:bg-white/10 ${kind === item.value ? "bg-white/10 text-white" : ""}`}>{item.label}</button>)}</div>
          </Popover.Popup></Popover.Positioner></Popover.Portal>
        </Popover.Root>
      </div>
      <div ref={scroll} onScroll={() => { const element = scroll.current; if (element) setAwayFromBottom(element.scrollHeight - element.scrollTop - element.clientHeight > 100); }} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1440px] px-5 pb-12 pt-14 lg:px-16 lg:pt-12">
          {(error || actionError) && <div role="alert" className="mb-5 flex items-center justify-between gap-3 rounded-xl bg-red-400/[0.08] px-4 py-3 text-xs text-red-200/80"><span>{actionError || error}</span><button type="button" onClick={() => { setActionError(""); void refresh(); }} className="shrink-0 cursor-pointer px-2 py-1 hover:text-white">重试</button></div>}
          {loading ? <div aria-label="正在加载创作记录" className="grid grid-cols-2 gap-1 lg:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <div key={index} className="aspect-square animate-pulse rounded-lg bg-white/[0.04]" />)}</div> : visibleJobs.length ? <div className="space-y-8">
            {visibleJobs.map((job, jobIndex) => <section key={job.id} aria-label={`创作：${job.prompt}`}>
              {(jobIndex === 0 || dateKey(visibleJobs[jobIndex - 1].createdAt) !== dateKey(job.createdAt)) && <h2 className="mb-7 text-xl font-normal text-white/90">{dateLabel(job.createdAt)}</h2>}
              <div className="mb-3 flex flex-col gap-1.5 sm:flex-row sm:items-end sm:gap-4">
                <button type="button" title="使用提示词" onClick={() => { composer.current?.setValue({ ...jobInput(job), referenceUrl: undefined, config: { ...job.config, referenceUrls: [] } }); }} className="min-w-0 flex-1 cursor-pointer text-left"><p className="line-clamp-2 whitespace-pre-wrap text-sm leading-6 text-white/85 hover:text-white">{job.prompt}</p></button>
                <span className="shrink-0 text-[11px] leading-6 text-white/35">{metadata(job)}</span>
              </div>
              {job.urls.length > 0 ? <div className={`grid gap-1 ${job.kind === "image" ? "grid-cols-2 lg:grid-cols-[repeat(var(--result-count),minmax(0,1fr))]" : "grid-cols-1 sm:grid-cols-2"}`} style={{ "--result-count": Math.min(job.urls.length, 4) } as CSSProperties}>
                {job.urls.map((url, index) => <div key={`${url}-${index}`} className="group relative min-w-0 overflow-hidden rounded-sm bg-white/[0.035]">
                  {job.kind === "image" ? <>
                    <button type="button" aria-label={`预览图片 ${index + 1}`} onClick={() => setPreview({ id: job.id, index })} className="block w-full cursor-zoom-in"><img src={generationMediaUrl(url)} alt={`${job.prompt} ${index + 1}`} loading="lazy" className="max-h-[420px] w-full object-cover" style={{ aspectRatio: job.config.ratio?.replace(":", "/") || "1/1" }} /></button>
                    <div className="absolute right-2 top-2 flex gap-1 rounded-lg bg-black/65 p-1 opacity-100 backdrop-blur-sm transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                      <button type="button" aria-label={`下载图片 ${index + 1}`} onClick={() => void download(job, url, index)} className="flex size-7 cursor-pointer items-center justify-center rounded-md text-white/80 hover:bg-white/15"><Download size={15} /></button>
                      <button type="button" aria-label={`图片 ${index + 1} 用作参考图`} onClick={() => useReference(url)} className="flex size-7 cursor-pointer items-center justify-center rounded-md text-white/80 hover:bg-white/15"><ImagePlus size={15} /></button>
                    </div>
                  </> : job.kind === "video" ? <video src={generationMediaUrl(url)} controls playsInline className="aspect-video w-full bg-black" /> : <div className="p-4"><audio src={generationMediaUrl(url)} controls className="w-full" /></div>}
                </div>)}
              </div> : <div className="grid grid-cols-2 gap-1 lg:grid-cols-[repeat(var(--result-count),minmax(0,1fr))]" style={{ "--result-count": Math.min(job.config.count ?? 1, 4) } as CSSProperties}>
                {Array.from({ length: job.kind === "image" ? Math.min(job.config.count ?? 1, 8) : 1 }, (_, index) => <div key={index} className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-sm bg-white/[0.035] px-5 py-10 text-center" style={{ aspectRatio: job.kind === "image" ? job.config.ratio?.replace(":", "/") || "1/1" : "16/9", maxHeight: 360 }}>
                  {job.status === "failed" ? <><span className="text-sm text-white/60">生成失败</span><p className="line-clamp-3 text-xs leading-5 text-white/35">{job.error || "请重试生成"}</p></> : <><LoaderCircle size={22} className="animate-spin text-white/35" /><span className="text-xs text-white/45">{job.status === "pending" ? "等待生成" : "正在生成"}</span></>}
                </div>)}
              </div>}
              {job.urls.length > 0 && job.status === "failed" && <p role="status" className="mt-3 text-xs text-red-200/70">部分图片生成失败：{job.error || "请重试"}</p>}
              {job.urls.length > 0 && job.status === "running" && <p role="status" className="mt-3 flex items-center gap-2 text-xs text-white/45"><LoaderCircle size={13} className="animate-spin" />其余结果生成中</p>}
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={() => edit(job)} className={actionClass}><PencilLine size={14} />重新编辑</button>
                <button type="button" disabled={creating !== null} onClick={() => void regenerate(job)} className={actionClass}>{creating === job.id ? <LoaderCircle size={14} className="animate-spin" /> : <RotateCcw size={14} />}重新生成</button>
                {(job.status === "failed" || job.status === "pending") && <button type="button" onClick={() => void start(job.id)} className={actionClass}>{job.status === "failed" ? "重试" : "继续生成"}</button>}
                <button type="button" aria-label="复制提示词" title="复制提示词" onClick={() => void copyPrompt(job)} className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-white/40 hover:bg-white/10 hover:text-white"><Copy size={14} /></button>
              </div>
            </section>)}
          </div> : <div className="flex min-h-[280px] flex-col items-center justify-center pt-16 text-center">
            <h1 className="text-2xl font-medium tracking-wide text-white/90">{jobs.length ? "没有找到相关创作" : "让想象，自由生长"}</h1>
            <p className="mt-3 text-sm text-white/35">{jobs.length ? "试试其他提示词，或调整筛选条件" : "输入文字或上传参考图，开始你的创作"}</p>
          </div>}
        </div>
      </div>
      <footer className="relative shrink-0 bg-gradient-to-t from-[#111111] via-[#111111] to-[#111111]/0 px-4 pb-6 pt-3 sm:px-5 lg:px-16">
        <div className="relative mx-auto w-full max-w-[1312px]">
          {awayFromBottom && <button type="button" aria-label="回到底部" onClick={() => scrollToBottom()} className="absolute -top-14 right-0 flex size-9 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#262626] text-white/65 shadow-lg hover:text-white"><ArrowDown size={16} /></button>}
          <GenerationComposer ref={composer} workspaceId={workspaceId} onCreated={onCreated} />
        </div>
      </footer>
      {notice && <div role="status" className="pointer-events-none absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-xl border border-white/10 bg-[#303030] px-4 py-2 text-xs text-white/80 shadow-lg">{notice}</div>}
      <GenerationPreview job={previewJob} index={preview?.index ?? 0} onIndexChange={(index) => setPreview((current) => current ? { ...current, index } : null)} onClose={() => setPreview(null)} onEdit={edit} onRegenerate={(job) => void regenerate(job)} onReference={useReference} />
    </div>
  );
}

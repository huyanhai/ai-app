"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, ImagePlus, LoaderCircle, PencilLine, RotateCcw, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { generationMediaUrl } from "./api";
import { downloadGenerationMedia } from "./generation-media";
import type { GenerationJob } from "./types";

type GenerationPreviewProps = {
  job: GenerationJob | null;
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onEdit: (job: GenerationJob) => void;
  onRegenerate: (job: GenerationJob) => void;
  onReference: (url: string) => void;
};

export default function GenerationPreview({ job, index, onIndexChange, onClose, onEdit, onRegenerate, onReference }: GenerationPreviewProps) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const count = job?.urls.length ?? 0;
  const selectedIndex = Math.max(0, Math.min(index, count - 1));
  const url = job?.urls[selectedIndex];

  useEffect(() => {
    if (!job) return;
    setError("");
  }, [job?.id]);

  const download = async () => {
    if (!url || !job || downloading) return;
    setDownloading(true);
    setError("");
    try {
      await downloadGenerationMedia(url, `image-${job.id}-${selectedIndex + 1}.png`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "图片下载失败，请稍后重试");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        showCloseButton={false}
        initialFocus={() => {
          returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          return closeRef.current;
        }}
        finalFocus={() => returnFocusRef.current?.isConnected ? returnFocusRef.current : true}
        className="flex h-[min(900px,calc(100dvh-32px))] w-[calc(100vw-32px)] max-w-[1440px] flex-col gap-0 overflow-hidden rounded-2xl border border-white/10 bg-[#111111] p-0 text-white shadow-2xl sm:max-w-[1440px] md:flex-row"
        onKeyDown={(event) => {
          if ((event.target as HTMLElement).matches("input, textarea, [contenteditable=true]")) return;
          if (event.key === "ArrowLeft" && selectedIndex > 0) {
            event.preventDefault();
            onIndexChange(selectedIndex - 1);
          }
          if (event.key === "ArrowRight" && selectedIndex < count - 1) {
            event.preventDefault();
            onIndexChange(selectedIndex + 1);
          }
        }}
      >
        <DialogTitle className="sr-only">图片预览</DialogTitle>
        <DialogDescription className="sr-only">使用左右方向键切换图片，按 Escape 返回创作。</DialogDescription>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-14 shrink-0 items-center px-4">
            <button ref={closeRef} type="button" aria-label="关闭图片预览" onClick={onClose} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm text-white/75 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"><ArrowLeft size={19} /><span className="hidden sm:inline">返回创作</span></button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center px-4 pb-3 md:px-8">
            {url && <img src={generationMediaUrl(url)} alt={`生成图片 ${selectedIndex + 1}`} className="max-h-full max-w-full rounded-xl object-contain" />}
          </div>
          <div className="flex h-14 shrink-0 items-center justify-center gap-3 pb-3 text-sm text-white/80">
            <button type="button" aria-label="上一张图片" disabled={selectedIndex === 0} onClick={() => onIndexChange(selectedIndex - 1)} className="flex size-8 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-white/10 disabled:cursor-default disabled:opacity-25 focus-visible:outline-2 focus-visible:outline-sky-300"><ChevronLeft size={19} /></button>
            <span aria-live="polite" className="min-w-12 text-center tabular-nums">{count ? selectedIndex + 1 : 0} / {count}</span>
            <button type="button" aria-label="下一张图片" disabled={selectedIndex >= count - 1} onClick={() => onIndexChange(selectedIndex + 1)} className="flex size-8 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-white/10 disabled:cursor-default disabled:opacity-25 focus-visible:outline-2 focus-visible:outline-sky-300"><ChevronRight size={19} /></button>
          </div>
        </div>

        {job && <aside className="flex max-h-[46%] shrink-0 flex-col overflow-y-auto border-t border-white/8 bg-[#141414] p-4 md:max-h-none md:w-80 md:border-l md:border-t-0 md:p-6 lg:w-[360px]">
          <div className="mb-5 flex items-center justify-between gap-3">
            <button type="button" disabled={downloading || !url} onClick={() => void download()} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm text-white/85 transition-colors hover:bg-white/10 disabled:cursor-wait disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-sky-300">{downloading ? <LoaderCircle size={17} className="animate-spin" /> : <Download size={17} />}下载</button>
            <button type="button" aria-label="关闭预览" onClick={onClose} className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-white/45 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"><X size={18} /></button>
          </div>
          {error && <p role="alert" className="mb-3 text-xs leading-5 text-red-300">{error}</p>}
          <div role="group" aria-label="选择图片" className="mb-6 flex shrink-0 gap-1.5 overflow-x-auto pb-1">
            {job.urls.map((thumbnail, thumbnailIndex) => <button key={`${thumbnail}-${thumbnailIndex}`} type="button" aria-label={`查看第 ${thumbnailIndex + 1} 张图片`} aria-pressed={selectedIndex === thumbnailIndex} onClick={() => onIndexChange(thumbnailIndex)} className={`size-16 shrink-0 cursor-pointer overflow-hidden rounded-lg border-2 transition-colors focus-visible:outline-2 focus-visible:outline-sky-300 ${selectedIndex === thumbnailIndex ? "border-white" : "border-transparent opacity-60 hover:opacity-100"}`}><img src={generationMediaUrl(thumbnail)} alt="" className="size-full object-cover" /></button>)}
          </div>
          <p className="mb-2 text-xs text-white/40">图片提示词</p>
          <p className="whitespace-pre-wrap break-words text-sm leading-6 text-white/85">{job.prompt}</p>
          <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-white/40">
            <span>{job.modelName}</span>
            {job.config.ratio && <span>{job.config.ratio}</span>}
            {job.config.resolution && <span>{job.config.resolution}</span>}
          </div>
          <button type="button" disabled={!url} onClick={() => { if (url) { onClose(); onReference(url); } }} className="mt-6 flex cursor-pointer items-center gap-2 rounded-xl bg-[#242424] px-4 py-3 text-left text-sm text-white/85 transition-colors hover:bg-[#303030] focus-visible:outline-2 focus-visible:outline-sky-300"><ImagePlus size={17} />用作参考图</button>
          <div className="mt-2 grid grid-cols-2 gap-2 md:mt-auto md:pt-6">
            <button type="button" onClick={() => { onClose(); onEdit(job); }} className="flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#242424] px-3 py-3 text-xs text-white/85 transition-colors hover:bg-[#303030] focus-visible:outline-2 focus-visible:outline-sky-300"><PencilLine size={15} />重新编辑</button>
            <button type="button" onClick={() => { onClose(); onRegenerate(job); }} className="flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#242424] px-3 py-3 text-xs text-white/85 transition-colors hover:bg-[#303030] focus-visible:outline-2 focus-visible:outline-sky-300"><RotateCcw size={15} />重新生成</button>
          </div>
        </aside>}
      </DialogContent>
    </Dialog>
  );
}

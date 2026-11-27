"use client";

import { useMemo, useState } from "react";
import { Copy, Download, Maximize2, Minimize2, RefreshCw, Video, X } from "lucide-react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

export type MediaHistoryItem = {
  id: string;
  url: string;
  createdAt?: string;
  model?: string;
};

export type MediaHistoryDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: MediaHistoryItem[];
  currentUrl: string;
  kind: "image" | "video";
  loading: boolean;
  error?: string;
  onRetry: () => void;
  onSelect: (item: MediaHistoryItem) => void;
  disabled?: boolean;
};

const copyImage = async (item: MediaHistoryItem) => {
  const response = await fetch(item.url);
  if (!response.ok) throw new Error("图片复制失败");
  const bitmap = await createImageBitmap(await response.blob());
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (value) => (value ? resolve(value) : reject(new Error("图片复制失败"))),
      "image/png",
    ),
  );
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
};

const downloadMedia = async (item: MediaHistoryItem, kind: "image" | "video") => {
  const anchor = document.createElement("a");
  anchor.download = `生成结果-${item.id}.${kind === "image" ? "png" : "mp4"}`;
  try {
    const response = await fetch(item.url);
    if (!response.ok) throw new Error("下载失败");
    const objectUrl = URL.createObjectURL(await response.blob());
    anchor.href = objectUrl;
    anchor.click();
    URL.revokeObjectURL(objectUrl);
  } catch {
    anchor.href = item.url;
    anchor.target = "_blank";
    anchor.rel = "noreferrer";
    anchor.click();
  }
};

const MediaPreview = ({
  item,
  kind,
  large = false,
}: {
  item: MediaHistoryItem;
  kind: "image" | "video";
  large?: boolean;
}) => (
  <div className={`relative aspect-video overflow-hidden bg-black/25 ${large ? "w-full" : ""}`}>
    {kind === "image" ? (
      <img
        src={item.url}
        alt=""
        className="h-full w-full object-contain"
        loading={large ? "eager" : "lazy"}
      />
    ) : (
      <video
        src={item.url}
        className="h-full w-full object-contain"
        muted
        preload="metadata"
        controls
        playsInline
      />
    )}
  </div>
);

const HistoryCard = ({
  item,
  kind,
  current,
  onSelect,
  disabled,
  large = false,
}: {
  item: MediaHistoryItem;
  kind: "image" | "video";
  current: boolean;
  onSelect: () => void;
  disabled: boolean;
  large?: boolean;
}) => {
  const model = item.model || "未知模型";

  return (
    <div
      className={`group overflow-hidden rounded-xl border bg-black/20 text-left transition-colors ${
        current
          ? "border-white/80 ring-1 ring-white/80"
          : "border-white/10 hover:border-white/35"
      }`}
    >
      <div className="relative">
        <MediaPreview item={item} kind={kind} large={large} />
        {kind === "image" && (
          <button
            type="button"
            aria-label={current ? "当前图片" : "切换到此历史图片"}
            aria-pressed={current}
            disabled={disabled || current}
            onClick={onSelect}
            className="absolute inset-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70 disabled:cursor-default"
          />
        )}
        <div className="pointer-events-none absolute left-2 top-2 max-w-[calc(100%-6.5rem)]">
          {current && (
            <span className="inline-block rounded-md bg-black/60 px-2 py-1 text-[11px] text-white backdrop-blur-sm group-hover:hidden">
              当前{kind === "video" ? "视频" : "图片"}
            </span>
          )}
          <span
            title={model}
            className={`${current ? "hidden" : "hidden opacity-0"} max-w-full truncate rounded-md bg-black/60 px-2 py-1 text-[11px] text-white/85 backdrop-blur-sm transition-opacity group-hover:block group-hover:opacity-100`}
          >
            {model}
          </span>
        </div>
        <div className="absolute right-2 top-2 z-10 flex items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          {kind === "image" && (
            <button
              type="button"
              aria-label="复制图片"
              title="复制图片"
              onClick={() => void copyImage(item).catch(() => undefined)}
              className="grid size-8 place-items-center rounded-lg bg-black/60 text-white/80 backdrop-blur-sm transition-colors hover:bg-black/80 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              <Copy size={15} />
            </button>
          )}
          <button
            type="button"
            aria-label={`下载${kind === "video" ? "视频" : "图片"}`}
            title={`下载${kind === "video" ? "视频" : "图片"}`}
            onClick={() => void downloadMedia(item, kind)}
            className="grid size-8 place-items-center rounded-lg bg-black/60 text-white/80 backdrop-blur-sm transition-colors hover:bg-black/80 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <Download size={15} />
          </button>
        </div>
        {kind === "video" && (
          <span className="absolute bottom-2 left-2 grid size-7 place-items-center rounded-full bg-black/55 text-white/85">
            <Video size={14} />
          </span>
        )}
      </div>
    </div>
  );
};

export default function MediaHistoryDialog({
  open,
  onOpenChange,
  items,
  currentUrl,
  kind,
  loading,
  error,
  onRetry,
  onSelect,
  disabled = false,
}: MediaHistoryDialogProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const uniqueItems = useMemo(
    () => [...new Map(items.filter((item) => item.url).map((item) => [item.url, item])).values()],
    [items],
  );
  const latest = uniqueItems[0];
  const earlier = uniqueItems.slice(1);
  const label = kind === "video" ? "视频" : "图片";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        className={`nodrag nopan nowheel overflow-hidden border-white/10 bg-[#19191b] p-0 text-white shadow-2xl ${
          fullscreen
            ? "h-[calc(100vh-32px)] max-w-[calc(100vw-32px)] sm:max-w-[calc(100vw-32px)]"
            : "h-[min(640px,calc(100vh-40px))] max-w-[min(768px,calc(100vw-32px))] sm:max-w-[min(768px,calc(100vw-32px))]"
        }`}
      >
        <div className="flex h-full min-h-0 flex-col">
          <header className="flex shrink-0 items-center justify-between border-b border-white/8 px-5 py-4">
            <div className="min-w-0">
              <DialogTitle className="text-base font-medium">历史记录 <span className="text-white/40">{uniqueItems.length}</span></DialogTitle>
              <DialogDescription className="mt-1 text-xs text-white/35">点击历史结果切换当前{label}，历史记录会保留在画布中</DialogDescription>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label={fullscreen ? "退出全屏" : "全屏查看"}
                title={fullscreen ? "退出全屏" : "全屏查看"}
                onClick={() => setFullscreen((value) => !value)}
                className="grid size-9 place-items-center rounded-lg text-white/55 transition-colors hover:bg-white/8 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              >
                {fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
              </button>
              <DialogClose
                aria-label="关闭历史记录"
                className="grid size-9 place-items-center rounded-lg text-white/55 transition-colors hover:bg-white/8 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <X size={18} />
              </DialogClose>
            </div>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {loading ? (
              <div className="flex min-h-56 items-center justify-center text-sm text-white/35">正在加载历史记录…</div>
            ) : error ? (
              <div className="flex min-h-56 flex-col items-center justify-center gap-3 text-center">
                <p className="text-sm text-red-200/75">{error}</p>
                <button
                  type="button"
                  onClick={onRetry}
                  className="inline-flex items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-xs text-white/75 transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <RefreshCw size={14} />
                  重试
                </button>
              </div>
            ) : !uniqueItems.length ? (
              <div className="flex min-h-56 items-center justify-center text-sm text-white/35">暂无历史{label}</div>
            ) : (
              <div className="space-y-6">
                {latest && (
                  <section aria-labelledby="media-history-current" className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 id="media-history-current" className="text-sm text-white/75">最新</h3>
                      {disabled && <span className="text-xs text-white/35">生成中，暂不可切换</span>}
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <HistoryCard
                        item={latest}
                        kind={kind}
                        current={latest.url === currentUrl}
                        disabled={disabled}
                        large
                        onSelect={() => {
                          if (disabled) return;
                          onSelect(latest);
                          onOpenChange(false);
                        }}
                      />
                    </div>
                  </section>
                )}

                {earlier.length > 0 && (
                  <section aria-labelledby="media-history-earlier" className="space-y-3">
                    <h3 id="media-history-earlier" className="text-sm text-white/45">更早</h3>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {earlier.map((item) => (
                        <HistoryCard
                          key={item.id}
                          item={item}
                          kind={kind}
                          current={item.url === currentUrl}
                          disabled={disabled}
                          onSelect={() => {
                            if (disabled) return;
                            onSelect(item);
                            onOpenChange(false);
                          }}
                        />
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

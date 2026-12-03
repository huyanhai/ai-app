"use client";

import { useState, type ReactNode } from "react";
import Image from "next/image";
import { ArrowUpRight, ChevronRight, Sparkles } from "lucide-react";

const suggestions = [
  { label: "电影感分镜", prompt: "设计一组电影感分镜：雨夜的宋代临水客栈，烛光照亮木桌上的信笺，青灰冷调，低饱和，真实自然材质。" },
  { label: "国风人物", prompt: "一位身着宋代素色长袍的青年，站在烟雨江南的木桥上，远处青山如黛，清雅低饱和，电影质感。" },
  { label: "电商产品海报", prompt: "设计一张高级香水产品海报，透明玻璃瓶放置在天然石台上，水面倒影，清晨柔光，留白构图。" },
  { label: "时尚人像", prompt: "一张杂志封面风格的时尚人像，独特服装设计，柔和自然光，细腻肤质，简洁背景，专业摄影。" },
  { label: "动画场景", prompt: "一座漂浮在云海中的奇幻小镇，温暖灯光，丰富细节，梦幻色彩，精致的三维动画电影风格。" },
];

const features = [
  { title: "短剧分镜", description: "从一个故事，开启画面", image: "ancient-cinematic.webp", prompt: suggestions[0].prompt, tone: "from-[#1c303c]" },
  { title: "自由画布", description: "串联灵感，自由创作", image: "vaporwave.jpg", tone: "from-[#163534]" },
  { title: "国风创作", description: "让东方美学跃然眼前", image: "song-dynasty.jpg", prompt: suggestions[1].prompt, tone: "from-[#302c24]" },
  { title: "电商设计", description: "为你的产品创造新视角", image: "product.jpg", prompt: suggestions[2].prompt, tone: "from-[#29232e]" },
  { title: "人像写真", description: "捕捉每一种独特气质", image: "fashion.jpg", prompt: suggestions[3].prompt, tone: "from-[#33272b]" },
  { title: "动画世界", description: "让天马行空的想象成真", image: "pixar-3d.jpg", prompt: suggestions[4].prompt, tone: "from-[#253332]" },
];

const inspirations = [
  { title: "烟雨江南", category: "国风美学", image: "song-dynasty.jpg", prompt: suggestions[1].prompt },
  { title: "光影叙事", category: "影视作品", image: "ancient-cinematic.webp", prompt: suggestions[0].prompt },
  { title: "梦境漫游", category: "动画动漫", image: "pixar-3d.jpg", prompt: suggestions[4].prompt },
  { title: "质感新生", category: "电商设计", image: "product.jpg", prompt: suggestions[2].prompt },
  { title: "街头电影", category: "影视作品", image: "hong-kong.jpg", prompt: "香港街头电影剧照，霓虹灯映在雨后的街道上，行人撑着透明雨伞，浓郁光影，35mm胶片质感。" },
  { title: "水墨山川", category: "国风美学", image: "ink-wash.jpg", prompt: "中国水墨山水画，云雾缭绕的群山与江面小舟，浓淡相宜的墨色，大片留白，宁静悠远。" },
  { title: "像素奇遇", category: "动画动漫", image: "pixel.jpg", prompt: "一座像素风格的奇幻城堡，日落时分，天空中漂浮着小岛，丰富的环境细节，复古游戏美术。" },
  { title: "香气与晨光", category: "电商设计", image: "ecommerce.jpg", prompt: "一组护肤品的电商视觉，奶油色背景，柔和晨光，水珠与绿叶，干净构图，细腻产品摄影。" },
];
const categories = ["精选", "影视作品", "动画动漫", "国风美学", "电商设计"];

export default function GenerationLanding({ children, tabs, onPrompt, onCanvas }: {
  children: ReactNode;
  tabs: ReactNode;
  onPrompt: (prompt: string) => void;
  onCanvas: () => void;
}) {
  const [category, setCategory] = useState("精选");
  const visibleInspirations = category === "精选" ? inspirations : inspirations.filter((item) => item.category === category);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="relative mx-auto w-full max-w-[1500px] px-5 pb-12 pt-7 lg:px-10 lg:pt-9">
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-80 bg-[radial-gradient(ellipse_at_top,rgba(39,108,137,0.10),transparent_70%)]" />
        <div className="relative mx-auto max-w-[1160px]">
          <h1 className="text-center text-2xl font-medium tracking-wide text-white/95 lg:text-[30px] lg:leading-10">你好，今天想要创作什么？</h1>
          <div className="mt-6 flex justify-center">{tabs}</div>
          <div className="mt-7">{children}</div>
          <div aria-label="创作灵感" className="mt-4 flex flex-wrap justify-center gap-2">
            {suggestions.map((item) => <button key={item.label} type="button" onClick={() => onPrompt(item.prompt)} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-full border border-white/[0.07] bg-white/[0.025] px-4 text-xs text-white/65 transition-colors hover:border-white/20 hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"><span className="text-white/35">/</span>{item.label}</button>)}
          </div>
        </div>

        <section aria-label="创作工具推荐" className="mt-10 grid gap-3 lg:grid-cols-[1.1fr_3fr]">
          <button type="button" onClick={() => onPrompt(suggestions[3].prompt)} className="group relative min-h-56 cursor-pointer overflow-hidden rounded-2xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 lg:min-h-0">
            <Image src="/production-styles/fashion.jpg" alt="" fill sizes="(min-width: 1024px) 25vw, 90vw" className="object-cover transition-transform duration-500 group-hover:scale-105 motion-reduce:transition-none" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/10 to-transparent" />
            <span className="absolute left-4 top-4 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[10px] text-white/90 backdrop-blur-md">灵感推荐</span>
            <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 p-5">
              <span><span className="block text-lg font-medium text-white">将想象，变成画面</span><span className="mt-1 block text-xs text-white/65">从灵感出发，探索创作的可能</span></span>
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm"><ArrowUpRight size={17} /></span>
            </div>
          </button>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
            {features.map((item) => <button key={item.title} type="button" onClick={() => item.prompt ? onPrompt(item.prompt) : onCanvas()} className={`group flex min-h-24 cursor-pointer items-center gap-3 overflow-hidden rounded-2xl bg-gradient-to-r ${item.tone} to-[#191919] p-1 text-left transition-colors hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-sky-300 lg:min-h-28`}>
              <span className="relative h-full min-h-24 w-[42%] shrink-0 overflow-hidden rounded-xl"><Image src={`/production-styles/${item.image}`} alt="" fill sizes="(min-width: 1280px) 10vw, 25vw" className="object-cover transition-transform duration-500 group-hover:scale-105 motion-reduce:transition-none" /></span>
              <span className="min-w-0 flex-1 py-3 pr-2"><span className="block text-sm font-medium text-white/90">{item.title}</span><span className="mt-2 block text-[11px] leading-5 text-white/35">{item.description}</span></span>
            </button>)}
          </div>
        </section>

        <section aria-label="探索创作灵感" className="mt-9">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
            <div role="group" aria-label="灵感分类" className="flex flex-wrap gap-1 sm:gap-3">
              {categories.map((item) => <button key={item} type="button" aria-pressed={category === item} onClick={() => setCategory(item)} className={`flex h-9 cursor-pointer items-center gap-2 rounded-full px-4 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-sky-300 ${category === item ? "bg-white/[0.07] font-medium text-white" : "text-white/45 hover:bg-white/[0.03] hover:text-white/80"}`}>{item === "精选" && <Sparkles size={15} className={category === item ? "text-sky-300" : ""} />}{item}</button>)}
            </div>
            <span className="flex items-center gap-1 text-[11px] text-white/30">选择灵感，开始创作<ChevronRight size={13} /></span>
          </div>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {visibleInspirations.map((item) => <button key={item.title} type="button" onClick={() => onPrompt(item.prompt)} className="group relative aspect-[4/3] cursor-pointer overflow-hidden rounded-2xl text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300">
              <Image src={`/production-styles/${item.image}`} alt="" fill sizes="(min-width: 1280px) 22vw, 42vw" loading="lazy" className="object-cover transition-transform duration-500 group-hover:scale-105 motion-reduce:transition-none" />
              <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
              <span className="absolute inset-x-0 bottom-0 flex items-center justify-between p-4"><span className="text-sm font-medium text-white/90">{item.title}</span><ArrowUpRight size={16} className="text-white/65" /></span>
            </button>)}
          </div>
        </section>
      </div>
    </div>
  );
}

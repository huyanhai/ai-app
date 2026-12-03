import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import motionCatalog = require('../stage/motion-catalog.json');
import type { StageAsset } from '../stage/stage-store.service';

type Motion = {
  id: string;
  name: string;
  description: string;
  source: 'preset' | 'mine';
  kind: 'action' | 'walk' | 'run';
  duration: number;
  motionAssetId?: string;
  motionUrl: string;
};

const presets: Motion[] = motionCatalog.map((motion) => ({
  id: motion.id, name: motion.name, description: motion.description, source: 'preset',
  kind: motion.motionUsage === 'path-traversal' ? motion.name.includes('跑') ? 'run' : 'walk' : 'action',
  duration: motion.name.includes('跑') ? 4 : motion.motionUsage === 'path-traversal' ? 6 : 4,
  motionAssetId: motion.id, motionUrl: `/api/motions/${motion.id}`,
}));

export function stageMotionLibrary(assets: StageAsset[]) {
  const importedCount = assets.filter((asset) => asset.type === 'motion').length;
  return { presetCount: presets.length, importedCount, total: presets.length + importedCount, searchTool: 'stage_search_motions' };
}

export function parseStageMotionSearchRequest(value: unknown) {
  const parsed = z.object({
    nodeId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    query: z.string().trim().max(300).default(''),
    kind: z.enum(['action', 'walk', 'run']).optional(),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(50).default(30),
  }).strict().safeParse(value);
  if (!parsed.success) throw new BadRequestException('动作检索参数无效，请提供导演台 nodeId、搜索词及有效的分页参数');
  return parsed.data;
}

export function searchStageMotions(assets: StageAsset[], request: ReturnType<typeof parseStageMotionSearchRequest>) {
  const imported: Motion[] = assets.filter((asset) => asset.type === 'motion').map((asset) => ({
    id: asset.id, name: asset.name, description: '我的动作', source: 'mine',
    kind: asset.name.includes('跑') ? 'run' : asset.name.includes('走') ? 'walk' : 'action',
    duration: asset.duration ?? 4, motionUrl: asset.url,
  }));
  const query = request.query.toLowerCase();
  const matches = [...presets, ...imported].filter((motion) =>
    (!request.kind || motion.kind === request.kind) && `${motion.name} ${motion.description}`.toLowerCase().includes(query));
  const items = matches.slice(request.offset, request.offset + request.limit);
  return {
    total: matches.length, offset: request.offset, items,
    nextOffset: request.offset + items.length < matches.length ? request.offset + items.length : null,
  };
}

import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { validateStageSnapshot } from '../stage/stage-store.service';

type JsonRecord = Record<string, any>;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const number = z.number().finite();
const point = z.tuple([number, number, number]);
const stageObject = z.object({
  id,
  type: z.enum(['camera', 'character', 'prop']).optional(),
  name: z.string().min(1).max(300).optional(),
  position: point.optional(), rotation: point.optional(), scale: point.optional(),
}).passthrough();
const settingsKeys = new Set(['environment', 'backgroundColor', 'groundColor', 'showGround', 'groundOpacity', 'exposure', 'showGrid', 'mainLight', 'fillLight', 'rimLight', 'background']);
const operationsSchema = z.array(z.discriminatedUnion('op', [
  z.object({ op: z.literal('upsert_object'), object: stageObject }).strict(),
  z.object({ op: z.literal('delete_object'), id }).strict(),
  z.object({ op: z.literal('update_settings'), patch: z.record(z.string(), z.unknown()) }).strict(),
  z.object({
    op: z.literal('set_timeline'),
    duration: number.min(0.001).max(3600).optional(),
    frameRate: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(50), z.literal(60)]).optional(),
    shots: z.array(z.object({ id, name: z.string().min(1).max(300), cameraId: id, image: z.string().optional(), duration: number.min(0.001).max(3600) }).strict()).max(1000).optional(),
  }).strict().refine((operation) => operation.duration !== undefined || operation.frameRate !== undefined || operation.shots !== undefined, '请提供时间轴设置'),
])).min(1).max(100);

const requestSchema = z.object({
  nodeId: id,
  expectedRevision: z.number().int().nonnegative(),
  mode: z.enum(['static', 'dynamic']).optional(),
  activate: z.boolean().optional(),
  operations: operationsSchema,
}).strict();

export function parseStageReadRequest(value: unknown) {
  const result = z.object({ nodeId: id, mode: z.enum(['static', 'dynamic']).optional() }).strict().safeParse(value);
  if (!result.success) throw new BadRequestException('请提供有效的导演台 nodeId 和场景模式');
  return result.data;
}

export function parseStageToolRequest(value: unknown) {
  const result = requestSchema.safeParse(value);
  if (!result.success) throw new BadRequestException(`导演台操作参数无效：${result.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('；')}`);
  return result.data;
}

export function applyStageOperations(snapshot: JsonRecord, mode: 'static' | 'dynamic', input: unknown, activate = false): JsonRecord {
  const parsed = operationsSchema.safeParse(input);
  if (!parsed.success) throw new BadRequestException('导演台操作参数无效');
  const next = JSON.parse(JSON.stringify(snapshot)) as JsonRecord;
  next.version = 2;
  next.mode = activate ? mode : snapshot.mode === 'dynamic' ? 'dynamic' : 'static';
  next.staticScene ??= { settings: next.settings, objects: next.objects };
  next.dynamicScene ??= JSON.parse(JSON.stringify({ settings: next.settings, objects: next.objects }));
  const scene = next[mode === 'static' ? 'staticScene' : 'dynamicScene'];
  if (!scene || !Array.isArray(scene.objects) || !scene.settings) throw new BadRequestException('导演台场景尚未保存，请在导演台保存后重试');

  for (const operation of parsed.data) {
    if (mode === 'static' && (
      (operation.op === 'upsert_object' && (
        ['cameraKeyframes', 'characterKeyframes'].some((key) => Object.values(operation.object[key] ?? {}).some((frames) => Array.isArray(frames) && frames.length > 0)) ||
        ['actions', 'cameraMotions', 'path', 'cameraPath', 'targetPath'].some((key) => Array.isArray(operation.object[key]) && operation.object[key].length > 0)
      )) || (operation.op === 'set_timeline' && operation.shots?.length)
    )) throw new BadRequestException('轨道动画和分镜只能写入动态预演。请先 stage_get_state mode="dynamic" 读取动态场景，必要时复制本任务所需的静态对象，再 stage_apply_ops mode="dynamic" activate=true 写入并激活动态预演；保留另一模式和已有动态对象。');
    if (operation.op === 'upsert_object') {
      const index = scene.objects.findIndex((object: JsonRecord) => object.id === operation.object.id);
      const existing = index >= 0 ? scene.objects[index] : undefined;
      if (existing && operation.object.type && existing.type !== operation.object.type) throw new BadRequestException('不能变更已有对象的类型，请新建对象');
      const object = { rotation: [0, 0, 0], scale: [1, 1, 1], locked: false, ...existing, ...operation.object };
      for (const key of ['cameraKeyframes', 'characterKeyframes']) {
        const tracks = operation.object[key];
        if (tracks !== undefined) {
          if (!tracks || typeof tracks !== 'object' || Array.isArray(tracks)) throw new BadRequestException('导演台关键帧无效');
          object[key] = { ...existing?.[key], ...tracks };
        }
      }
      if (object.type === 'character' && !object.modelUrl) {
        object.modelUrl = object.name?.includes('女性') ? '/stage/models/xbot.fbx' : '/stage/models/ybot.fbx';
        object.modelFormat = 'fbx';
      }
      if (index >= 0) scene.objects[index] = object;
      else scene.objects.push(object);
    } else if (operation.op === 'delete_object') {
      const object = scene.objects.find((item: JsonRecord) => item.id === operation.id);
      if (!object) throw new BadRequestException(`对象不存在：${operation.id}`);
      scene.objects = scene.objects.filter((item: JsonRecord) => item.id !== operation.id);
      if (mode === 'dynamic' && object.type === 'camera') next.shots = (next.shots ?? []).filter((shot: JsonRecord) => shot.cameraId !== object.id);
    } else if (operation.op === 'update_settings') {
      for (const key of Object.keys(operation.patch)) {
        if (!settingsKeys.has(key)) throw new BadRequestException(`环境设置不支持字段：${key}`);
      }
      const { mainLight, fillLight, rimLight, ...patch } = operation.patch;
      scene.settings = { ...scene.settings, ...patch };
      if (patch.background === null) delete scene.settings.background;
      for (const [key, light] of Object.entries({ mainLight, fillLight, rimLight })) {
        if (light !== undefined) {
          if (!light || typeof light !== 'object' || Array.isArray(light)) throw new BadRequestException('灯光设置必须是对象');
          scene.settings[key] = { ...scene.settings[key], ...light };
        }
      }
    } else if (operation.op === 'set_timeline') {
      if (operation.duration !== undefined) next.duration = operation.duration;
      if (operation.frameRate !== undefined) next.frameRate = operation.frameRate;
      if (operation.shots !== undefined) {
        const previous = new Map((next.shots ?? []).map((shot: JsonRecord) => [shot.id, shot.image]));
        next.shots = operation.shots.map((shot) => ({ ...shot, image: shot.image ?? previous.get(shot.id) ?? '' }));
      }
    }
  }
  const dynamicObjects = next.dynamicScene.objects as JsonRecord[];
  for (const shot of next.shots ?? []) {
    if (shot.cameraId && !dynamicObjects.some((object) => object.id === shot.cameraId && object.type === 'camera')) throw new BadRequestException(`分镜关联的机位不存在：${shot.cameraId}`);
  }
  if (!scene.objects.some((object: JsonRecord) => object.type === 'camera')) throw new BadRequestException('场景至少保留一个机位');
  if (next.mode === mode) {
    next.settings = scene.settings;
    next.objects = scene.objects;
    if (!scene.objects.some((object: JsonRecord) => object.id === next.activeCameraId && object.type === 'camera')) {
      next.activeCameraId = scene.objects.find((object: JsonRecord) => object.type === 'camera').id;
    }
  }
  delete next.preview;
  delete next.previewVideo;
  delete next.previewDuration;
  delete next.previewExportedAt;
  delete next.previewRatio;
  validateStageSnapshot(next);
  return next;
}

export const STAGE_PRESETS = {
  characters: ['男性 · 标准', '女性 · 标准', '男性 · 少年', '女性 · 少年', '男性·儿童', '女性·儿童', '男性·纤瘦', '女性·纤瘦', '男性·健壮', '女性·健壮', '男性·丰腴', '女性·丰腴'],
  geometry: ['简化人体', '立方体', '球体', '长方体', '圆柱体', '圆锥体', '四棱锥', '圆环体', '基础平面', '胶囊体', '圆盘', '半圆弧', '半圆柱'],
  aspectRatios: ['1:1', '4:3', '3:4', '16:9', '9:16', '2.39:1'],
  frameRates: [24, 25, 30, 50, 60],
};

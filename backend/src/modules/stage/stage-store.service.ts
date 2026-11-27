import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PrismaService } from '../../common/prisma/prisma.service';

type JsonRecord = Record<string, any>;
export type StoredStage = { snapshot: JsonRecord | null; revision: number };
export type StageRevision = { revision: number; savedAt: string; label: string; snapshot: JsonRecord };
export type StageAsset = {
  id: string; name: string; type: 'character' | 'prop' | 'background' | 'motion';
  url: string; format: 'fbx' | 'glb' | 'gltf' | 'image';
  kind?: 'panorama' | 'plane'; duration?: number; createdAt: string;
};
type StageFile = StoredStage & { revisions: StageRevision[] };
type AssetFile = StageAsset & { fileName: string; mimeType: string };
export type StageUpload = { originalname: string; mimetype: string; size: number; buffer: Buffer };

const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const ASPECTS = ['1:1', '4:3', '3:4', '16:9', '9:16', '2.39:1'];
const ASSET_TYPES = ['character', 'prop', 'background', 'motion'];
const record = (value: unknown): value is JsonRecord => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown, min = -1e6, max = 1e6) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const point = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every((item) => finite(item));
const cameraEasing = (value: unknown) => typeof value === 'string' ? ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold'].includes(value)
  : Array.isArray(value) && value.length === 4 && value.every((item) => finite(item, 0, 1));
const color = (value: unknown) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
function fail(message: string): never { throw new BadRequestException(message); }
const url = (value: unknown, image = false) => typeof value === 'string' && (
  /^https?:\/\//i.test(value) || /^\/(?!\/)/.test(value) ||
  (image && /^data:image\/(png|jpe?g|webp|gif);base64,[\da-z+/=\r\n]+$/i.test(value))
);

function validateEmbeddedGltf(data: Buffer) {
  let document: JsonRecord;
  try { document = JSON.parse(data.toString('utf8')); } catch { fail('GLTF 文档无效'); }
  if (!record(document) || document.asset?.version !== '2.0' || ['buffers', 'images'].some((key) => document[key] !== undefined &&
    (!Array.isArray(document[key]) || document[key].some((item) => !record(item) || (item.uri !== undefined && (typeof item.uri !== 'string' || !/^data:/i.test(item.uri))))))) fail('模型必须内嵌所有模型和纹理资源，请改用内嵌 GLB 或 GLTF');
}

function validateSettings(value: unknown) {
  if (!record(value) || typeof value.environment !== 'string' || !color(value.backgroundColor) || !color(value.groundColor) ||
    !['showGround', 'showGrid'].every((key) => typeof value[key] === 'boolean') ||
    !finite(value.groundOpacity, 0, 100) || !finite(value.exposure, 0, 20)) fail('导演台环境设置无效');
  for (const key of ['mainLight', 'fillLight', 'rimLight']) {
    const light = value[key];
    if (!record(light) || !color(light.color) || !finite(light.intensity, 0, 100) ||
      (light.horizontal !== undefined && !finite(light.horizontal, -360, 360)) ||
      (light.elevation !== undefined && !finite(light.elevation, -90, 90)) ||
      (light.shadow !== undefined && typeof light.shadow !== 'boolean')) fail('导演台灯光设置无效');
  }
  const background = value.background;
  if (background !== undefined && (!record(background) || !['panorama', 'plane'].includes(background.kind) || !url(background.url, true) ||
    (background.rotation !== undefined && !finite(background.rotation)) || (background.position !== undefined && !point(background.position)) ||
    (background.size !== undefined && (!Array.isArray(background.size) || background.size.length !== 2 || !background.size.every((size) => finite(size, 0.001, 1e6)))))) fail('背景资产无效');
}

function validateScene(value: unknown) {
  if (!record(value) || !Array.isArray(value.objects) || value.objects.length > 500) fail('导演台场景无效');
  validateSettings(value.settings);
  const ids = new Set<string>();
  for (const object of value.objects) {
    if (!record(object) || !ID.test(object.id) || ids.has(object.id) || !['camera', 'character', 'prop'].includes(object.type) ||
      typeof object.name !== 'string' || object.name.length > 300 || !point(object.position) || !point(object.rotation) || !point(object.scale) ||
      typeof object.locked !== 'boolean') fail('导演台对象 ID 或变换无效');
    ids.add(object.id);
    if ((object.visible !== undefined && typeof object.visible !== 'boolean') || (object.color !== undefined && !color(object.color)) ||
      (object.opacity !== undefined && !finite(object.opacity, 0, 100)) || (object.dimensions !== undefined && !point(object.dimensions)) ||
      (object.aspectRatio !== undefined && !ASPECTS.includes(object.aspectRatio)) ||
      (object.target !== undefined && !point(object.target)) || (object.fov !== undefined && !finite(object.fov, 1, 179)) ||
      (object.roll !== undefined && !finite(object.roll, -360, 360)) || (object.modelUrl !== undefined && !url(object.modelUrl)) ||
      (object.modelFormat !== undefined && !['fbx', 'glb', 'gltf'].includes(object.modelFormat))) fail('导演台对象属性无效');
    for (const key of ['pathOrigin', 'cameraPathOrigin', 'targetPathOrigin']) {
      if (object[key] !== undefined && !point(object[key])) fail('导演台路径起点无效');
    }
    for (const key of ['path', 'cameraPath', 'targetPath']) {
      if (object[key] !== undefined && (!Array.isArray(object[key]) || object[key].length > 1000 || !object[key].every(point))) fail('导演台路径无效');
    }
    for (const key of ['characterKeyframes', 'cameraKeyframes']) {
      if (object[key] === undefined) continue;
      if (!record(object[key])) fail('导演台关键帧无效');
      for (const [property, frames] of Object.entries(object[key])) {
        const vector = ['position', 'rotation', 'scale', 'target'].includes(property);
        if (!(key === 'cameraKeyframes' ? ['position', 'target', 'fov', 'roll'] : ['position', 'rotation', 'scale']).includes(property) ||
          !Array.isArray(frames) || frames.length > 5000 || frames.some((frame) => !record(frame) || !finite(frame.time, 0, 3600) ||
            (vector ? !point(frame.value) : !finite(frame.value)) ||
            (key === 'cameraKeyframes' && frame.easing !== undefined && !cameraEasing(frame.easing)))) fail('导演台关键帧无效');
      }
    }
    for (const key of ['actions', 'cameraMotions']) {
      if (object[key] === undefined) continue;
      const clipIds = new Set<string>();
      if (!Array.isArray(object[key]) || object[key].length > 1000) fail('导演台动作片段无效');
      for (const clip of object[key]) {
        if (!record(clip) || !ID.test(clip.id) || clipIds.has(clip.id) || typeof clip.name !== 'string' ||
          !finite(clip.start, 0, 3600) || !finite(clip.duration, 0.001, 3600) ||
          (clip.motionUrl !== undefined && !url(clip.motionUrl))) fail('导演台动作片段无效');
        clipIds.add(clip.id);
      }
    }
    if (object.pose !== undefined) {
      if (!record(object.pose) || !record(object.pose.rotations) || Object.values(object.pose.rotations).some((value) => !point(value)) ||
        (object.pose.positions !== undefined && (!record(object.pose.positions) || Object.values(object.pose.positions).some((value) => !point(value))))) fail('角色姿势无效');
    }
  }
  return value.objects as JsonRecord[];
}

export function validateStageSnapshot(value: unknown): asserts value is JsonRecord {
  const objects = validateScene(value);
  const snapshot = value as JsonRecord;
  if ((snapshot.version !== undefined && snapshot.version !== 2) || (snapshot.mode !== undefined && !['static', 'dynamic'].includes(snapshot.mode)) ||
    (snapshot.duration !== undefined && !finite(snapshot.duration, 0.001, 3600)) ||
    (snapshot.frameRate !== undefined && ![24, 25, 30, 50, 60].includes(snapshot.frameRate)) ||
    !Array.isArray(snapshot.shots) || snapshot.shots.length > 1000) fail('导演台时间轴设置无效');
  if (snapshot.staticScene !== undefined) validateScene(snapshot.staticScene);
  if (snapshot.dynamicScene !== undefined) validateScene(snapshot.dynamicScene);
  const activeObjects = snapshot.mode === 'dynamic' && snapshot.dynamicScene ? snapshot.dynamicScene.objects :
    snapshot.mode === 'static' && snapshot.staticScene ? snapshot.staticScene.objects : objects;
  const dynamicObjects = snapshot.dynamicScene?.objects ?? objects;
  if (snapshot.activeCameraId && !activeObjects.some((item) => item.id === snapshot.activeCameraId && item.type === 'camera')) fail('当前预览机位不存在');
  const shotIds = new Set<string>();
  for (const key of ['shots', 'captures']) {
    if (key === 'captures' && snapshot.captures === undefined) continue;
    if (!Array.isArray(snapshot[key]) || snapshot[key].length > 1000) fail('镜头素材无效');
    shotIds.clear();
    for (const shot of snapshot[key]) {
      if (!record(shot) || !ID.test(shot.id) || shotIds.has(shot.id) || typeof shot.name !== 'string' ||
        !finite(shot.duration, 0.001, 3600) || (shot.image !== '' && !url(shot.image, true)) ||
        (shot.cameraId !== undefined && (typeof shot.cameraId !== 'string' || !ID.test(shot.cameraId))) ||
        (key === 'shots' && shot.cameraId !== undefined && !dynamicObjects.some((item) => item.id === shot.cameraId && item.type === 'camera'))) fail('分镜或关联机位无效');
      shotIds.add(shot.id);
    }
  }
  if ((snapshot.preview !== undefined && !url(snapshot.preview, true)) || (snapshot.previewVideo !== undefined && !url(snapshot.previewVideo)) ||
    (snapshot.previewDuration !== undefined && !finite(snapshot.previewDuration, 0.001, 3600)) ||
    (snapshot.previewRatio !== undefined && !ASPECTS.includes(snapshot.previewRatio))) fail('预演资源无效');
  const serialized = JSON.stringify(snapshot, (_key, item) => {
    if (typeof item === 'number' && !Number.isFinite(item)) fail('场景包含无效数值');
    return item;
  });
  if (Buffer.byteLength(serialized) > 10 * 1024 * 1024) fail('场景数据不能超过 10MB，请减少镜头素材');
}

@Injectable()
export class StageStoreService {
  // shortcut: writes serialize in one backend process; use database CAS before running multiple backend writers.
  private readonly queues = new Map<string, Promise<unknown>>();
  constructor(private readonly prisma: PrismaService) {}

  private root() { return resolve(process.env.STAGE_STORAGE_DIR || join(process.cwd(), 'uploads', 'stages')); }
  private safeId(id: string) { if (typeof id !== 'string' || !ID.test(id)) fail('导演台 ID 无效'); return id; }
  private scenePath(canvasId: string, nodeId: string) { return join(this.root(), 'scenes', this.safeId(canvasId), `${this.safeId(nodeId)}.json`); }
  private async owned(canvasId: string, nodeId: string) {
    this.safeId(canvasId); this.safeId(nodeId);
    const canvas = await this.prisma.canvasState.findUnique({ where: { id: canvasId }, select: { nodes: true } });
    const nodes: unknown = canvas ? JSON.parse(canvas.nodes) : [];
    if (!Array.isArray(nodes) || !nodes.some((node) => record(node) && node.id === nodeId && node.type === 'stageNode')) throw new NotFoundException('画布中的导演台不存在');
  }
  private serial<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(action);
    this.queues.set(key, next);
    void next.finally(() => { if (this.queues.get(key) === next) this.queues.delete(key); }).catch(() => undefined);
    return next;
  }
  private async read(path: string): Promise<StageFile> {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { snapshot: null, revision: 0, revisions: [] }; throw error; }
  }
  private async write(path: string, value: unknown) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try { await writeFile(temporary, JSON.stringify(value), 'utf8'); await rename(temporary, path); }
    finally { await rm(temporary, { force: true }); }
  }
  async load(canvasId: string, nodeId: string): Promise<StoredStage> {
    await this.owned(canvasId, nodeId);
    const state = await this.read(this.scenePath(canvasId, nodeId));
    return { snapshot: state.snapshot, revision: state.revision };
  }
  async save(canvasId: string, nodeId: string, snapshot: JsonRecord, expectedRevision: number, label = '保存场景'): Promise<StoredStage> {
    const path = this.scenePath(canvasId, nodeId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail('导演台版本号无效');
    validateStageSnapshot(snapshot);
    if (typeof label !== 'string' || label.length > 200) fail('修订说明无效');
    const immutable = JSON.parse(JSON.stringify(snapshot));
    return this.serial(path, async () => {
      await this.owned(canvasId, nodeId);
      const previous = await this.read(path);
      if (previous.revision !== expectedRevision) throw new ConflictException('导演台已在其他位置更新，请重新加载后重试');
      const savedAt = new Date().toISOString();
      const next = { ...immutable, savedAt };
      const revision = previous.revision + 1;
      const revisions = [...previous.revisions, { revision, savedAt, label: label.trim() || '保存场景', snapshot: next }].slice(-30);
      await mkdir(join(this.root(), 'scenes', canvasId), { recursive: true });
      await this.write(path, { snapshot: next, revision, revisions });
      return { snapshot: next, revision };
    });
  }
  async revisions(canvasId: string, nodeId: string): Promise<StageRevision[]> {
    await this.owned(canvasId, nodeId);
    return (await this.read(this.scenePath(canvasId, nodeId))).revisions.slice().reverse();
  }
  async duplicateCanvas(sourceId: string, targetId: string) {
    this.safeId(sourceId); this.safeId(targetId);
    const source = join(this.root(), 'scenes', sourceId);
    let names: string[];
    try { names = await readdir(source); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const target = join(this.root(), 'scenes', targetId);
    await mkdir(target, { recursive: true });
    for (const name of names.filter((name) => /^[\w-]+\.json$/.test(name))) await copyFile(join(source, name), join(target, name));
  }
  async removeCanvas(canvasId: string) {
    this.safeId(canvasId);
    const directory = join(this.root(), 'scenes', canvasId);
    await Promise.all([...this.queues].filter(([key]) => key.startsWith(`${directory}/`)).map(([, pending]) => pending.catch(() => undefined)));
    await rm(directory, { recursive: true, force: true });
  }

  async listAssets(type?: string): Promise<StageAsset[]> {
    if (type !== undefined && !ASSET_TYPES.includes(type)) fail('资产类型无效');
    const directory = join(this.root(), 'assets');
    let names: string[];
    try { names = await readdir(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    const values = await Promise.all(names.filter((name) => /^[\w-]+\.json$/.test(name)).map(async (name) => {
      const { fileName, mimeType, ...asset } = JSON.parse(await readFile(join(directory, name), 'utf8')) as AssetFile;
      return asset;
    }));
    return values.filter((asset) => !type || asset.type === type).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async uploadAsset(file: StageUpload, type: string, kind?: string, duration?: number): Promise<StageAsset> {
    if (!ASSET_TYPES.includes(type) || !file?.buffer?.length || file.buffer.length > 30 * 1024 * 1024) fail('请选择不超过 30MB 的有效资产文件');
    if (kind !== undefined && !['panorama', 'plane'].includes(kind)) fail('背景类型无效');
    if (duration !== undefined && !finite(duration, 0.001, 3600)) fail('动作时长无效');
    const extension = /\.([a-z0-9]+)$/i.exec(file.originalname)?.[1].toLowerCase();
    let format: StageAsset['format'];
    let mimeType: string;
    if (type === 'background') {
      const png = file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const jpeg = file.buffer[0] === 255 && file.buffer[1] === 216 && file.buffer[2] === 255;
      const webp = file.buffer.subarray(0, 4).toString() === 'RIFF' && file.buffer.subarray(8, 12).toString() === 'WEBP';
      if (!(['png', 'jpg', 'jpeg', 'webp'].includes(extension) && (png || jpeg || webp))) fail('背景只支持有效的 PNG、JPEG 或 WebP 图片');
      format = 'image'; mimeType = png ? 'image/png' : jpeg ? 'image/jpeg' : 'image/webp';
    } else {
      if (!['fbx', 'glb', 'gltf'].includes(extension) || (type === 'motion' && extension !== 'fbx')) fail('模型支持 FBX、GLB 和内嵌资源的 GLTF，动作只支持 FBX');
      format = extension as StageAsset['format'];
      mimeType = extension === 'glb' ? 'model/gltf-binary' : extension === 'gltf' ? 'model/gltf+json' : 'application/octet-stream';
      if (extension === 'fbx' && !file.buffer.subarray(0, 80).toString().includes('FBX')) fail('FBX 文件头无效');
      if (extension === 'glb') {
        if (file.buffer.length < 20 || file.buffer.subarray(0, 4).toString() !== 'glTF' || file.buffer.readUInt32LE(4) !== 2 || file.buffer.readUInt32LE(8) !== file.buffer.length) fail('GLB 文件头无效');
        const jsonLength = file.buffer.readUInt32LE(12);
        if (!jsonLength || jsonLength % 4 !== 0 || jsonLength > file.buffer.length - 20 || file.buffer.readUInt32LE(16) !== 0x4e4f534a) fail('GLB 文档块无效');
        validateEmbeddedGltf(file.buffer.subarray(20, 20 + jsonLength));
      }
      if (extension === 'gltf') validateEmbeddedGltf(file.buffer);
    }
    const id = randomUUID();
    const asset: StageAsset = {
      id, name: file.originalname.replace(/\.[^.]+$/, '').slice(0, 300) || '未命名资产', type: type as StageAsset['type'],
      url: `/stage/assets/${id}/content`, format, ...(type === 'background' ? { kind: (kind ?? 'plane') as StageAsset['kind'] } : {}),
      ...(duration !== undefined ? { duration } : {}), createdAt: new Date().toISOString(),
    };
    const directory = join(this.root(), 'assets');
    const fileName = `${id}.${extension}`;
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, fileName), file.buffer, { flag: 'wx' });
    await this.write(join(directory, `${id}.json`), { ...asset, fileName, mimeType });
    return asset;
  }
  async assetContent(id: string) {
    this.safeId(id);
    let asset: AssetFile;
    try { asset = JSON.parse(await readFile(join(this.root(), 'assets', `${id}.json`), 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundException('资产不存在'); throw error; }
    if (!/^[\w-]+\.[a-z0-9]+$/.test(asset.fileName)) throw new NotFoundException('资产文件无效');
    return { path: join(this.root(), 'assets', asset.fileName), mimeType: asset.mimeType };
  }
}

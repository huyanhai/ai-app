import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StageStoreService } from './stage-store.service';

const settings = {
  environment: '影棚', backgroundColor: '#171717', groundColor: '#242424',
  showGround: true, groundOpacity: 50, exposure: 1.05, showGrid: true,
  mainLight: { color: '#ffffff', intensity: 3.4, horizontal: -34, elevation: 51, shadow: true },
  fillLight: { color: '#ffffff', intensity: 2.1 }, rimLight: { color: '#ffffff', intensity: 1.1 },
};
const camera = { id: 'camera-1', type: 'camera', name: '机位', position: [0, 1.6, 4], rotation: [0, 0, 0], scale: [1, 1, 1], locked: false };
const snapshot = () => ({ settings, objects: [camera], shots: [], duration: 20, frameRate: 30 });

describe('StageStoreService', () => {
  let directory: string;
  let service: StageStoreService;
  let prisma: any;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'director-stage-test-'));
    process.env.STAGE_STORAGE_DIR = directory;
    prisma = { canvasState: { findUnique: jest.fn().mockResolvedValue({ nodes: JSON.stringify([{ id: 'stage-1', type: 'stageNode' }]) }) } };
    service = new StageStoreService(prisma);
  });
  afterEach(async () => { delete process.env.STAGE_STORAGE_DIR; await rm(directory, { recursive: true, force: true }); });

  it('persists scenes and revisions across service restarts without changing the canvas graph', async () => {
    await expect(service.load('canvas-1', 'stage-1')).resolves.toEqual({ snapshot: null, revision: 0 });
    const saved = await service.save('canvas-1', 'stage-1', snapshot(), 0, '手动保存');
    expect(saved.revision).toBe(1);
    expect(saved.snapshot).toMatchObject(snapshot());
    const restarted = new StageStoreService(prisma);
    await expect(restarted.load('canvas-1', 'stage-1')).resolves.toEqual(saved);
    expect(await restarted.revisions('canvas-1', 'stage-1')).toEqual([
      expect.objectContaining({ revision: 1, label: '手动保存', snapshot: expect.objectContaining(snapshot()) }),
    ]);
  });

  it('serializes simultaneous saves and rejects a stale revision', async () => {
    const results = await Promise.allSettled([
      service.save('canvas-1', 'stage-1', snapshot(), 0),
      service.save('canvas-1', 'stage-1', { ...snapshot(), duration: 10 }, 0),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ status: 409 });
    expect((await service.load('canvas-1', 'stage-1')).revision).toBe(1);
  });

  it('persists independent camera and target easing and rejects invalid curves', async () => {
    const cameraKeyframes = {
      position: [{ time: 0, value: [0, 1, 4], easing: 'ease-in-out', motionId: 'move' }, { time: 2, value: [2, 1, 4] }],
      target: [{ time: 0, value: [0, 1, 0], easing: [0.65, 0, 0.35, 1] }, { time: 2, value: [2, 1, 0] }],
    };
    const input = { ...snapshot(), objects: [{ ...camera, cameraKeyframes }] };
    await service.save('canvas-1', 'stage-1', input, 0);
    expect((await new StageStoreService(prisma).load('canvas-1', 'stage-1')).snapshot?.objects[0].cameraKeyframes).toEqual(cameraKeyframes);
    for (const easing of ['unknown', [0, 1, 2], [-0.1, 0, 1, 1], [0, 0, 1, 1.1], [0, NaN, 1, 1]]) {
      const invalid = { ...snapshot(), objects: [{ ...camera, cameraKeyframes: { position: [{ time: 0, value: [0, 1, 4], easing }] } }] };
      await expect(service.save('canvas-1', 'stage-1', invalid, 1)).rejects.toMatchObject({ status: 400 });
    }
  });

  it('persists character and prop transform curves and validates their easing', async () => {
    const characterKeyframes = {
      position: [{ time: 0, value: [0, 0, 0], easing: [0.65, 0, 0.35, 1], actionId: 'walk' }, { time: 2, value: [2, 0, 0] }],
      rotation: [{ time: 0, value: [0, 0, 0], easing: 'hold' }, { time: 2, value: [0, 1, 0] }],
      scale: [{ time: 0, value: [1, 1, 1], easing: 'ease-out' }, { time: 2, value: [2, 2, 2] }],
    };
    const objects = ['character', 'prop'].map((type) => ({ ...camera, id: `${type}-1`, type, characterKeyframes }));
    const input = { ...snapshot(), objects: [camera, ...objects] };
    await service.save('canvas-1', 'stage-1', input, 0);
    const reloaded = await new StageStoreService(prisma).load('canvas-1', 'stage-1');
    expect(reloaded.snapshot?.objects.slice(1)).toEqual(objects);
    for (const type of ['character', 'prop']) for (const property of ['position', 'rotation', 'scale']) {
      for (const easing of ['unknown', null, [0, 1, 2], [-0.1, 0, 1, 1], [0, 0, 1, 1.1], [0, NaN, 1, 1]]) {
        const invalid = { ...snapshot(), objects: [{ ...camera, type, characterKeyframes: { [property]: [{ time: 0, value: [0, 1, 4], easing }] } }] };
        await expect(service.save('canvas-1', 'stage-1', invalid, 1)).rejects.toMatchObject({ status: 400 });
      }
    }
  });

  it('bounds revision history and restores by creating a new revision', async () => {
    for (let revision = 0; revision < 32; revision += 1) {
      await service.save('canvas-1', 'stage-1', { ...snapshot(), duration: revision + 1 }, revision);
    }
    const history = await service.revisions('canvas-1', 'stage-1');
    expect(history).toHaveLength(30);
    expect(history[0].revision).toBe(32);
    expect(history.at(-1)?.revision).toBe(3);
    const restored = await service.save('canvas-1', 'stage-1', history[history.length - 1].snapshot, 32, '恢复版本 3');
    expect(restored.revision).toBe(33);
    expect(restored.snapshot.duration).toBe(3);
  });

  it('rejects cross-canvas nodes, path traversal, invalid transforms and broken camera references', async () => {
    prisma.canvasState.findUnique.mockResolvedValueOnce({ nodes: '[]' });
    await expect(service.load('canvas-1', 'stage-1')).rejects.toMatchObject({ status: 404 });
    await expect(service.load('../outside', 'stage-1')).rejects.toMatchObject({ status: 400 });
    await expect(service.save('canvas-1', 'stage-1', { ...snapshot(), objects: [{ ...camera, position: [NaN, 0, 0] }] }, 0)).rejects.toMatchObject({ status: 400 });
    await expect(service.save('canvas-1', 'stage-1', { ...snapshot(), objects: [camera, camera] }, 0)).rejects.toMatchObject({ status: 400 });
    await expect(service.save('canvas-1', 'stage-1', { ...snapshot(), activeCameraId: 'missing' }, 0)).rejects.toMatchObject({ status: 400 });
    await expect(service.save('canvas-1', 'stage-1', { ...snapshot(), shots: [{ id: 'shot-1', name: '镜头', image: '', duration: 5, cameraId: 'missing' }] }, 0)).rejects.toMatchObject({ status: 400 });
  });

  it('keeps independent static and dynamic scenes and their camera references', async () => {
    const dynamic = { ...camera, id: 'dynamic-camera' };
    const input = {
      ...snapshot(), version: 2, mode: 'static', activeCameraId: camera.id,
      staticScene: { settings, objects: [camera] }, dynamicScene: { settings, objects: [dynamic] },
      shots: [{ id: 'shot-1', name: '动态分镜', image: '', duration: 5, cameraId: dynamic.id }],
    };
    await expect(service.save('canvas-1', 'stage-1', input, 0)).resolves.toMatchObject({ snapshot: input });
  });

  it('copies stage records with a duplicated canvas and removes them with the canvas', async () => {
    await service.save('canvas-1', 'stage-1', snapshot(), 0);
    await service.duplicateCanvas('canvas-1', 'canvas-copy');
    expect(await service.load('canvas-copy', 'stage-1')).toMatchObject({ revision: 1, snapshot: snapshot() });
    await service.removeCanvas('canvas-copy');
    expect(await service.load('canvas-copy', 'stage-1')).toEqual({ revision: 0, snapshot: null });
    expect((await service.load('canvas-1', 'stage-1')).revision).toBe(1);
  });

  it('stores model bytes and metadata with stable content URLs and rejects unsupported content', async () => {
    const fbx = Buffer.from('; FBX 7.4.0 project file\nFBXHeaderExtension: {}');
    const asset = await service.uploadAsset({ originalname: '角色.fbx', mimetype: 'application/octet-stream', size: fbx.length, buffer: fbx }, 'character');
    expect(asset).toMatchObject({ name: '角色', type: 'character', format: 'fbx', url: expect.stringMatching(/^\/stage\/assets\/[a-f0-9-]+\/content$/) });
    expect(await new StageStoreService(prisma).listAssets('character')).toEqual([asset]);
    const content = await service.assetContent(asset.id);
    expect(await readFile(content.path)).toEqual(fbx);
    await expect(service.uploadAsset({ originalname: 'bad.fbx', mimetype: 'text/html', size: 5, buffer: Buffer.from('<bad>') }, 'character')).rejects.toMatchObject({ status: 400 });
    const external = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'mesh.bin' }] }));
    await expect(service.uploadAsset({ originalname: 'scene.gltf', mimetype: 'model/gltf+json', size: external.length, buffer: external }, 'prop')).rejects.toMatchObject({ status: 400 });
    const embedded = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'data:application/octet-stream;base64,AAAA' }] }));
    await expect(service.uploadAsset({ originalname: 'scene.gltf', mimetype: 'model/gltf+json', size: embedded.length, buffer: embedded }, 'prop')).resolves.toMatchObject({ format: 'gltf' });
  });

  it('validates the embedded GLB document instead of accepting only a matching container header', async () => {
    const glb = (document: unknown) => {
      const json = Buffer.from(JSON.stringify(document));
      const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, ' ');
      json.copy(padded);
      const header = Buffer.alloc(20);
      header.write('glTF'); header.writeUInt32LE(2, 4); header.writeUInt32LE(20 + padded.length, 8);
      header.writeUInt32LE(padded.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
      return Buffer.concat([header, padded]);
    };
    const upload = (buffer: Buffer) => service.uploadAsset({ originalname: 'scene.glb', mimetype: 'model/gltf-binary', size: buffer.length, buffer }, 'prop');
    await expect(upload(glb({ asset: { version: '2.0' } }))).resolves.toMatchObject({ format: 'glb' });
    await expect(upload(glb({ asset: { version: '2.0' }, images: [{ uri: 'missing-texture.png' }] }))).rejects.toMatchObject({ status: 400 });
    await expect(upload(glb({ asset: { version: '1.0' } }))).rejects.toMatchObject({ status: 400 });
    const invalid = glb({ asset: { version: '2.0' } });
    invalid.writeUInt32LE(0x004e4942, 16);
    await expect(upload(invalid)).rejects.toMatchObject({ status: 400 });
  });
});

import { applyStageOperations, parseStageToolRequest } from './stage-tools';

const camera = { id: 'camera-1', type: 'camera', name: '机位', position: [0, 2, 5], rotation: [0, 0, 0], scale: [1, 1, 1], locked: false };
const settings = { environment: '影棚', backgroundColor: '#111111', groundColor: '#242424', showGround: true, groundOpacity: 50, exposure: 1, showGrid: true, mainLight: { color: '#ffffff', intensity: 3 }, fillLight: { color: '#ffffff', intensity: 2 }, rimLight: { color: '#ffffff', intensity: 1 } };
const snapshot = () => ({
  version: 2, mode: 'static', settings, objects: [camera],
  staticScene: { settings, objects: [camera] },
  dynamicScene: { settings: { ...settings, backgroundColor: '#222222' }, objects: [{ ...camera, id: 'dynamic-camera' }] },
  duration: 12, frameRate: 30, shots: [], previewVideo: '/files/old.webm',
});

describe('stage Agent operations', () => {
  it('updates only the requested scene and invalidates stale render references without mutating input', () => {
    const before = snapshot();
    const next = applyStageOperations(before, 'dynamic', [
      { op: 'upsert_object', object: { ...camera, id: 'new-camera', aspectRatio: '9:16', cameraKeyframes: { position: [{ time: 0, value: [0, 2, 5] }, { time: 8, value: [0, 2, 2] }] } } },
      { op: 'update_settings', patch: { backgroundColor: '#000000' } },
    ]);
    expect(next.dynamicScene.objects.map((item: any) => item.id)).toEqual(['dynamic-camera', 'new-camera']);
    expect(next.staticScene).toEqual(before.staticScene);
    expect(next.objects).toEqual(before.objects);
    expect(next.mode).toBe('static');
    expect(next.dynamicScene.settings.backgroundColor).toBe('#000000');
    expect(next.previewVideo).toBeUndefined();
    expect(before.previewVideo).toBe('/files/old.webm');
  });

  it('keeps flat active scene fields consistent and updates a timeline atomically', () => {
    const next = applyStageOperations(snapshot(), 'static', [
      { op: 'upsert_object', object: { ...camera, position: [1, 2, 3] } },
      { op: 'set_timeline', duration: 20, frameRate: 24 },
    ]);
    expect(next.objects).toEqual(next.staticScene.objects);
    expect(next.objects[0].position).toEqual([1, 2, 3]);
    expect(next.duration).toBe(20);
    expect(next.frameRate).toBe(24);
  });

  it('rejects unknown operations, invalid numbers and dangling camera shots before writing', () => {
    expect(() => parseStageToolRequest({ nodeId: 'stage-1', expectedRevision: 0, operations: [{ op: 'erase_everything' }] })).toThrow();
    expect(() => parseStageToolRequest({ nodeId: 'stage-1', expectedRevision: 0, operations: [{ op: 'upsert_object', object: { ...camera, position: [NaN, 0, 0] } }] })).toThrow();
    expect(() => applyStageOperations(snapshot(), 'dynamic', [{ op: 'set_timeline', shots: [{ id: 'shot-1', name: '镜头', cameraId: 'missing', image: '', duration: 5 }] }])).toThrow('机位');
  });

  it('rejects missing objects and removes deleted-camera shots', () => {
    expect(() => applyStageOperations(snapshot(), 'static', [{ op: 'delete_object', id: 'missing' }])).toThrow('不存在');
    const before = { ...snapshot(), shots: [{ id: 'shot-1', name: '镜头', cameraId: 'dynamic-camera', image: '', duration: 5 }] };
    const next = applyStageOperations(before, 'dynamic', [{ op: 'upsert_object', object: { ...camera, id: 'replacement' } }, { op: 'delete_object', id: 'dynamic-camera' }]);
    expect(next.shots).toEqual([]);
  });

  it('preserves shot thumbnails and unrelated keyframe tracks during partial edits', () => {
    const before = snapshot();
    (before.dynamicScene.objects[0] as any).cameraKeyframes = { target: [{ time: 0, value: [0, 1, 0] }] };
    before.shots = [{ id: 'shot-1', name: '镜头', cameraId: 'dynamic-camera', image: '/files/frame.png', duration: 5 }] as any;
    const next = applyStageOperations(before, 'dynamic', [
      { op: 'upsert_object', object: { id: 'dynamic-camera', cameraKeyframes: { position: [{ time: 0, value: [0, 2, 4] }] } } },
      { op: 'set_timeline', shots: [{ id: 'shot-1', name: '镜头', cameraId: 'dynamic-camera', duration: 8 }] },
    ]);
    expect(next.shots[0].image).toBe('/files/frame.png');
    expect(next.dynamicScene.objects[0].cameraKeyframes.target).toEqual([{ time: 0, value: [0, 1, 0] }]);
  });

  it.each([
    { cameraKeyframes: { position: [{ time: 0, value: [0, 2, 5] }] } },
    { characterKeyframes: { position: [{ time: 0, value: [0, 0, 0] }] } },
    { actions: [{ id: 'run', name: '跑步', kind: 'run', start: 0, duration: 4 }] },
    { cameraMotions: [{ id: 'orbit', name: '环绕', start: 0, duration: 4 }] },
    { path: [[0, 0, 1]] },
    { cameraPath: [[0, 2, 1]] },
    { targetPath: [[0, 1, 1]] },
  ])('rejects animation writes in static mode with recovery instructions: %j', (animation) => {
    expect(() => applyStageOperations(snapshot(), 'static', [
      { op: 'upsert_object', object: { id: camera.id, ...animation } },
    ])).toThrow('stage_get_state mode="dynamic"');
  });

  it('rejects static shots but permits empty cleanup, plain poses and unrelated legacy edits', () => {
    expect(() => applyStageOperations(snapshot(), 'static', [
      { op: 'set_timeline', shots: [{ id: 'shot-1', name: '镜头', cameraId: 'dynamic-camera', duration: 4 }] },
    ])).toThrow('activate=true');
    const before: any = structuredClone(snapshot());
    before.staticScene.objects[0].cameraKeyframes = { position: [{ time: 0, value: [0, 2, 5] }] };
    const renamed = applyStageOperations(before, 'static', [{ op: 'upsert_object', object: { id: camera.id, name: '新机位名' } }]);
    expect(renamed.objects[0].cameraKeyframes).toEqual(before.staticScene.objects[0].cameraKeyframes);
    const pose = { name: '坐姿', rotations: { hips: [0.3, 0, 0] } };
    const next = applyStageOperations(before, 'static', [
      { op: 'upsert_object', object: { id: camera.id, cameraKeyframes: { position: [] }, characterKeyframes: {}, actions: [], cameraMotions: [], path: [], cameraPath: [], targetPath: [] } },
      { op: 'upsert_object', object: { ...camera, id: 'character', type: 'character', name: '男性 · 标准', pose } },
      { op: 'set_timeline', shots: [] },
    ]);
    expect(next.objects[0].cameraKeyframes.position).toEqual([]);
    expect(next.objects.find((object: any) => object.id === 'character').pose).toEqual(pose);
  });

  it.each([undefined, 'camera-1', 'missing'])('activates only the target scene and repairs an unavailable active camera: %s', (activeCameraId) => {
    const before = { ...snapshot(), activeCameraId };
    const pose = { name: '坐姿', rotations: { hips: [0.3, 0, 0] } };
    const next = applyStageOperations(before, 'dynamic', [
      { op: 'upsert_object', object: { id: 'dynamic-camera', cameraKeyframes: { position: [{ time: 0, value: [0, 2, 5] }, { time: 8, value: [3, 2, 0] }] } } },
      { op: 'upsert_object', object: { ...camera, id: 'character', type: 'character', name: '男性 · 标准', pose } },
    ], true);
    expect(next.mode).toBe('dynamic');
    expect(next.activeCameraId).toBe('dynamic-camera');
    expect(next.objects).toEqual(next.dynamicScene.objects);
    expect(next.settings).toEqual(next.dynamicScene.settings);
    expect(next.staticScene).toEqual(before.staticScene);
    expect(next.objects.find((object: any) => object.id === 'character').pose).toEqual(pose);
    expect(before.mode).toBe('static');
  });

  it('repairs a missing active camera when editing the current scene and validates the activation flag', () => {
    const operations = [{ op: 'upsert_object', object: { id: camera.id, name: '新机位名' } }];
    const next = applyStageOperations(snapshot(), 'static', operations);
    expect(next.activeCameraId).toBe(camera.id);
    expect(parseStageToolRequest({ nodeId: 'stage-1', expectedRevision: 0, mode: 'dynamic', activate: true, operations }).activate).toBe(true);
    expect(() => parseStageToolRequest({ nodeId: 'stage-1', expectedRevision: 0, activate: 'true', operations })).toThrow('参数无效');
  });
});

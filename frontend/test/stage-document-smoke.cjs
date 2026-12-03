const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

const storage = new Map();
global.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
global.window = { setTimeout, addEventListener() {}, removeEventListener() {} };
const tick = () => new Promise(resolve => setImmediate(resolve));
const copy = value => structuredClone(value);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function createLoader(overrides = {}) {
  const cache = new Map();
  return function load(filename) {
    filename = resolve(filename);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} }; cache.set(filename, module);
    const code = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
    new Function('require', 'module', 'exports', code)(name => Object.hasOwn(overrides, name) ? overrides[name] : name.endsWith('.json') ? JSON.parse(readFileSync(resolve(dirname(filename), name), 'utf8')) : name.startsWith('.') ? load(resolve(dirname(filename), `${name}.ts`)) : require(name), module, module.exports);
    return module.exports;
  };
}

// Run the real hook with batched state updates; only React's scheduling and the HTTP boundary are substituted.
function renderHook(api) {
  const slots = []; let cursor = 0, queued = false, disposed = false, value;
  const changed = (before, after) => !before || before.length !== after.length || before.some((item, i) => !Object.is(item, after[i]));
  const schedule = () => {
    if (queued || disposed) return;
    queued = true; queueMicrotask(() => { queued = false; if (!disposed) render(); });
  };
  const effects = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slots[i].value, patch => { const next = typeof patch === 'function' ? patch(slots[i].value) : patch; if (!Object.is(next, slots[i].value)) { slots[i].value = next; schedule(); } }];
    },
    useRef(initial) { const i = cursor++; slots[i] ??= { current: initial }; return slots[i]; },
    useCallback(fn, deps) { const i = cursor++; if (changed(slots[i]?.deps, deps)) slots[i] = { fn, deps }; return slots[i].fn; },
    useEffect(fn, deps) {
      const i = cursor++;
      if (changed(slots[i]?.deps, deps)) {
        const previous = slots[i]; slots[i] = { deps };
        effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  const load = createLoader({ react, '@/lib/stage-api': { stageApi: api }, '@/lib/canvas-history': { canvasHistoryApi: {} }, './reference': { getStageStorageKey: id => `director-stage:${id}` } });
  const { useStageDocument } = load(resolve(__dirname, '../components/stage/use-stage-document.ts'));
  function render() { cursor = 0; value = useStageDocument('canvas', 'stage'); while (effects.length) effects.shift()(); }
  render();
  return { get current() { return value; }, unmount() { disposed = true; for (const slot of slots) slot?.cleanup?.(); } };
}

(async () => {
  const { normalizeStageSnapshot } = createLoader()(resolve(__dirname, '../components/stage/state.ts'));
  const base = normalizeStageSnapshot();
  const secondCamera = { ...base.objects[0], id: 'camera-2', name: '第二机位', cameraKeyframes: {
    position: [{ time: 0, value: [0, 1, 4], easing: 'ease-in-out' }, { time: 2, value: [2, 1, 4] }],
    target: [{ time: 0, value: [0, 1, 0], easing: [0.65, 0, 0.35, 1] }, { time: 2, value: [1, 1, 0] }],
  } };
  base.objects.push(secondCamera); base.staticScene.objects.push(copy(secondCamera));
  const curvedObjects = ['character', 'prop'].map(type => ({
    id: `curve-${type}`, type, name: type, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], locked: false,
    characterKeyframes: {
      position: [{ time: 0, value: [0, 0, 0], easing: [0.65, 0, 0.35, 1], actionId: 'walk' }, { time: 2, value: [2, 0, 0] }],
      rotation: [{ time: 0, value: [0, 0, 0], easing: 'hold' }, { time: 2, value: [0, 1, 0] }],
      scale: [{ time: 0, value: [1, 1, 1], easing: 'ease-out' }, { time: 2, value: [2, 2, 2] }],
    },
  }));
  base.objects.push(...copy(curvedObjects));
  base.staticScene.objects.push(...copy(curvedObjects));
  base.dynamicScene.objects.push(...copy(curvedObjects));
  base.activeCameraId = 'camera-2'; base.savedAt = '2020-01-01T00:00:00.000Z';
  let remote = { revision: 1, snapshot: copy(base) }, active = 0, maxActive = 0, gate, failure;
  const writes = [];
  const api = {
    load: async () => copy(remote), revisions: async () => [],
    save: async (_canvas, _node, snapshot, expected, label) => {
      active++; maxActive = Math.max(maxActive, active); writes.push({ expected, label });
      try {
        if (gate) { const current = gate; gate = undefined; await current.promise; } else await tick();
        if (failure) { const error = failure; failure = undefined; throw error; }
        if (remote.revision !== expected) throw new Error('版本冲突');
        remote = { revision: expected + 1, snapshot: { ...copy(snapshot), savedAt: new Date().toISOString() } };
        return copy(remote);
      } finally { active--; }
    },
  };
  const hook = renderHook(api);
  await tick();
  assert.equal(hook.current.loaded, true);
  assert.equal(hook.current.activeCameraId, 'camera-2', 'Loading restores the saved preview camera');
  assert.deepEqual(hook.current.objects.filter(object => object.type !== 'camera'), curvedObjects, 'Loading preserves character and prop curves');

  await Promise.all([hook.current.save('one'), hook.current.save('two'), hook.current.persistExport({ previewVideo: '/files/video.webm' })]);
  await tick();
  assert.deepEqual(writes.map(write => write.expected), [1, 2, 3], 'Every queued write uses the previous successful revision');
  assert.equal(maxActive, 1, 'Save and export share one serialized queue');
  assert.deepEqual(remote.snapshot.objects.find(object => object.id === 'camera-2').cameraKeyframes, secondCamera.cameraKeyframes, 'Saving and export preserve independent camera curves');
  assert.deepEqual(remote.snapshot.objects.filter(object => object.type !== 'camera'), curvedObjects, 'Saving and export preserve every character and prop transform curve');
  assert.equal(hook.current.canUndo, false, 'Loading and saving do not add local edits to the undo stack');

  const originalSettings = copy(hook.current.settings);
  hook.current.setDuration(21); hook.current.setDirty(true); await tick();
  assert.equal(hook.current.canUndo, true);
  hook.current.undo(); await tick();
  assert.equal(hook.current.duration, 20, 'Undo restores the previous document snapshot');
  assert.equal(hook.current.dirty, false, 'Undoing back to the last saved content clears dirty state');
  assert.equal(hook.current.canRedo, true);
  hook.current.setActiveCameraId('camera-1');
  hook.current.redo(); await tick();
  assert.equal(hook.current.duration, 21, 'Redo reapplies the undone edit');
  assert.equal(hook.current.activeCameraId, 'camera-1', 'Undo and redo preserve the current preview camera selection');
  hook.current.setActiveCameraId('camera-2');
  hook.current.setDuration(22);
  hook.current.setFrameRate(24);
  hook.current.setSettings({ ...originalSettings, backgroundColor: '#123456' });
  hook.current.setDirty(true); await tick();
  hook.current.undo(); await tick();
  assert.equal(hook.current.duration, 21);
  assert.equal(hook.current.frameRate, 30);
  assert.deepEqual(hook.current.settings, originalSettings, 'Synchronous document setters share one undo step');
  hook.current.redo(); await tick();
  assert.equal(hook.current.duration, 22);
  assert.equal(hook.current.frameRate, 24);
  assert.equal(hook.current.settings.backgroundColor, '#123456');
  hook.current.undo(); await tick();
  assert.equal(hook.current.duration, 21, 'Undo can step back after redoing a grouped edit');

  hook.current.setDuration(21); hook.current.setDirty(true); await tick();
  failure = new Error('连接失败');
  await assert.rejects(hook.current.save(), /连接失败/); await tick();
  assert.equal(hook.current.dirty, true);
  assert.equal(hook.current.error, '连接失败');
  await hook.current.save(); await tick();
  assert.equal(hook.current.error, '', 'A failed request does not poison the next queued save');
  assert.equal(hook.current.dirty, false);
  assert.equal(hook.current.canUndo, true, 'Saving does not discard the local undo history');

  const blocked = deferred(); gate = blocked;
  const saving = hook.current.save(); await tick();
  hook.current.setDuration(44); hook.current.setDirty(true); await tick();
  blocked.resolve(); await saving; await tick();
  assert.equal(hook.current.duration, 44);
  assert.equal(hook.current.dirty, true, 'Edits made during an in-flight save remain unsaved');
  assert.equal(remote.snapshot.duration, 21);
  await hook.current.save(); await tick();

  storage.set('director-stage:stage:draft', JSON.stringify({ snapshot: { ...base, duration: 99 }, draftAt: Date.now() + 1000 }));
  const historical = { ...copy(base), duration: 8, activeCameraId: 'camera-1', savedAt: '2010-01-01T00:00:00.000Z' };
  await hook.current.applyRevision({ revision: 1, savedAt: historical.savedAt, label: '历史', snapshot: historical }); await tick();
  assert.equal(hook.current.duration, 8);
  assert.equal(hook.current.activeCameraId, 'camera-1');
  assert.deepEqual(hook.current.objects.filter(object => object.type !== 'camera'), curvedObjects, 'Static-to-dynamic synchronization preserves transform curves');
  assert.equal(hook.current.dirty, false);
  assert.equal(hook.current.canUndo, false, 'Applying a persisted revision clears local undo history');
  assert.equal(storage.has('director-stage:stage:draft'), false, 'Restoring history deletes the stale recovery draft');
  assert.equal(JSON.parse(storage.get('director-stage:stage')).savedAt, remote.snapshot.savedAt, 'The cache uses the new server restoration timestamp');

  hook.current.setDuration(50); hook.current.setDirty(true); await tick();
  remote.revision++; remote.snapshot.duration = 16;
  await assert.rejects(hook.current.save(), /版本冲突/); await tick();
  assert.equal(hook.current.duration, 50, 'A CAS conflict preserves local work');
  assert.equal(hook.current.dirty, true);
  await hook.current.load(); await tick();
  assert.equal(hook.current.duration, 16, 'Explicit reload adopts the authoritative server document');
  assert.deepEqual(hook.current.objects.filter(object => object.type !== 'camera'), curvedObjects, 'Reloading the saved document retains transform curves');
  assert.equal(hook.current.dirty, false);
  assert.equal(hook.current.error, '');
  assert.equal(hook.current.canUndo, false, 'Reloading the authoritative document clears local undo history');

  const capture = { id: 'capture', name: '截图', image: '/files/still.png', cameraId: 'camera-2', duration: 3 };
  hook.current.setCaptures([capture]);
  hook.current.setShots([{ ...capture, id: 'shot' }]);
  hook.current.setObjects(hook.current.objects.filter(object => object.id !== 'camera-2'));
  await tick();
  hook.current.switchScene('dynamic', true); await tick();
  assert.equal(hook.current.shots.length, 0, 'Layout synchronization removes shots whose dynamic camera was deleted');
  assert.deepEqual(hook.current.captures, [capture], 'Layout synchronization preserves saved still captures');
  assert.equal(hook.current.activeCameraId, 'camera-1');

  const realDraft = copy(hook.current.current.current);
  assert.equal(hook.current.canUndo, true, 'Document edits remain undoable after switching scenes');
  hook.current.suspendDraft(true);
  assert.equal(JSON.parse(storage.get('director-stage:stage:draft')).snapshot.mode, 'dynamic', 'Opening history synchronously preserves unsaved work');
  const draftBeforePreview = storage.get('director-stage:stage:draft');
  hook.current.apply({ ...historical, duration: 3 }); await tick();
  assert.equal(hook.current.canUndo, true, 'Ordinary snapshot preview application preserves local undo history');
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(storage.get('director-stage:stage:draft'), draftBeforePreview, 'Historical previews never replace the recovery draft');
  hook.current.apply(realDraft); hook.current.suspendDraft(false); await tick();
  hook.unmount();
  console.log('Stage document smoke passed: camera restoration, serialized CAS writes, retry, in-flight edits, revision cache and conflict reload');
})().catch(error => { console.error(error); process.exitCode = 1; });

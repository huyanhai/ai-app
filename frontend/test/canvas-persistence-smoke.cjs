const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

const modules = new Map();
function load(relative, scope = {}, dependencies = {}) {
  const filename = resolve(__dirname, relative);
  if (modules.has(filename)) return modules.get(filename);
  const code = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const result = {};
  const localRequire = (name) => dependencies[name] ?? (name.startsWith('.')
    ? load(resolve(filename, '..', `${name}.ts`), scope) : require(name));
  new Function('exports', 'require', ...Object.keys(scope), code)(result, localRequire, ...Object.values(scope));
  modules.set(filename, result);
  return result;
}

async function main() {
  const requests = [];
  const { canvasHistoryApi, CanvasApiError, mergeAgentHistory } = load('../lib/canvas-history.ts', {
    process: { env: { NEXT_PUBLIC_API_BASE: 'http://local.test' } },
    fetch: async (url, init) => {
      requests.push({ url, body: init?.body ? JSON.parse(init.body) : undefined, keepalive: init?.keepalive });
      return { ok: true, json: async () => ({ success: true, revision: 5 }) };
    },
  });
  const snapshot = (id) => ({ nodes: [{ id, data: { text: `内容 ${id}` } }], edges: [] });
  const past = Array.from({ length: 50 }, (_, index) => snapshot(String(index)));
  const future = [];
  const current = { ...snapshot('current'), past, future, revision: 4 };
  await canvasHistoryApi.save('canvas-1', current, { past, future });
  assert.deepEqual(requests.at(-1).body, { ...snapshot('current'), revision: 4 }, 'Unchanged history must not be transferred');
  assert.equal(requests.at(-1).keepalive, true, 'Small graph writes survive page navigation');
  await canvasHistoryApi.save('canvas-1', {
    ...snapshot('large'), past: [], future: [], revision: 5,
    nodes: [{ id: 'large', data: { text: 'x'.repeat(61 * 1024) } }],
  });
  assert.equal(requests.at(-1).keepalive, false, 'Large graph writes avoid the browser keepalive body limit');

  const nextPast = [...past.slice(1), snapshot('current')];
  const next = { ...snapshot('new'), past: nextPast, future, revision: 4 };
  await canvasHistoryApi.save('canvas-1', next, { past, future });
  const body = requests.at(-1).body;
  assert.equal(body.past, undefined);
  assert.deepEqual(body.history.past, { offset: 1, keep: 49, append: [snapshot('current')] }, 'A full history window transfers only its new entry');
  const apply = (old, update) => [...old.slice(update.offset, update.offset + update.keep), ...update.append].slice(-50);
  assert.deepEqual(apply(past, body.history.past), nextPast);

  const undone = { ...snapshot('current'), past: nextPast.slice(0, -1), future: [snapshot('new')], revision: 4 };
  await canvasHistoryApi.save('canvas-1', undone, next);
  assert.deepEqual(apply(nextPast, requests.at(-1).body.history.past), undone.past);
  assert.deepEqual(apply(future, requests.at(-1).body.history.future), undone.future);
  await canvasHistoryApi.save('canvas-1', next, undone);
  assert.deepEqual(apply(undone.past, requests.at(-1).body.history.past), nextPast);
  assert.deepEqual(apply(undone.future, requests.at(-1).body.history.future), future);

  await canvasHistoryApi.save('canvas-1', next, null);
  assert.deepEqual(requests.at(-1).body.past, nextPast, 'An unknown remote history base uses a full compatible save');
  await canvasHistoryApi.loadGraph('canvas-1', 4);
  assert.equal(requests.at(-1).url, 'http://local.test/canvas/canvas-1/graph?after=4');

  const { createAgentSync } = load('../lib/agent/canvas-sync.ts');
  let connected = true;
  let active = true;
  let reads = 0;
  let version = 4;
  let local = snapshot('current');
  let latest = null;
  const sync = createAgentSync({
    initial: { graph: local, version },
    fetchLatest: async () => { reads += 1; return latest; },
    getVersion: () => version,
    mergeVersion: (value) => { version = value; },
    hasUnsaved: () => false,
    getLocal: () => local,
    setLocal: (value) => { local = value; },
    isAgentActive: () => active,
    isConnected: () => connected,
    merge: { makeNode: (fields) => fields, makeEdge: (fields) => fields },
  });
  await sync.refresh();
  assert.equal(reads, 0, 'A healthy WebSocket must not also poll the graph');
  connected = false;
  await sync.refresh();
  assert.equal(reads, 1, 'Disconnected active runs retain polling recovery');
  active = false;
  await sync.refresh();
  assert.equal(reads, 2, 'Check once after a disconnected run finishes');
  await sync.refresh();
  assert.equal(reads, 2, 'Idle canvases stop requesting graph data');
  connected = true;
  latest = { graph: snapshot('remote'), version: 5 };
  await sync.refresh(true);
  assert.equal(version, 5, 'Explicit reconciliation still merges a newer graph');
  assert.equal(local.nodes[0].id, 'remote');

  const componentSource = ts.createSourceFile('pipeline-page.tsx', readFileSync(
    resolve(__dirname, '../components/pipeline/pipeline-page.tsx'), 'utf8',
  ), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const find = (predicate) => {
    let found;
    const visit = (node) => { if (predicate(node)) found = node; else ts.forEachChild(node, visit); };
    visit(componentSource);
    assert.ok(found, 'Locate the actual persistence callback');
    return found;
  };
  const generationEffect = find((node) => ts.isCallExpression(node) &&
    node.expression.getText(componentSource) === 'useEffect' &&
    node.arguments[0]?.getText(componentSource).includes('canvas-generation-recorded'));
  const generationEffectCode = ts.transpileModule(`const effect = ${generationEffect.arguments[0].getText(componentSource)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const generationListeners = new Map();
  let generatedCanvasFlushes = 0;
  const generationWindow = {
    addEventListener: (name, listener) => generationListeners.set(name, listener),
    removeEventListener: (name, listener) => {
      if (generationListeners.get(name) === listener) generationListeners.delete(name);
    },
  };
  const installGenerationEffect = new Function('window', 'flushAgentCanvas', `${generationEffectCode}\nreturn effect;`)(
    generationWindow, () => { generatedCanvasFlushes += 1; return Promise.resolve(); },
  );
  const removeGenerationEffect = installGenerationEffect();
  generationListeners.get('canvas-generation-recorded')();
  assert.equal(generatedCanvasFlushes, 1, 'A saved generation immediately flushes its canvas graph');
  removeGenerationEffect();
  assert.equal(generationListeners.has('canvas-generation-recorded'), false, 'The generation listener is removed on cleanup');

  const callback = find((node) => ts.isVariableDeclaration(node) && node.name.getText(componentSource) === 'persistCanvas')
    .initializer.arguments[0];
  const compiled = ts.transpileModule(`const persist = ${callback.getText(componentSource)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const writes = [];
  let completeFirst;
  const ctx = {
    canvasId: 'canvas-1', CanvasApiError, mergeAgentHistory,
    makeSnapshot: (nodes, edges) => ({ nodes, edges }),
    canvasRevisionRef: { current: 4 }, saveVersionRef: { current: 1 },
    nodesRef: { current: snapshot('a').nodes }, edgesRef: { current: [] },
    historyStateRef: { current: { past: [], future: [] } },
    remoteHistoryVersionRef: { current: 0 }, savedHistoryRef: { current: { past: [], future: [] } },
    lastSavedRef: { current: { saveVersion: 0 } },
    setSaveStatus() {}, setPast(past) { ctx.historyStateRef.current.past = past; },
    agentSync: { saved() {}, autoMerge: async () => null },
    canvasHistoryApi: { save: async (_id, value, history) => {
      writes.push({ value, history });
      if (writes.length === 1) return new Promise((resolve) => { completeFirst = resolve; });
      return { success: true, revision: value.revision + 1 };
    } },
  };
  const persist = new Function(...Object.keys(ctx), `${compiled}\nreturn persist;`)(...Object.values(ctx));
  const scheduled = { ...snapshot('scheduled'), past: [], future: [], revision: 4 };
  const savingA = persist(scheduled, 1);
  ctx.saveVersionRef.current = 2;
  ctx.nodesRef.current = snapshot('b').nodes;
  const savingB = savingA.then(() => persist(scheduled, 2));
  completeFirst({ success: true, revision: 5 });
  await savingB;
  assert.deepEqual(writes.map((write) => write.value.revision), [4, 5], 'Queued saves use the last successful server revision');
  assert.equal(writes[1].value.nodes[0].id, 'b', 'Queued writes use the latest merged graph');
  await persist(scheduled, 1);
  assert.equal(writes.length, 2, 'Superseded queued snapshots do not create a write backlog');

  let conflict = true;
  ctx.canvasHistoryApi.save = async (_id, value, history) => {
    writes.push({ value, history });
    if (conflict) {
      conflict = false;
      ctx.canvasRevisionRef.current = 8;
      ctx.remoteHistoryVersionRef.current += 1;
      ctx.savedHistoryRef.current = null;
      ctx.nodesRef.current = snapshot('merged-remote-and-local').nodes;
      throw new CanvasApiError('冲突', 409);
    }
    return { success: true, revision: value.revision + 1, agentHistory: [{ ...snapshot('before-agent'), agentRunId: 'run-1' }] };
  };
  await persist(scheduled, 2);
  assert.equal(writes.at(-1).value.revision, 8, 'Already-merged remote changes can retry even when resync has no newer version');
  assert.equal(writes.at(-1).value.nodes[0].id, 'merged-remote-and-local');
  assert.equal(writes.at(-1).history, null, 'Rebased history asks the server to retain unseen Agent undo entries');
  assert.equal(ctx.savedHistoryRef.current.past[0].agentRunId, 'run-1');
  assert.equal(ctx.historyStateRef.current.past, ctx.savedHistoryRef.current.past, 'Canonical retained history becomes the next delta base');

  const flushCallback = find((node) => ts.isVariableDeclaration(node) && node.name.getText(componentSource) === 'flushAgentCanvas')
    .initializer.arguments[0];
  const flushCode = ts.transpileModule(`const flush = ${flushCallback.getText(componentSource)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const pendingUndo = snapshot('before-pending-edit');
  let completePrior;
  const historyState = { past: ctx.historyStateRef.current.past, future: [snapshot('redo-that-must-be-cleared')] };
  ctx.historyStateRef.current = historyState;
  const flushCtx = {
    ...ctx, canvasLoaded: true, past: historyState.past, future: historyState.future,
    currentSnapshot: snapshot('latest-for-agent'),
    pendingSnapshotRef: { current: pendingUndo }, historyTimerRef: { current: null }, saveTimerRef: { current: null },
    saveQueueRef: { current: new Promise((resolve) => { completePrior = resolve; }) },
    markCanvasSaving: () => ++ctx.saveVersionRef.current,
    persistCanvas: persist,
    setFuture: (future) => { ctx.historyStateRef.current.future = future; },
    areSnapshotsEqual: () => false,
  };
  ctx.canvasHistoryApi.save = async (_id, value, history) => {
    writes.push({ value, history });
    return { success: true, revision: value.revision + 1, agentHistory: [{ ...snapshot('another-agent-undo'), agentRunId: 'run-2' }] };
  };
  const flush = new Function(...Object.keys(flushCtx), `${flushCode}\nreturn flush;`)(...Object.values(flushCtx));
  const flushing = flush();
  ctx.saveVersionRef.current += 1;
  ctx.nodesRef.current = snapshot('newest-while-queued').nodes;
  completePrior();
  const flushedVersion = await flushing;
  assert.equal(writes.at(-1).value.nodes[0].id, 'newest-while-queued', 'Explicit flush persists the latest graph even after a newer edit supersedes its scheduled version');
  assert.equal(writes.at(-1).value.past.at(-1), pendingUndo, 'Explicit flush includes the pending undo snapshot');
  assert.deepEqual(writes.at(-1).value.future, [], 'An edit clears redo history before flushing');
  assert.ok(ctx.historyStateRef.current.past.some((entry) => entry.agentRunId === 'run-2'), 'Flush must retain returned Agent undo history');
  assert.equal(flushedVersion, ctx.canvasRevisionRef.current);

  const patches = [];
  const liveListeners = new Set();
  let eventSyncs = 0;
  const store = {
    sessionsByCanvas: { 'canvas-1': [{ id: 'session-1' }] },
    sessions: { 'session-1': { historyReady: false, events: [], runs: { 'run-1': { status: 'running' } } } },
    async sync() { eventSyncs += 1; },
    handleEvent(event, opts) {
      if (opts.live) for (const listener of liveListeners) listener(event);
    },
  };
  const sockets = [];
  let nextTimerId = 1;
  const timers = new Map();
  const setTimer = (callback, delay) => {
    const id = nextTimerId++;
    timers.set(id, { callback, delay });
    return id;
  };
  const clearTimer = (id) => timers.delete(id);
  class Socket {
    static OPEN = 1;
    readyState = 0;
    constructor() { sockets.push(this); }
    close() { this.readyState = 3; this.onclose?.(); }
    open() { this.readyState = Socket.OPEN; this.onopen?.(); }
  }
  const { startAgentCanvasEvents } = load('../lib/agent/websocket.ts', {
    WebSocket: Socket,
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    document: { addEventListener() {}, removeEventListener() {}, hidden: false },
  }, {
    './http': { agentWebSocketUrl: () => 'ws://local.test' },
    '@/store/agent': {
      useAgentStore: { getState: () => store, subscribe: () => () => {} },
      subscribeLiveAgentEvents: (fn) => { liveListeners.add(fn); return () => liveListeners.delete(fn); },
    },
    './patch-bus': { publishCanvasPatch: (patch) => patches.push(patch) },
    './session-state': {
      activeRunId: (state) => Object.entries(state.runs).find(([, run]) => ['queued', 'running', 'waiting_approval', 'waiting_input', 'recovering'].includes(run.status))?.[0] ?? null,
    },
  });
  const stop = startAgentCanvasEvents('canvas-1');
  const flushTasks = () => new Promise((resolve) => setImmediate(resolve));
  await flushTasks();
  assert.equal(eventSyncs, 1, 'A running session is reconciled while the WebSocket is connecting');
  assert.ok([...timers.values()].some((timer) => timer.delay === 1_000), 'Disconnected active sessions schedule recovery polling');
  sockets[0].open();
  await flushTasks();
  assert.equal(eventSyncs, 2, 'Opening the WebSocket performs one catch-up sync');
  assert.equal(timers.size, 0, 'A healthy WebSocket cancels the event polling timer');
  const event = {
    session_id: 'session-1', canvas_id: 'canvas-1', run_id: '1', seq: 1,
    type: 'canvas.patch', created_at: '2026-11-19T00:00:00Z',
    data: { changes: [], revision_before: 4, revision_after: 5 },
  };
  sockets[0].onmessage({ data: JSON.stringify(event) });
  assert.equal(patches.length, 1, 'Canvas pushes work before chat history is opened');
  store.sessions['session-1'].historyReady = true;
  sockets[0].onmessage({ data: JSON.stringify({ ...event, seq: 2 }) });
  assert.equal(patches.length, 2, 'Loaded sessions deliver each patch once');
  sockets[0].close();
  const immediatePoll = [...timers].find(([, timer]) => timer.delay === 0);
  assert.ok(immediatePoll, 'Closing the WebSocket immediately starts fallback polling');
  timers.delete(immediatePoll[0]);
  immediatePoll[1].callback();
  await flushTasks();
  assert.equal(eventSyncs, 3, 'The disconnected fallback syncs the active session');
  const reconnectTimer = [...timers].find(([, timer]) => timer.delay === 1_000);
  assert.ok(reconnectTimer, 'WebSocket reconnection remains scheduled');
  timers.delete(reconnectTimer[0]);
  reconnectTimer[1].callback();
  sockets[1].open();
  await flushTasks();
  assert.equal(eventSyncs, 4, 'The reconnected WebSocket catches up once');
  assert.equal(timers.size, 0, 'Reconnection stops fallback polling again');
  stop();
  console.log('Canvas persistence smoke passed: compact history, bounded append, undo/redo, remote fallback and WebSocket recovery');
}
main().catch((error) => { console.error(error); process.exitCode = 1; });

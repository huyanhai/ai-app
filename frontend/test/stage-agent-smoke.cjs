const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const activeStatuses = ['queued', 'running', 'recovering', 'waiting_input', 'waiting_approval'];
const source = ts.transpileModule(readFileSync(resolve(__dirname, '../components/stage/agent-panel.tsx'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
const displayModule = { exports: {} };
new Function('module', 'exports', ts.transpileModule(readFileSync(resolve(__dirname, '../lib/agent/message-display.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(displayModule, displayModule.exports);
const { displayUserMessage } = displayModule.exports;

// Execute the real panel; substitute React scheduling, the chat UI and the HTTP boundary.
function mount(initialStatus = null, timeline = []) {
  const slots = [], effects = [], events = [], errors = [], sends = [];
  let cursor = 0, queued = false, disposed = false, rendered, captured, controller;
  let locked = false, runActive = false, stopping = false, closed = 0, loadGate, saveGate, stopGate, sendGate, loadError, saveError;
  let stopResult = true, sendStatus = null, renderOnSend = true, storedState;
  let decideResult = 'ok';
  let controllerOptions;
  const changed = (before, after) => !before || before.length !== after.length || before.some((item, i) => !Object.is(item, after[i]));
  const schedule = () => {
    if (queued || disposed) return;
    queued = true; queueMicrotask(() => { queued = false; if (!disposed) render(); });
  };
  const react = {
    useState(initial) {
      const i = cursor++; slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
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
    useImperativeHandle(target, create) { target.current = create(); },
  };
  const AgentPanel = () => {};
  const jsx = (type, props) => { if (type === AgentPanel) captured = props; return { type, props }; };
  const overrides = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    'next/link': () => {},
    'lucide-react': {},
    '@/components/agent/agent-panel': { AgentPanel },
    '@/hooks/use-agent-controller': { useAgentController: options => { controllerOptions = options; return controller; }, useAgentModels: () => [{ key: 'model' }] },
    '@/lib/agent/toast': { toast: { error: message => errors.push(message) } },
    '@/lib/agent/websocket': { startAgentCanvasEvents: () => () => {} },
    '@/lib/agent/session-state': { ACTIVE_RUN_STATUSES: activeStatuses },
    '@/lib/agent/message-display': displayModule.exports,
    '@/store/agent': {
      agentSessionScope: (canvasId, nodeId) => `${canvasId}::stage:${nodeId}`,
      useAgentStore: { getState: () => ({
        sessionsByScope: { 'canvas::stage:stage': [{ id: 'session' }], 'canvas::stage:other': [{ id: 'foreign' }] },
        sessions: { session: storedState, foreign: { runs: { 'other-run': { status: 'running' } } } },
      }) },
    },
  };
  const module = { exports: {} };
  new Function('require', 'module', 'exports', source)(name => {
    assert.ok(Object.hasOwn(overrides, name), `Unexpected panel import: ${name}`);
    return overrides[name];
  }, module, module.exports);
  const props = {
    canvasId: 'canvas', nodeId: 'stage',
    beforeSend: async () => {
      events.push('save');
      if (saveGate) { const gate = saveGate; saveGate = undefined; await gate.promise; }
      if (saveError) throw saveError;
    },
    onSceneChanged: async () => {
      events.push('load');
      if (loadGate) { const gate = loadGate; loadGate = undefined; await gate.promise; }
      if (loadError) throw loadError;
    },
    onBusyChange: value => { locked = value; },
    onRunActiveChange: value => { runActive = value; },
    onStoppingChange: value => { stopping = value; },
    controlRef: { current: null },
    onClose: () => { closed++; },
  };
  function setStatus(status) {
    storedState = { runs: status ? { run: { status } } : {} };
    controller = {
      ...controller,
      activeRun: activeStatuses.includes(status) ? 'run' : null,
      busy: activeStatuses.includes(status),
      state: storedState,
    };
    render();
  }
  controller = {
    timeline,
    sending: false,
    send: async (...args) => {
      events.push('send'); sends.push(args);
      if (sendGate) { const gate = sendGate; sendGate = undefined; await gate.promise; }
      if (sendStatus) {
        if (renderOnSend) setStatus(sendStatus);
        else storedState = { runs: { run: { status: sendStatus } } };
      }
      return true;
    },
    stop: async runId => {
      events.push(`stop:${runId}`);
      if (stopGate) { const gate = stopGate; stopGate = undefined; await gate.promise; }
      if (stopResult) setStatus('canceled');
      return stopResult;
    },
    decide: async () => { events.push('decide'); if (decideResult === 'ok') setStatus('running'); return decideResult; },
    retry: async () => { events.push('retry'); setStatus('running'); },
    resume: async () => { events.push('resume'); setStatus('running'); },
    openSession() {}, newSession() {}, remove: async () => {},
  };
  function render() { cursor = 0; rendered = module.exports.StageAgentPanel(props); while (effects.length) effects.shift()(); }
  setStatus(initialStatus);
  return {
    events, errors, sends, setStatus,
    get controllerOptions() { return controllerOptions; },
    get ctl() { return captured.ctl; }, get locked() { return locked; }, get runActive() { return runActive; }, get closed() { return closed; },
    get stopping() { return stopping; },
    takeOver() { return props.controlRef.current.stop(); },
    close() { captured.onClose(); },
    gateLoad() { loadGate = deferred(); return loadGate; },
    gateSave() { saveGate = deferred(); return saveGate; },
    gateStop() { stopGate = deferred(); return stopGate; },
    gateSend(status = 'running', rerender = true) { sendStatus = status; renderOnSend = rerender; sendGate = deferred(); return sendGate; },
    failStop(value = true) { stopResult = !value; },
    failLoad(error) { loadError = error; }, failSave(error) { saveError = error; },
    failDecision() { decideResult = 'failed'; },
    retryLoad() {
      const visit = node => {
        if (!node || typeof node !== 'object') return null;
        if (node.props?.role === 'alert') assert.match(node.props.className, /\bpointer-events-auto\b/, 'Refresh recovery receives pointer input through the stage overlay');
        if (node.type === 'button' && node.props?.onClick) return node;
        for (const child of [node.props?.children].flat()) { const found = visit(child); if (found) return found; }
        return null;
      };
      const button = visit(rendered); assert.ok(button, 'Refresh error offers a retry'); button.props.onClick();
    },
    unmount() { disposed = true; for (const slot of slots) slot?.cleanup?.(); },
  };
}

(async () => {
  const contextSuffix = '\n\n@[导演台](node:stage-1)\n当前任务范围：编辑该三维导演台，保留未涉及的场景内容。';
  const prompt = '  让 @[角色](node:actor-1) 向前走\n';
  assert.equal(displayUserMessage(prompt + contextSuffix), prompt, 'Only the exact generated trailing context is hidden');
  for (const text of [prompt, '@[导演台](node:stage-1)', prompt + contextSuffix + '\n继续保留以上文字', prompt + contextSuffix.replace('保留', '删除')]) {
    assert.equal(displayUserMessage(text), text, 'Genuine mentions, similar wording and non-trailing context remain intact');
  }
  const originalTimeline = [{ type: 'user', key: 'old-user', text: prompt + contextSuffix }, { type: 'assistant', key: 'answer', text: contextSuffix }];
  const messages = mount(null, originalTimeline); await tick();
  assert.equal(messages.ctl.timeline[0].text, prompt, 'The displayed user message contains only user input');
  assert.equal(messages.ctl.timeline[1].text, contextSuffix, 'Assistant messages are not rewritten');
  assert.equal(originalTimeline[0].text, prompt + contextSuffix, 'Display cleanup never changes saved history');
  assert.equal(messages.controllerOptions.stageNodeId, 'stage', 'The director target still travels through scoped sessions');
  const attachments = [{ asset_id: 'asset-1' }];
  assert.equal(await messages.ctl.send(prompt, attachments), true); await tick();
  assert.deepEqual(messages.sends, [[prompt, attachments]], 'New messages and attachments pass through without appending internal instructions');
  messages.unmount();

  for (const status of ['queued', 'running', 'recovering']) {
    const panel = mount(status); await tick();
    assert.equal(panel.locked, true, `${status} owns the scene revision`);
    assert.equal(panel.runActive, true, 'The active run keeps its lifecycle observer mounted');
    panel.close(); assert.equal(panel.closed, 1, 'An active run may collapse the dock without unmounting its observer');
    assert.equal(panel.locked, true, 'Collapsing presentation retains the active revision lock');
    panel.unmount();
    assert.equal(panel.locked, false, 'Unmount clears the parent editor lock');
    assert.equal(panel.runActive, false, 'Unmount clears active-run state');
  }

  for (const waiting of ['waiting_input', 'waiting_approval']) {
    const panel = mount('running'); await tick();
    const gate = panel.gateLoad(); panel.setStatus(waiting); await tick();
    assert.deepEqual(panel.events, ['load'], `${waiting} reads Agent edits before allowing manual changes`);
    assert.equal(panel.locked, true, 'The editor stays locked until the authoritative revision loads');
    assert.equal(await panel.ctl.send('too early'), false, 'A refresh cannot race with another save');
    gate.resolve(); await tick();
    assert.equal(panel.locked, false, `${waiting} permits stage interaction`);
    assert.equal(panel.runActive, true, 'A paused run still prevents losing its observer');
    panel.setStatus(waiting); await tick();
    assert.deepEqual(panel.events, ['load'], 'Repeated waiting events do not discard manual edits');
    panel.setStatus('cancelled'); await tick();
    assert.deepEqual(panel.events, ['load'], 'Stopping a paused run preserves unsaved manual edits');
    assert.equal(panel.locked, false);
    panel.unmount();
  }

  const initialWait = mount('waiting_input'); await tick();
  assert.deepEqual(initialWait.events, ['load'], 'Reopening a waiting run loads its latest scene');
  assert.equal(initialWait.locked, false); initialWait.unmount();

  const answer = mount('waiting_input'); await tick(); answer.events.length = 0;
  const save = answer.gateSave();
  const deciding = answer.ctl.decide('approval', { decision: 'approve', answer: 'use this motion' }); await tick();
  assert.deepEqual(answer.events, ['save'], 'Answering first persists manual stage edits');
  assert.equal(answer.locked, true, 'Saving before an answer locks edits');
  save.resolve(); assert.equal(await deciding, 'ok'); await tick();
  assert.deepEqual(answer.events, ['save', 'decide'], 'Agent resumes only after saving succeeds');
  assert.equal(answer.locked, true, 'The resumed run owns the scene');
  answer.setStatus('completed'); await tick();
  assert.deepEqual(answer.events, ['save', 'decide', 'load'], 'Finishing a resumed run reloads Agent changes');
  assert.equal(answer.locked, false); answer.unmount();

  const failedSave = mount('waiting_approval'); await tick(); failedSave.events.length = 0;
  failedSave.failSave(new Error('保存失败'));
  assert.equal(await failedSave.ctl.decide('approval', { decision: 'approve' }), 'failed'); await tick();
  assert.deepEqual(failedSave.events, ['save'], 'A failed save never resumes the Agent');
  assert.equal(failedSave.locked, false, 'A failed save returns control to the paused editor');
  assert.ok(failedSave.errors.includes('保存失败')); failedSave.unmount();

  const failedDecision = mount('waiting_input'); await tick(); failedDecision.events.length = 0;
  failedDecision.failDecision();
  assert.equal(await failedDecision.ctl.decide('approval', { decision: 'reject' }), 'failed'); await tick();
  assert.deepEqual(failedDecision.events, ['save', 'decide']);
  assert.equal(failedDecision.locked, false, 'An unsuccessful answer leaves the paused editor usable');
  failedDecision.unmount();

  for (const [status, expected] of [['running', ['send']], ['waiting_input', ['save', 'send']]]) {
    const panel = mount(status); await tick(); panel.events.length = 0;
    assert.equal(await panel.ctl.send('adjust the scene'), true); await tick();
    assert.deepEqual(panel.events, expected, 'Only paused interjections may save the local scene');
    panel.unmount();
  }

  const lateRefresh = mount('running'); await tick();
  const delayed = lateRefresh.gateLoad(); lateRefresh.setStatus('waiting_input'); await tick();
  lateRefresh.setStatus('running'); delayed.resolve(); await tick();
  assert.equal(lateRefresh.locked, true, 'A late waiting refresh never unlocks a resumed run');
  lateRefresh.unmount();

  const queuedRefresh = mount('running'); await tick();
  const firstLoad = queuedRefresh.gateLoad(); queuedRefresh.setStatus('waiting_input'); await tick();
  queuedRefresh.setStatus('running');
  const secondLoad = queuedRefresh.gateLoad(); queuedRefresh.setStatus('waiting_approval'); await tick();
  assert.deepEqual(queuedRefresh.events, ['load'], 'Rapid phase changes serialize authoritative scene loads');
  firstLoad.resolve(); await tick();
  assert.deepEqual(queuedRefresh.events, ['load', 'load']);
  assert.equal(queuedRefresh.locked, true, 'The first response cannot unlock a newer queued refresh');
  assert.equal(await queuedRefresh.ctl.decide('approval', { decision: 'approve' }), 'failed');
  secondLoad.resolve(); await tick();
  assert.equal(queuedRefresh.locked, false, 'Only the final scene response releases manual editing');
  queuedRefresh.unmount();

  const failedRefresh = mount('running'); await tick();
  failedRefresh.failLoad(new Error('加载失败')); failedRefresh.setStatus('waiting_input'); await tick();
  assert.equal(failedRefresh.locked, true, 'An unreadable authoritative scene remains protected');
  assert.equal(await failedRefresh.ctl.decide('approval', { decision: 'approve' }), 'failed');
  assert.equal(failedRefresh.events.includes('decide'), false, 'A refresh failure blocks answers that could overwrite scene edits');
  failedRefresh.failLoad(null); failedRefresh.retryLoad(); await tick();
  assert.equal(failedRefresh.locked, false, 'Retrying scene loading restores interaction');
  failedRefresh.unmount();

  const takeover = mount('running'); await tick();
  const abort = takeover.gateStop(), finalScene = takeover.gateLoad();
  const takingOver = takeover.takeOver();
  assert.equal(takeover.takeOver(), takingOver, 'Repeated takeover clicks share one stop operation');
  await tick();
  assert.equal(takeover.stopping, true);
  assert.deepEqual(takeover.events, ['stop:run'], 'Only this stage run is canceled, with no scene read before abort completes');
  assert.equal(takeover.locked, true);
  assert.equal(await takeover.ctl.send('too early'), false);
  abort.resolve(); await tick();
  assert.deepEqual(takeover.events, ['stop:run', 'load'], 'The terminal run event does not trigger an extra scene read during takeover');
  assert.equal(takeover.locked, true, 'Cancel success alone cannot release the canvas');
  assert.equal(takeover.stopping, true, 'The takeover button remains pending through final synchronization');
  finalScene.resolve(); assert.equal(await takingOver, true); await tick();
  assert.equal(takeover.locked, false);
  assert.equal(takeover.stopping, false); takeover.unmount();

  const failedStop = mount('running'); await tick(); failedStop.failStop();
  assert.equal(await failedStop.ctl.stop(), false); await tick();
  assert.equal(failedStop.locked, true, 'A swallowed cancel error must never look like a successful takeover');
  assert.deepEqual(failedStop.events, ['stop:run']);
  assert.equal(await failedStop.ctl.send('do not resume'), false, 'A failed takeover blocks new mutations until stopping is retried');
  failedStop.failStop(false);
  assert.equal(await failedStop.takeOver(), true); await tick();
  assert.deepEqual(failedStop.events, ['stop:run', 'stop:run', 'load']);
  assert.equal(failedStop.locked, false); failedStop.unmount();

  const terminalStopFailure = mount('running'); await tick(); terminalStopFailure.failStop();
  const draining = terminalStopFailure.gateStop();
  const failedDrain = terminalStopFailure.takeOver(); await tick();
  terminalStopFailure.setStatus('canceled');
  draining.resolve(); assert.equal(await failedDrain, false); await tick();
  assert.equal(terminalStopFailure.locked, true, 'A polled terminal status cannot release control before the cancel/drain request succeeds');
  terminalStopFailure.failStop(false);
  assert.equal(await terminalStopFailure.takeOver(), true); await tick();
  assert.deepEqual(terminalStopFailure.events, ['stop:run', 'stop:run', 'load'], 'A failed drain retries the remembered run id even after it is terminal in the store');
  assert.equal(terminalStopFailure.locked, false); terminalStopFailure.unmount();

  const takeoverLoadFailure = mount('running'); await tick(); takeoverLoadFailure.failLoad(new Error('最终同步失败'));
  assert.equal(await takeoverLoadFailure.takeOver(), false); await tick();
  assert.equal(takeoverLoadFailure.locked, true, 'Failed final synchronization leaves the scene protected');
  takeoverLoadFailure.failLoad(null); takeoverLoadFailure.retryLoad(); await tick();
  assert.equal(takeoverLoadFailure.locked, false, 'The existing reload recovery completes the takeover');
  takeoverLoadFailure.unmount();

  const beforeStart = mount(); await tick();
  const preparingSave = beforeStart.gateSave();
  const pendingSend = beforeStart.ctl.send('start a new scene'); await tick();
  const stopBeforeStart = beforeStart.takeOver(); await tick();
  assert.equal(beforeStart.locked, true);
  preparingSave.resolve();
  assert.equal(await pendingSend, false, 'Takeover while saving prevents the pending run from starting');
  assert.equal(await stopBeforeStart, true); await tick();
  assert.deepEqual(beforeStart.events, ['save'], 'No Agent run means no reload that could discard unsaved local edits');
  assert.equal(beforeStart.locked, false); beforeStart.unmount();

  const creating = mount(); await tick();
  const creation = creating.gateSend('running', false);
  const newRun = creating.ctl.send('create a camera track'); await tick();
  const stopCreating = creating.takeOver(); await tick();
  assert.deepEqual(creating.events, ['save', 'send'], 'Takeover waits for an in-flight create request to expose its run id');
  creation.resolve(); assert.equal(await newRun, true); assert.equal(await stopCreating, true); await tick();
  assert.deepEqual(creating.events, ['save', 'send', 'stop:run', 'load'], 'Fresh scoped store state cancels a new run before React has rerendered');
  assert.equal(creating.locked, false); creating.unmount();

  const stopPaused = mount('waiting_input'); await tick(); stopPaused.events.length = 0;
  assert.equal(await stopPaused.takeOver(), true); await tick();
  assert.deepEqual(stopPaused.events, ['stop:run'], 'Stopping an already yielded run preserves unsaved manual changes');
  assert.equal(stopPaused.locked, false); stopPaused.unmount();

  console.log('Stage Agent smoke passed: scoped takeover, abort and final-load gates, failed-stop recovery, startup cancellation, paused edits and revision refresh races');
})().catch(error => { console.error(error); process.exitCode = 1; });

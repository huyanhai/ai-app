const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

const tick = () => new Promise(resolve => setImmediate(resolve));
const source = file => ts.transpileModule(readFileSync(resolve(__dirname, file), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
const panelSource = source('../components/agent/agent-panel.tsx');
const attachmentsSource = source('../components/agent/use-agent-attachments.ts');

// Execute the shared panel and attachment hook; only substitute React scheduling and child UI.
function mount(expanded = false, fixed = false) {
  const slots = [], effects = [], changes = [], sent = [];
  let cursor = 0, queued = false, disposed = false, rendered, stopped = 0, cleared = 0, sendResult = false;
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
  };
  const names = ['AgentComposer', 'AgentEmpty', 'AgentHeader', 'AgentLoading', 'ApprovalCard', 'MessageList', 'RunStrip', 'SteerTray', 'AgentToastHost', 'WatchStrip'];
  const components = Object.fromEntries(names.map(name => [name, Object.assign(() => {}, { displayName: name })]));
  const jsx = (type, props, key) => ({ type, props, key });
  const evaluate = (code, overrides) => {
    const module = { exports: {} };
    new Function('require', 'module', 'exports', code)(name => {
      assert.ok(Object.hasOwn(overrides, name), `Unexpected shared-panel import: ${name}`);
      return overrides[name];
    }, module, module.exports);
    return module.exports;
  };
  const attachmentModule = evaluate(attachmentsSource, {
    react,
    '@/api/agent': { uploadAgentAsset: async () => ({ id: 'asset-1' }) },
    './toast': { toast: { warning() {} } },
  });
  const settings = { showThinking: false, dockWidth: 430, patch() {} };
  const useAgentSettings = selector => selector ? selector(settings) : settings;
  useAgentSettings.getState = () => settings;
  const imports = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'fragment' },
    'motion/react': { AnimatePresence: 'animate-presence', motion: { div: 'motion.div' }, useReducedMotion: () => false },
    '@/lib/utils': { cn: (...values) => values.filter(Boolean).join(' ') },
    '@/store/agent-settings': { DOCK_WIDTH: { min: 320, max: 640, default: 430 }, useAgentSettings },
    './use-agent-attachments': attachmentModule,
  };
  for (const name of names) {
    const file = name.replace(/[A-Z]/g, (letter, index) => `${index ? '-' : ''}${letter.toLowerCase()}`);
    imports[`./${name === 'AgentToastHost' ? 'toast' : file}`] = { [name]: components[name] };
  }
  const { AgentPanel } = evaluate(panelSource, imports);
  const ctl = {
    timeline: [], sessions: [], session: null, busy: false, sending: false, opening: false, openFailed: false,
    modelKey: 'model', context: { tokens: 0, window: 32000 }, pending: null, watch: null, strip: null,
    send: async (message, attachments) => { sent.push({ message, attachments }); return sendResult; },
    stop: () => { stopped++; }, reload() {}, retry() {}, hidePlan() {}, cancelWatch() {}, newSession() {},
  };
  const props = {
    ctl, models: [{ key: 'model', vision: true }], selection: [], nodes: [], refNodes: [], variant: 'stage', expanded, docked: fixed,
    onExpandedChange: fixed ? undefined : value => { changes.push(value); props.expanded = value; schedule(); },
    onDockedChange: fixed ? undefined : value => { props.docked = value; if (value) props.expanded = true; schedule(); },
    onClose: fixed ? undefined : () => { props.expanded = false; props.docked = false; schedule(); },
  };
  function render() { cursor = 0; rendered = AgentPanel(props); while (effects.length) effects.shift()(); }
  function find(type) {
    const matches = [];
    const visit = (node, path = [], ancestors = []) => {
      if (Array.isArray(node)) { node.forEach((child, i) => visit(child, [...path, i], ancestors)); return; }
      if (!node || typeof node !== 'object') return;
      const name = typeof node.type === 'function' ? node.type.displayName ?? node.type.name : node.type;
      const next = [...path, `${name}:${node.key ?? ''}`];
      if (node.type === type) matches.push({ node, path: next, ancestors });
      visit(node.props?.children, next, [...ancestors, node]);
    };
    visit(rendered); assert.equal(matches.length, 1, `One mounted ${type.displayName ?? type}`); return matches[0];
  }
  const composer = () => find(components.AgentComposer);
  const header = () => find(components.AgentHeader);
  render();
  const editorRef = composer().node.props.editorRef;
  const editor = { clear() { cleared++; composer().node.props.onTextChange(''); }, focus() {}, setText(text) { composer().node.props.onTextChange(text); } };
  editorRef.current = editor;
  return {
    ctl, changes, sent, composer, header,
    get stopped() { return stopped; }, get cleared() { return cleared; }, get expanded() { return props.expanded; },
    get rendered() { return rendered; }, get editorRef() { return editorRef; }, get editor() { return editor; },
    setExpanded(value) { props.expanded = value; render(); },
    setPending(id) { ctl.pending = id ? { id, kind: 'ask' } : null; render(); },
    setSendResult(value) { sendResult = value; },
    render,
    focusComposer() {
      const target = { tagName: 'DIV', isContentEditable: true, closest: () => target };
      const parents = composer().ancestors.slice().reverse();
      const node = parents.find(item => item.props?.onFocusCapture || item.props?.onFocus);
      assert.ok(node, 'Focusing the compact composer can expand the conversation');
      (node.props.onFocusCapture ?? node.props.onFocus)({ target, currentTarget: target });
    },
    unmount() { disposed = true; for (const slot of slots) slot?.cleanup?.(); },
  };
}

function verifyStageMount() {
  const file = resolve(__dirname, '../components/stage/director-stage.tsx');
  const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const panels = [];
  const visit = node => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(ast) === 'StageAgentPanel') panels.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast); assert.equal(panels.length, 1, 'The stage owns one Agent controller');
  const ancestors = [];
  for (let node = panels[0].parent; node; node = node.parent) ancestors.push(node);
  assert.ok(!ancestors.some(node => ts.isConditionalExpression(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)), 'The fixed sidebar never conditionally unmounts its controller');
  const elements = ancestors.filter(ts.isJsxElement).map(node => node.openingElement);
  assert.ok(!elements.some(node => node.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'inert' && attribute.initializer?.getText(ast).includes('agentBusy'))), 'Agent controls remain outside the Agent-locked stage region');
  const workspace = ancestors.find(node => ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'data-stage-workspace'));
  assert.ok(workspace, 'The Agent host belongs to the shared flex workspace');
  const editor = workspace.children.find(node => ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'data-stage-editor'));
  assert.ok(editor?.getText(ast).includes('<header'), 'The stage toolbar belongs to the left editor column');
  assert.ok(editor?.getText(ast).includes('<StageTimeline'), 'Viewport and timeline share the editor column beside the Agent');
  assert.ok(editor?.getText(ast).includes('data-stage-agent-anchor'), 'The Agent centers against the canvas viewport rather than the inspector');
  assert.ok(!editor.getText(ast).includes('<StageAgentPanel'), 'The dock occupies its own column outside the editable stage');
  const controlOverlays = [];
  const visitControls = node => {
    if (ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'data-stage-ai-control')) controlOverlays.push(node);
    ts.forEachChild(node, visitControls);
  };
  visitControls(ast);
  assert.equal(controlOverlays.length, 1, 'One control indicator surrounds the editable stage');
  const overlay = controlOverlays[0];
  const controlAncestors = [];
  for (let node = overlay.parent; node; node = node.parent) controlAncestors.push(node);
  assert.ok(controlAncestors.includes(editor), 'The AI control indicator covers the entire editor beside the conversation');
  assert.ok(controlAncestors.some(node => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && node.left.getText(ast) === 'agentBusy'), 'The indicator disappears when the Agent releases control');
  const hasInert = node => ts.isJsxElement(node) && node.openingElement.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'inert');
  assert.ok(!controlAncestors.some(hasInert), 'The control indicator remains outside the locked editor subtrees');
  const controlButtons = [];
  const visitControlButtons = node => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(ast) === 'button') controlButtons.push(node);
    ts.forEachChild(node, visitControlButtons);
  };
  visitControlButtons(overlay);
  assert.equal(controlButtons.length, 1, 'The AI control indicator has one exit action');
  const exitControl = controlButtons[0];
  const exitAncestors = [];
  for (let node = exitControl.parent; node; node = node.parent) exitAncestors.push(node);
  assert.ok(exitAncestors.includes(editor) && !exitAncestors.some(hasInert), 'Exit AI control stays interactive inside the editor');
  assert.ok(overlay.getText(ast).includes('pointer-events-none absolute inset-0 z-[70]'), 'The control border does not block pointer events or cover the conversation');
  assert.ok(overlay.getText(ast).includes('pointer-events-auto') && overlay.getText(ast).includes('inset_0_0_0_1px') && overlay.getText(ast).includes('inset_0_0_32px'), 'The indicator uses an inset blue border and shadow with an interactive pill');
  assert.ok(overlay.getText(ast).includes('AI 正在控制导演台') && overlay.getText(ast).includes('退出 AI 控制'), 'The control pill identifies AI ownership and offers an exit');
  const exitAttributes = exitControl.openingElement.attributes.properties.filter(ts.isJsxAttribute);
  assert.equal(exitAttributes.find(attribute => attribute.name.getText(ast) === 'disabled')?.initializer?.getText(ast), '{agentStopping}', 'Repeated stop requests are disabled while handing back control');
  assert.ok(exitAttributes.find(attribute => attribute.name.getText(ast) === 'onClick')?.initializer?.getText(ast).includes('agentControl.current?.stop()'), 'Exit delegates to the mounted Agent stop handle');
  assert.ok(overlay.getText(ast).includes('正在交还控制权…') && overlay.getText(ast).includes('退出中…'), 'Stopping has visible handoff feedback');
  const sidebar = elements.find(node => node.tagName.getText(ast) === 'StageAgentSidebar');
  assert.ok(sidebar, 'The conversation uses the stage Agent host');
  assert.ok(sidebar.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === 'docked' && attribute.initializer?.getText(ast).includes('agentDocked')), 'The host switches between sidebar and canvas overlay without unmounting');
  const attributes = panels[0].attributes.properties.filter(ts.isJsxAttribute).map(attribute => attribute.name.getText(ast));
  assert.ok(attributes.includes('docked') && attributes.includes('expanded'), 'The same conversation supports docked, floating, and compact presentation');
  assert.ok(attributes.includes('controlRef') && attributes.includes('onStoppingChange'), 'The mounted Agent shares stop control and handoff state with the editor');
  for (const name of ['onExpandedChange', 'onDockedChange', 'onClose']) assert.ok(attributes.includes(name), `The stage Agent exposes ${name} to switch presentation modes`);
  assert.ok(!readFileSync(file, 'utf8').includes('label="导演台 Agent"'), 'The stage toolbar no longer has the Agent toggle');
}

(async () => {
  global.window = { innerWidth: 1440, addEventListener() {}, removeEventListener() {} };
  global.ResizeObserver = class { observe() {} disconnect() {} };
  global.crypto ??= require('node:crypto').webcrypto;
  const panel = mount(false); await tick();
  assert.equal(panel.composer().node.props.compact, true, 'The collapsed stage presents the compact composer');
  assert.equal(panel.composer().node.props.onExpand, undefined, 'The compact composer no longer exposes the removed expand button');
  assert.equal(panel.rendered.props['data-agent-layout'], 'compact');
  assert.ok(panel.header().ancestors.some(node => /\bhidden\b/.test(node.props?.className ?? '')), 'Compact mode hides the existing history instead of removing it');
  assert.match(panel.rendered.props.className, /pointer-events-auto/, 'Only the dock receives overlay input');
  const path = panel.composer().path;
  panel.composer().node.props.onTextChange('保留这个镜头的草稿'); await tick();
  panel.composer().node.props.attachments.addDocuments([{ name: 'shot.md', type: 'text/markdown', size: 12 }]); await tick();
  const attachmentItems = panel.composer().node.props.attachments.items;
  assert.equal(attachmentItems[0].status, 'done');
  const stableDraft = () => {
    const current = panel.composer();
    assert.deepEqual(current.path, path, 'Layout changes preserve the mounted composer position');
    assert.equal(current.node.props.editorRef, panel.editorRef, 'Layout changes preserve the editor ref');
    assert.equal(current.node.props.editorRef.current, panel.editor, 'Layout changes preserve the live editor');
    assert.equal(current.node.props.text, '保留这个镜头的草稿', 'Layout changes preserve the draft');
    assert.equal(current.node.props.attachments.items, attachmentItems, 'Layout changes preserve uploaded attachment objects');
  };
  panel.focusComposer(); await tick();
  assert.equal(panel.expanded, true, 'Focus expands the compact prompt'); stableDraft();
  assert.equal(panel.rendered.props['data-agent-layout'], 'expanded');
  assert.equal(panel.composer().node.props.compact, false);
  assert.match(panel.rendered.props.className, /select-text/, 'Stage messages override the non-selectable scene');
  const captures = new Set();
  const dragTarget = { setPointerCapture: id => captures.add(id), hasPointerCapture: id => captures.has(id), releasePointerCapture: id => captures.delete(id) };
  const stageBounds = { getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 800 }) };
  const panelHost = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 500 }),
    closest: selector => selector === '[data-agent-drag-bounds]' ? stageBounds : null,
  };
  panel.rendered.props.ref.current = {
    getBoundingClientRect: () => ({ left: 200, top: 200, right: 660, bottom: 760 }),
    parentElement: panelHost,
  };
  const pointer = (x, y, extra = {}) => ({ button: 0, pointerId: 1, clientX: x, clientY: y, target: { closest: () => null }, currentTarget: dragTarget, preventDefault() {}, ...extra });
  panel.header().node.props.dragHandlers.onPointerDown(pointer(400, 220, { target: { closest: () => ({ tagName: 'BUTTON' }) } }));
  assert.equal(captures.size, 0, 'Header buttons retain their click behavior');
  panel.header().node.props.dragHandlers.onPointerDown(pointer(400, 220));
  assert.ok(captures.has(1), 'Header dragging captures the pointer');
  panel.header().node.props.dragHandlers.onPointerMove(pointer(500, 160)); await tick();
  assert.equal(panel.rendered.props.style.transform, 'translate(100px, -60px)'); stableDraft();
  panel.header().node.props.dragHandlers.onPointerMove(pointer(5000, 5000)); await tick();
  assert.equal(panel.rendered.props.style.transform, 'translate(540px, 40px)', 'Dragging can enter the timeline while staying inside the full-stage host');
  panel.header().node.props.dragHandlers.onPointerCancel(pointer(5000, 5000));
  assert.equal(captures.size, 0, 'Cancelling the drag releases capture');
  panel.header().node.props.dragHandlers.onPointerMove(pointer(400, 220)); await tick();
  assert.equal(panel.rendered.props.style.transform, 'translate(540px, 40px)', 'Cancelled pointers cannot move the panel');
  assert.equal(typeof panel.header().node.props.onToggleDocked, 'function', 'The stage header can dock the conversation');
  panel.header().node.props.onToggleDocked(); await tick();
  assert.equal(panel.header().node.props.docked, true, 'Docking updates the header action'); stableDraft();
  assert.equal(panel.rendered.props['data-agent-layout'], 'docked');
  assert.equal(panel.rendered.props.style.width, '100%');
  assert.equal(panel.rendered.props.style.height, '100%');
  assert.equal(panel.rendered.props.style.transform, undefined);
  assert.equal(panel.header().node.props.dragHandlers, undefined, 'A docked panel does not drag over the scene');
  panel.header().node.props.onToggleDocked(); await tick();
  assert.equal(panel.header().node.props.docked, false); stableDraft();
  panel.ctl.busy = true; panel.render();
  panel.header().node.props.onClose(); await tick();
  assert.equal(panel.expanded, false, 'The close action returns to the compact prompt');
  assert.equal(panel.stopped, 0, 'Collapsing the dock does not stop its active Agent'); stableDraft();
  panel.ctl.busy = false; panel.render();
  panel.composer().node.props.onSend('保留这个镜头的草稿'); await tick();
  assert.equal(panel.expanded, true, 'Sending expands the conversation');
  assert.deepEqual(panel.sent[0], { message: '保留这个镜头的草稿', attachments: [{ asset_id: 'asset-1' }] });
  assert.equal(panel.cleared, 0, 'Failed sends do not clear the editor'); stableDraft();
  panel.setExpanded(false); panel.setPending('approval-1'); await tick();
  assert.equal(panel.expanded, true, 'A new approval automatically opens the dock'); stableDraft();
  assert.ok(panel.composer().ancestors.some(node => /\bhidden\b/.test(node.props?.className ?? '')), 'Approvals hide the mounted draft editor');
  panel.setExpanded(false); await tick();
  assert.equal(panel.expanded, false, 'The same approval does not prevent collapsing the dock'); stableDraft();
  panel.setPending('approval-2'); await tick();
  assert.equal(panel.expanded, true, 'A later approval opens a collapsed dock again'); stableDraft();
  panel.setPending(null); await tick();
  panel.setExpanded(false); panel.setSendResult(true);
  panel.composer().node.props.onSend('保留这个镜头的草稿'); await tick();
  assert.equal(panel.expanded, true);
  assert.equal(panel.cleared, 1, 'Successful sends clear the same editor');
  assert.equal(panel.composer().node.props.text, '');
  assert.deepEqual(panel.composer().node.props.attachments.items, [], 'Successful sends clear uploaded attachments');
  panel.unmount();
  const fixed = mount(true, true); await tick();
  assert.equal(fixed.rendered.props['data-agent-layout'], 'docked');
  assert.equal(fixed.rendered.props.style.width, '100%');
  assert.equal(fixed.rendered.props.style.height, '100%');
  assert.equal(fixed.header().node.props.onToggleDocked, undefined, 'The fixed sidebar has no floating-window control');
  assert.equal(fixed.header().node.props.onClose, undefined, 'The fixed sidebar has no collapse control');
  assert.equal(fixed.header().node.props.dragHandlers, undefined, 'Only the divider resizes the fixed sidebar');
  fixed.unmount();
  verifyStageMount();
  console.log('Stage Agent layout smoke passed: full-height fixed sidebar, stage toolbar isolation, persistent composer, send retention, approval visibility and pointer isolation');
})().catch(error => { console.error(error); process.exitCode = 1; });

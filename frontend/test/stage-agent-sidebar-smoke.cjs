const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

const tick = () => new Promise(resolve => setImmediate(resolve));
const code = ts.transpileModule(readFileSync(resolve(__dirname, '../components/stage/agent-sidebar.tsx'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

// Run the production component with React scheduling and DOM measurements supplied by the fixture.
function mount(containerWidth = 1600, docked = true, timelineHeight = 300) {
  const slots = [], effects = [], observers = [], captures = new Set();
  const editor = { getBoundingClientRect: () => ({ left: 0, right: containerWidth }) };
  const anchor = { getBoundingClientRect: () => ({ left: 80, right: containerWidth - 300 }) };
  const workspace = {
    clientWidth: containerWidth,
    getBoundingClientRect: () => ({ left: 0, right: containerWidth }),
    querySelector(selector) {
      if (selector === '[data-stage-editor]') return editor;
      if (selector === '[data-stage-agent-anchor]') return anchor;
      return null;
    },
  };
  const element = { parentElement: workspace };
  const child = { type: 'conversation', props: { draft: '保留会话草稿', attachments: [{ id: 'asset-1' }] } };
  const props = { children: child, inert: false, docked, timelineHeight };
  let cursor = 0, rendered, queued = false, disposed = false, prevented = 0;
  const changed = (before, after) => !before || before.length !== after.length || before.some((item, i) => !Object.is(item, after[i]));
  const schedule = () => {
    if (queued || disposed) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (!disposed) render(); });
  };
  const react = {
    useState(initial) {
      const i = cursor++;
      slots[i] ??= { value: typeof initial === 'function' ? initial() : initial };
      return [slots[i].value, patch => {
        const next = typeof patch === 'function' ? patch(slots[i].value) : patch;
        if (!Object.is(next, slots[i].value)) { slots[i].value = next; schedule(); }
      }];
    },
    useRef(initial) { const i = cursor++; slots[i] ??= { current: initial }; return slots[i]; },
    useEffect(fn, deps) {
      const i = cursor++;
      if (changed(slots[i]?.deps, deps)) {
        const previous = slots[i]; slots[i] = { deps };
        effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  class ResizeObserver {
    constructor(callback) { this.callback = callback; this.targets = []; this.disconnected = false; observers.push(this); }
    observe(target) { this.targets.push(target); }
    disconnect() { this.disconnected = true; }
  }
  const jsx = (type, props, key) => ({ type, props, key });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'ResizeObserver', code)(name => {
    if (name === 'react') return react;
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    throw new Error(`Unexpected sidebar import: ${name}`);
  }, module, module.exports, ResizeObserver);
  const { StageAgentSidebar } = module.exports;
  function render() {
    cursor = 0;
    rendered = StageAgentSidebar(props);
    rendered.props.ref.current = element;
    while (effects.length) effects.shift()();
  }
  const target = {
    setPointerCapture: id => captures.add(id),
    hasPointerCapture: id => captures.has(id),
    releasePointerCapture: id => captures.delete(id),
  };
  const pointer = (x, overrides = {}) => ({
    clientX: x, pointerId: 1, button: 0, isPrimary: true, currentTarget: target,
    preventDefault() { prevented++; }, ...overrides,
  });
  render();
  const separator = () => rendered.props.children[0];
  return {
    child, captures, observers, workspace, editor, anchor, pointer, separator,
    get rendered() { return rendered; },
    get width() { return rendered.props.style.width; },
    get prevented() { return prevented; },
    setInert(value) { props.inert = value; render(); },
    resizeContainer(value) { workspace.clientWidth = value; observers[0].callback(); },
    stableChild() { assert.equal(rendered.props.children[1], child, 'Resizing preserves the exact conversation child element'); },
    unmount() { disposed = true; for (const slot of slots) slot?.cleanup?.(); },
  };
}

(async () => {
  const sidebar = mount(); await tick();
  assert.equal(sidebar.rendered.type, 'aside');
  assert.equal(sidebar.rendered.props['aria-label'], '导演台会话侧栏');
  assert.match(sidebar.rendered.props.className, /\bh-full\b/, 'The sidebar fills the page height');
  assert.equal(sidebar.width, 460);
  assert.equal(sidebar.observers.length, 1);
  assert.deepEqual(sidebar.observers[0].targets, [sidebar.workspace, sidebar.editor, sidebar.anchor], 'Layout follows the workspace and canvas bounds');
  assert.equal(sidebar.separator().props.role, 'separator');
  assert.equal(sidebar.separator().props['aria-orientation'], 'vertical');
  assert.equal(sidebar.separator().props.tabIndex, 0);
  assert.equal(sidebar.separator().props['aria-valuemin'], 320);
  assert.equal(sidebar.separator().props['aria-valuemax'], 810);
  assert.equal(sidebar.separator().props['aria-valuenow'], 460);
  sidebar.stableChild();

  sidebar.separator().props.onPointerDown(sidebar.pointer(1000, { button: 2 }));
  sidebar.separator().props.onPointerDown(sidebar.pointer(1000, { isPrimary: false }));
  sidebar.separator().props.onPointerMove(sidebar.pointer(800)); await tick();
  assert.equal(sidebar.captures.size, 0, 'Secondary buttons and non-primary pointers do not start a resize');
  assert.equal(sidebar.prevented, 0);
  assert.equal(sidebar.width, 460);

  sidebar.separator().props.onPointerDown(sidebar.pointer(1000));
  assert.ok(sidebar.captures.has(1), 'The resize handle captures its active pointer');
  assert.equal(sidebar.prevented, 1, 'Dragging the divider prevents text selection');
  sidebar.separator().props.onPointerMove(sidebar.pointer(850)); await tick();
  assert.equal(sidebar.width, 610, 'Dragging left widens the conversation and shrinks the canvas');
  sidebar.stableChild();
  sidebar.separator().props.onPointerMove(sidebar.pointer(2000, { pointerId: 2 })); await tick();
  assert.equal(sidebar.width, 610, 'A second pointer cannot move the active resize');
  sidebar.separator().props.onPointerDown(sidebar.pointer(900, { pointerId: 2 }));
  assert.deepEqual([...sidebar.captures], [1], 'A second primary pointer cannot replace the active resize');
  sidebar.separator().props.onPointerUp(sidebar.pointer(900, { pointerId: 2 }));
  sidebar.separator().props.onPointerMove(sidebar.pointer(950)); await tick();
  assert.equal(sidebar.width, 510, 'Releasing another pointer does not end the active resize');
  sidebar.separator().props.onPointerMove(sidebar.pointer(3000)); await tick();
  assert.equal(sidebar.width, 320, 'Dragging right respects the minimum conversation width');
  sidebar.separator().props.onPointerMove(sidebar.pointer(-3000)); await tick();
  assert.equal(sidebar.width, 810, 'Dragging left respects the maximum conversation width');
  sidebar.separator().props.onPointerUp(sidebar.pointer(-3000));
  assert.equal(sidebar.captures.size, 0, 'Pointer release releases capture');
  sidebar.separator().props.onPointerMove(sidebar.pointer(1000)); await tick();
  assert.equal(sidebar.width, 810, 'Released pointers cannot change the width');

  let keyPrevented = 0, keyStopped = 0;
  const key = key => ({ key, preventDefault() { keyPrevented++; }, stopPropagation() { keyStopped++; } });
  sidebar.separator().props.onKeyDown(key('Home')); await tick();
  assert.equal(sidebar.width, 320);
  sidebar.separator().props.onKeyDown(key('ArrowLeft')); await tick();
  assert.equal(sidebar.width, 336, 'Left arrow widens the conversation by one step');
  sidebar.separator().props.onKeyDown(key('ArrowRight')); await tick();
  assert.equal(sidebar.width, 320, 'Right arrow widens the canvas by one step');
  sidebar.separator().props.onKeyDown(key('ArrowRight')); await tick();
  assert.equal(sidebar.width, 320, 'Keyboard resizing respects the minimum');
  sidebar.separator().props.onKeyDown(key('End')); await tick();
  assert.equal(sidebar.width, 810);
  sidebar.separator().props.onKeyDown(key('ArrowLeft')); await tick();
  assert.equal(sidebar.width, 810, 'Keyboard resizing respects the maximum');
  assert.equal(keyPrevented, 6, 'Every handled resize key prevents its default behavior');
  assert.equal(keyStopped, 6, 'Handled resize keys cannot reach scene object movement shortcuts');
  sidebar.separator().props.onKeyDown({
    key: 'Enter',
    preventDefault() { throw new Error('Unrelated keys must retain their default behavior'); },
    stopPropagation() { throw new Error('Unrelated keys must keep bubbling'); },
  });
  assert.equal(keyPrevented, 6);
  assert.equal(keyStopped, 6);

  for (const stop of ['onPointerCancel', 'onLostPointerCapture']) {
    sidebar.separator().props.onPointerDown(sidebar.pointer(1000));
    sidebar.separator().props.onPointerMove(sidebar.pointer(1100)); await tick();
    const width = sidebar.width;
    if (stop === 'onLostPointerCapture') sidebar.captures.delete(1);
    sidebar.separator().props[stop](sidebar.pointer(1100));
    assert.equal(sidebar.captures.size, 0, `${stop} clears pointer capture`);
    sidebar.separator().props.onPointerMove(sidebar.pointer(1200)); await tick();
    assert.equal(sidebar.width, width, `${stop} prevents later pointer movement from resizing`);
  }

  sidebar.separator().props.onKeyDown(key('End')); await tick();
  sidebar.resizeContainer(1200); await tick();
  assert.equal(sidebar.separator().props['aria-valuemax'], 560, 'A smaller workspace reserves 640px for the editor');
  assert.equal(sidebar.width, 560, 'Narrowing the window clamps the existing conversation width');
  sidebar.resizeContainer(800); await tick();
  assert.equal(sidebar.separator().props['aria-valuemax'], 320, 'A narrow viewport never reverses the resize bounds');
  assert.equal(sidebar.width, 320);
  sidebar.resizeContainer(2000); await tick();
  assert.equal(sidebar.separator().props['aria-valuemax'], 810);
  assert.equal(sidebar.width, 320, 'Growing the window preserves the chosen conversation width');
  sidebar.setInert(true);
  assert.equal(sidebar.rendered.props.inert, true, 'History, export and loading locks are passed through');
  sidebar.stableChild();
  sidebar.setInert(false);
  assert.equal(sidebar.rendered.props.inert, false);
  sidebar.stableChild();
  sidebar.unmount();
  assert.equal(sidebar.observers[0].disconnected, true, 'Unmounting releases the workspace observer');

  const overlay = mount(1600, false, 300); await tick();
  assert.equal(overlay.rendered.props.style.position, 'absolute', 'Floating and minimized modes overlay the timeline workspace');
  assert.equal(overlay.rendered.props.style.inset, 0, 'The outer host spans the full stage for dragging');
  assert.equal(overlay.rendered.props['data-agent-drag-bounds'], '', 'The full-stage host supplies drag bounds');
  const panelHost = overlay.rendered.props.children.at(-1);
  assert.equal(panelHost.props.style.left, 0, 'Floating host starts at the editor left edge');
  assert.equal(panelHost.props.style.width, 1300, 'The panel centers within the canvas and excludes the inspector');
  assert.equal(panelHost.props.style.bottom, 342, 'The panel keeps its original height and timeline-safe position');
  assert.match(overlay.rendered.props.className, /pointer-events-none/, 'The overlay host leaves the scene clickable outside the Agent');
  assert.equal(panelHost.props.children, overlay.child, 'Changing host layout keeps the same Agent child mounted');
  overlay.unmount();
  console.log('Stage Agent sidebar smoke passed: pointer and keyboard resizing, width limits, cancellation, responsive clamping, persistent conversation and inert state');
})().catch(error => { console.error(error); process.exitCode = 1; });

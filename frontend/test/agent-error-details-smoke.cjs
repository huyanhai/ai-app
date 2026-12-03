const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

function loadTs(relativePath, overrides, jsx = false) {
  const source = readFileSync(resolve(__dirname, '..', relativePath), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      ...(jsx && { jsx: ts.JsxEmit.ReactJSX }),
    },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', output)((name) => {
    assert.ok(Object.hasOwn(overrides, name), `Unexpected import ${name} from ${relativePath}`);
    return overrides[name];
  }, module, module.exports);
  return module.exports;
}

const timeline = loadTs('lib/agent/timeline.ts', {
  './tool-labels': { toolLabel: (name) => name },
  './card': { parseCard: () => null },
  './session-state': {
    ACTIVE_RUN_STATUSES: ['queued', 'running', 'waiting_approval', 'waiting_input', 'recovering'],
    activeRunId: () => null,
  },
});
const originalError = `导演台操作失败：${'对象版本冲突；'.repeat(30)}`;
const activity = timeline.buildTimeline({
  events: [
    {
      session_id: 'session', canvas_id: 'canvas', run_id: 'run', seq: 1,
      type: 'tool.start', data: { id: 'call', name: 'stage_apply_ops', label: '修改导演台' },
      created_at: '2026-12-02T00:00:00.000Z',
    },
    {
      session_id: 'session', canvas_id: 'canvas', run_id: 'run', seq: 2,
      type: 'tool.end', data: {
        id: 'call', name: 'stage_apply_ops', is_error: true,
        summary: originalError.slice(0, 120), error_message: originalError,
      },
      created_at: '2026-12-02T00:00:01.000Z',
    },
  ],
  optimisticUsers: [], runs: {}, approvals: {}, plans: {}, feedback: {},
  watches: {}, stream: { runId: null, text: '', thinking: '' }, compacting: null,
}).find((item) => item.type === 'activity');
assert.ok(activity, 'Tool events form an activity group');
assert.equal(activity.tools[0].errorMessage, originalError, 'The full event error reaches the timeline');

function icon() { return null; }
const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
const activityGroup = loadTs('components/agent/activity-group.tsx', {
  react: { useState: (initial) => [initial, () => {}] },
  'react/jsx-runtime': { jsx, jsxs: jsx },
  'motion/react': { AnimatePresence: 'AnimatePresence', motion: { div: 'motion.div' } },
  'lucide-react': new Proxy({}, { get: () => icon }),
  '@/lib/agent/activity': {
    activitySummary: () => ({ icon: 'edit', phrase: '修改了导演台', seconds: null }),
    formatSeconds: String,
    toolIcon: () => 'edit',
  },
  '@/lib/utils': { cn: (...parts) => parts.filter(Boolean).join(' ') },
  './canvas': { focusAgentNodes: () => {} },
}, true);
const rendered = activityGroup.ActivityGroup({ item: activity });
const header = rendered.props.children[0];
assert.equal(header.props['aria-expanded'], true, 'Failed activity groups open by default');

const textNodes = [];
const renderedErrorParagraphs = [];
function collect(node) {
  if (typeof node === 'string') { textNodes.push(node); return; }
  if (Array.isArray(node)) { node.forEach(collect); return; }
  if (!node || typeof node !== 'object') return;
  if (node.type === 'p' && node.props?.children === originalError) renderedErrorParagraphs.push(node);
  if (node.type?.name === 'ToolRow') {
    collect(node.type(node.props));
    return;
  }
  collect(node.props?.children);
}
collect(rendered);
assert.ok(textNodes.includes(originalError), 'The full error message is rendered');
assert.match(renderedErrorParagraphs[0]?.props.className ?? '', /whitespace-pre-wrap.*break-words/, 'Long error messages wrap without clipping');
console.log('Agent error details smoke passed: full run errors reach the timeline and failed tool details open by default');

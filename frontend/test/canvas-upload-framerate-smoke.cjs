const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

const calls = [];
let failNext = false;
const fetch = async (_url, init) => {
  calls.push(JSON.parse(init.body));
  const ok = !failNext;
  failNext = false;
  return { ok, status: ok ? 201 : 503, json: async () => ok ? { url: `https://example.com/${calls.length}.mp4` } : { message: 'retry' } };
};
const source = readFileSync(resolve(__dirname, '../lib/canvas-history.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const moduleValue = { exports: {} };
new Function('require', 'module', 'exports', 'fetch', code)(require, moduleValue, moduleValue.exports, fetch);
const { canvasHistoryApi } = moduleValue.exports;

(async () => {
  const dataUrl = 'data:video/webm;base64,dmlkZW8=';
  const first = canvasHistoryApi.uploadAsset(dataUrl, 30);
  const duplicate = canvasHistoryApi.uploadAsset(dataUrl, 30);
  assert.equal(first, duplicate, 'Identical media and frame rate share one pending upload');
  assert.equal(await first, await duplicate);
  const otherRate = await canvasHistoryApi.uploadAsset(dataUrl, 60);
  assert.notEqual(otherRate, await first, 'Different frame rates must not reuse the earlier video');
  assert.deepEqual(calls, [{ dataUrl, frameRate: 30 }, { dataUrl, frameRate: 60 }]);
  await canvasHistoryApi.uploadAsset('data:image/png;base64,aW1hZ2U=');
  assert.deepEqual(calls.at(-1), { dataUrl: 'data:image/png;base64,aW1hZ2U=' }, 'Existing image upload payload stays compatible');
  failNext = true;
  await assert.rejects(canvasHistoryApi.uploadAsset(dataUrl, 24), /retry/);
  await assert.doesNotReject(canvasHistoryApi.uploadAsset(dataUrl, 24));
  assert.equal(calls.length, 5, 'Failed uploads can be retried with the same frame rate');
  console.log('Canvas upload smoke passed: selected frame rates, cache isolation, image compatibility and retry');
})().catch(error => { console.error(error); process.exitCode = 1; });

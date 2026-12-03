const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require(resolve(__dirname, '../../backend/node_modules/typescript'));

const source = readFileSync(resolve(__dirname, '../app/api/motions/[assetId]/route.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

function fixture(motion, cached, download) {
  const calls = [];
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'fetch', code)((name) => {
    if (name === 'node:path') return require(name);
    if (name === 'node:fs/promises') return {
      readFile: async (filename) => { calls.push(['read', filename]); if (cached) return cached; throw Error('ENOENT'); },
      mkdir: async (...args) => calls.push(['mkdir', ...args]),
      writeFile: async (...args) => calls.push(['write', ...args]),
    };
    if (name.endsWith('motion-catalog.json')) return [motion];
    throw Error(`Unexpected dependency ${name}`);
  }, module, module.exports, async (...args) => { calls.push(['fetch', ...args]); return download(...args); });
  return { calls, get: (id = motion.id) => module.exports.GET(new Request('http://localhost/api/motions/test'), { params: Promise.resolve({ assetId: id }) }) };
}

(async () => {
  const expiredLocal = { id: 'local', fileUrl: '/stage/motions/cache/local.fbx', expiresAt: 1 };
  const file = Buffer.from('Kaydara FBX Binary  \0\x1a\0');
  const local = fixture(expiredLocal, file);
  const localResponse = await local.get();
  assert.equal(localResponse.status, 200, 'Local motions remain available after the original URL expires');
  assert.deepEqual(Buffer.from(await localResponse.arrayBuffer()), file);
  assert.equal(local.calls.some(([call]) => call === 'fetch'), false);
  const missing = fixture(expiredLocal);
  assert.equal((await missing.get()).status, 503, 'Missing local files return a recoverable API error');
  assert.equal(missing.calls.some(([call]) => call === 'fetch'), false, 'Local URLs must not be fetched as remote URLs');
  assert.equal((await missing.get('unknown')).status, 404);

  const expired = fixture({ ...expiredLocal, fileUrl: 'https://example.test/expired.fbx' });
  assert.match((await expired.get()).status.toString(), /^503$/);
  const remote = { id: 'remote', fileUrl: 'https://example.test/motion.fbx', expiresAt: Date.now() + 60000 };
  const downloaded = fixture(remote, null, async () => new Response(file));
  assert.equal((await downloaded.get()).status, 200);
  assert.equal(downloaded.calls.filter(([call]) => call === 'write').length, 1, 'Successful downloads are saved locally');
  const unavailable = fixture(remote, null, async () => new Response('expired', { status: 403 }));
  assert.equal((await unavailable.get()).status, 502);
  assert.equal(unavailable.calls.some(([call]) => call === 'write'), false);
  const disconnected = fixture(remote, null, async () => { throw Error('network offline'); });
  assert.equal((await disconnected.get()).status, 502, 'Network errors must not become unhandled server errors');
  console.log('Motion route smoke passed: local files, expiry, missing assets and remote failures');
})().catch((error) => { console.error(error); process.exitCode = 1; });

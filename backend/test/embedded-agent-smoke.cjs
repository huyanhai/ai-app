const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { createServer } = require('node:http');
const { Server } = require('node:net');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const backendRoot = resolve(__dirname, '..');
const compiled = process.argv.includes('--compiled');
if (!compiled) {
  process.env.TS_NODE_PROJECT = resolve(backendRoot, 'tsconfig.json');
  require('ts-node/register/transpile-only');
  require('tsconfig-paths').register({
    baseUrl: backendRoot,
    paths: { '@/*': ['src/*'] },
  });
}
const modulesRoot = resolve(backendRoot, compiled ? 'dist' : 'src', 'modules/agent-platform');
const { AgentRuntimeService } = require(join(modulesRoot, 'agent-runtime.service'));
const { encodeAgentId } = require(join(modulesRoot, 'id-codec'));

const token = 'embedded-smoke-service-token-0123456789abcdef';
const idKey = 'embedded-smoke-id-key';
const dir = mkdtempSync(join(tmpdir(), 'embedded-agent-'));
process.env.AGENT_DB_PATH = join(dir, 'agent.sqlite');
process.env.AGENT_SERVICE_TOKEN = token;
process.env.AGENT_ID_KEY = idKey;
delete process.env.AGENT_BRIDGE_URL;
const seen = [];
const platformErrors = [];
const server = createServer(async (req, res) => {
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  try {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    seen.push({ path: req.url, body });
    assert.equal(req.headers['x-agent-service-token'], token);
    let data;
    const id = /^\/internal\/platform\/v1\/ids\/(\d+)$/.exec(req.url);
    if (id) {
      data = { encoded: encodeAgentId(id[1], idKey) };
    } else if (req.url === '/internal/platform/v1/agent/models') {
      data = [{ key: 'offline-model', name: 'Offline model', context_window: 8192 }];
    } else if (req.url === '/internal/platform/v1/canvases/check') {
      assert.equal(body.canvas_id, '7');
      data = null;
    } else if (req.url === '/internal/platform/v1/events') {
      data = null;
    } else {
      throw new Error(`Unexpected platform request: ${req.method} ${req.url}`);
    }
    reply(200, { code: 0, msg: 'success', data });
  } catch (error) {
    platformErrors.push(error);
    reply(500, { code: 10000, msg: error.message });
  }
});

async function main() {
  let runtime;
  const listen = Server.prototype.listen;
  const listeners = [];
  try {
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const bridgeUrl = `http://127.0.0.1:${server.address().port}/internal/platform/v1`;
    // The platform fixture is already listening; every later listener belongs to the runtime.
    Server.prototype.listen = function (...args) {
      listeners.push(args);
      return listen.apply(this, args);
    };
    runtime = new AgentRuntimeService();
    const unavailable = (error) => error.getStatus?.() === 503;
    assert.throws(() => runtime.inject({ url: '/health' }), unavailable);
    await runtime.start(bridgeUrl);
    await runtime.start(bridgeUrl);
    const headers = { 'x-agent-service-token': token, 'x-agent-user': '1' };
    const sessionsUrl = `/canvas/${encodeAgentId('7', idKey)}/agent/sessions`;
    const health = await runtime.inject({ url: '/health' });
    assert.deepEqual([health.statusCode, health.json()], [200, { ok: true }]);
    for (const auth of [
      undefined,
      { 'x-agent-service-token': token },
      { ...headers, 'x-agent-service-token': 'wrong-token' },
    ]) {
      const result = await runtime.inject({ url: '/agent/models', headers: auth });
      assert.equal(result.statusCode, 401);
    }
    const models = await runtime.inject({ url: '/agent/models', headers });
    assert.equal(models.statusCode, 200);
    assert.equal(models.json().data[0].key, 'offline-model');
    const created = await runtime.inject({
      method: 'POST',
      url: sessionsUrl,
      headers,
      payload: { title: 'Embedded persistence' },
    });
    assert.equal(created.statusCode, 200, created.body);
    assert.equal(created.json().code, 0);
    const sessionId = created.json().data.id;
    assert.match(sessionId, /^[a-f0-9]{32}$/);
    for (let attempt = 0; attempt < 100; attempt++) {
      if (seen.some((r) => r.path.endsWith('/ids/281474976710657123'))) break;
      await delay(10);
    }
    assert.ok(seen.some((r) => r.path.endsWith('/ids/281474976710657123')));
    await runtime.onModuleDestroy();
    await runtime.onModuleDestroy();
    assert.throws(() => runtime.inject({ url: '/health' }), unavailable);
    await assert.rejects(runtime.start(bridgeUrl), /closed/);
    runtime = new AgentRuntimeService();
    await runtime.start(bridgeUrl);
    const list = await runtime.inject({ url: sessionsUrl, headers });
    assert.equal(list.statusCode, 200, list.body);
    assert.deepEqual(
      list.json().data.map((session) => [session.id, session.title]),
      [[sessionId, 'Embedded persistence']],
    );
    const otherUser = await runtime.inject({
      url: sessionsUrl,
      headers: { ...headers, 'x-agent-user': '2' },
    });
    assert.deepEqual(otherUser.json().data, []);
    assert.deepEqual(platformErrors, []);
    assert.equal(listeners.length, 0, 'Embedded Agent must not listen on 8090 or any other port');
    console.log(
      `Embedded Agent smoke passed (${compiled ? 'compiled' : 'source'}): ESM dependency, health, auth, persistence, no listener`,
    );
  } finally {
    try {
      await runtime?.onModuleDestroy();
    } finally {
      Server.prototype.listen = listen;
      await new Promise((done) => server.close(done));
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

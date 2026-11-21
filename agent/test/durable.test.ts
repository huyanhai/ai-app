import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  configFromEnv,
  createDurableRuntime,
  startDurable,
  type DurableConfig,
} from "../src/durable.ts";
import { createIdCodec } from "../src/ids.ts";
import { fakeGo } from "./fake-go.ts";

const TOKEN = "s".repeat(40);
const ID_KEY = "test-id-key";
const base = {
  AGENT_SERVICE_TOKEN: TOKEN,
  AGENT_DB_PATH: "/tmp/x/agent.sqlite",
  AGENT_BRIDGE_URL: "http://backend:47001",
  AGENT_ID_KEY: ID_KEY,
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("配置：环境变量解析、默认值，不对的直接说清楚哪一项", () => {
  const c = configFromEnv(base);
  assert.deepEqual(
    [c.dbPath, c.bridgeUrl, c.idKey, c.workerId, c.resumeWindowMs, c.listen, c.serviceToken],
    [
      "/tmp/x/agent.sqlite",
      "http://backend:47001",
      ID_KEY,
      1,
      300_000,
      { host: "0.0.0.0", port: 8090 },
      TOKEN,
    ],
  );
  const full = configFromEnv({
    ...base,
    AGENT_WORKER_ID: "7",
    AGENT_RESUME_WINDOW_SECONDS: "60",
    AGENT_LISTEN: "127.0.0.1:9000",
    AGENT_BRIDGE_URL: "http://b:1/",
  });
  assert.deepEqual(
    [full.workerId, full.resumeWindowMs, full.listen, full.bridgeUrl],
    [7, 60_000, { host: "127.0.0.1", port: 9000 }, "http://b:1"],
    "桥地址去掉结尾的斜杠",
  );
  for (const [over, want] of [
    [{ AGENT_BRIDGE_URL: "" }, /AGENT_BRIDGE_URL/],
    [{ AGENT_BRIDGE_URL: "backend:47001" }, /AGENT_BRIDGE_URL.*http/],
    [{ AGENT_ID_KEY: "" }, /AGENT_ID_KEY.*APP_SERVER_ID_KEY/],
    [{ AGENT_WORKER_ID: "1024" }, /AGENT_WORKER_ID.*0.*1023/],
    [{ AGENT_WORKER_ID: "x" }, /AGENT_WORKER_ID/],
    [{ AGENT_RESUME_WINDOW_SECONDS: "-1" }, /AGENT_RESUME_WINDOW_SECONDS/],
    [{ AGENT_SERVICE_TOKEN: "short" }, /AGENT_SERVICE_TOKEN.*32/],
    [{ AGENT_LISTEN: "不是地址" }, /AGENT_LISTEN/],
  ] as const) {
    assert.throws(() => configFromEnv({ ...base, ...over }), want, JSON.stringify(over));
  }
});

async function withService(
  fn: (
    url: string,
    cfg: DurableConfig,
    go: Awaited<ReturnType<typeof fakeGo>>,
    dir: string,
  ) => Promise<void>,
) {
  const dir = mkdtempSync(join(tmpdir(), "durable-"));
  const go = await fakeGo({ turns: [] });
  const cfg = configFromEnv({
    ...base,
    AGENT_DB_PATH: join(dir, "data", "agent.sqlite"),
    AGENT_BRIDGE_URL: go.url,
    AGENT_LISTEN: "127.0.0.1:0",
  });
  try {
    await fn("", cfg, go, dir);
  } finally {
    await go.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("嵌入运行时：不监听端口，进程内请求保留鉴权，关闭后会话仍能恢复", () =>
  withService(async (_u, cfg) => {
    const { listen: _listen, ...runtimeCfg } = cfg;
    const codec = createIdCodec(ID_KEY);
    const sessionsUrl = `/canvas/${codec.encode(7n)}/agent/sessions`;
    const headers = { "x-agent-service-token": TOKEN, "x-agent-user": "1" };
    const runtime = await createDurableRuntime(runtimeCfg, () => {});
    let sessionId = "";
    try {
      assert.equal(runtime.app.server.listening, false);
      assert.equal(runtime.app.server.address(), null);
      const health = await runtime.app.inject({ url: "/health" });
      assert.deepEqual([health.statusCode, health.json()], [200, { ok: true }]);
      assert.equal((await runtime.app.inject({ url: "/agent/models" })).statusCode, 401);
      assert.equal(
        (
          await runtime.app.inject({
            url: "/agent/models",
            headers: { "x-agent-service-token": TOKEN },
          })
        ).statusCode,
        401,
        "服务令牌不能代替用户身份",
      );
      const models = await runtime.app.inject({ url: "/agent/models", headers });
      assert.equal(models.statusCode, 200);
      assert.equal(models.json().data[0].key, "claude");
      const created = await runtime.app.inject({
        method: "POST",
        url: sessionsUrl,
        headers,
        payload: { title: "嵌入持久化" },
      });
      assert.equal(created.json().code, 0);
      sessionId = created.json().data.id;
      assert.equal(runtime.app.server.listening, false);
    } finally {
      await runtime.close();
      await runtime.close();
    }
    const reopened = await createDurableRuntime(runtimeCfg, () => {});
    try {
      const list = await reopened.app.inject({ url: sessionsUrl, headers });
      assert.equal(list.statusCode, 200);
      assert.deepEqual(
        list.json().data.map((s: { id: string; title: string }) => [s.id, s.title]),
        [[sessionId, "嵌入持久化"]],
      );
    } finally {
      await reopened.close();
    }
  }));

test("嵌入运行时立即对账先完成后登记的生成任务，无需等两分钟", async () => {
  const dir = mkdtempSync(join(tmpdir(), "durable-watch-"));
  const taskId = "cmjob1234567890123456789012";
  let runtime: Awaited<ReturnType<typeof createDurableRuntime>> | undefined;
  let runId = "";
  const go = await fakeGo({
    turns: [
      { tools: [{ id: "c_generate", name: "generate_media", args: { items: [{ nodeId: "n1" }] } }] },
      { text: "生成已提交" },
    ],
    propose: {
      generate: {
        payload: { items: [{ node_id: "n1", label: "镜头" }], wait: true },
        quote_credits: 0, summary: "生成镜头", content: "等待批准",
      },
    },
    execute: async () => {
      assert.equal(await runtime!.engine.taskSettled(runId, taskId, "succeeded"), false,
        "生成先完成，此时等待批还未登记");
      return {
        status: "executed", result: { tasks: [{ node_id: "n1", task_id: taskId }] },
        outcome_text: "已提交",
      };
    },
    taskStates: (ids) => ids.map((id) => ({ task_id: id, status: "succeeded", kind: "image", outputs: [] })),
  });
  try {
    runtime = await createDurableRuntime({
      ...configFromEnv({ ...base, AGENT_DB_PATH: join(dir, "agent.sqlite"), AGENT_BRIDGE_URL: go.url }),
    }, () => {});
    const headers = { "x-agent-service-token": TOKEN, "x-agent-user": "1" };
    const codec = createIdCodec(ID_KEY);
    const created = await runtime.app.inject({
      method: "POST", url: `/canvas/${codec.encode(7n)}/agent/sessions`, headers,
      payload: { title: "极速生成", model_key: "claude" },
    });
    assert.equal(created.statusCode, 200, created.body);
    const sid = created.json().data.id;
    const started = await runtime.app.inject({
      method: "POST", url: `/agent/sessions/${sid}/runs`, headers,
      payload: { message: "生成镜头" },
    });
    assert.equal(started.statusCode, 202, started.body);
    runId = codec.decodeDecimal(started.json().data.id)!;
    await runtime.engine.idle();
    const events = await runtime.app.inject({ url: `/agent/sessions/${sid}/events?after=0`, headers });
    const approval = events.json().data.find((event: { type: string }) => event.type === "approval.created");
    assert.ok(approval);
    const decided = await runtime.app.inject({
      method: "POST", url: `/agent/approvals/${approval.data.id}/decision`, headers,
      payload: { decision: "approve" },
    });
    assert.equal(decided.statusCode, 200, decided.body);
    await runtime.engine.idle();
    const sessionId = codec.decodeDecimal(sid)!;
    const deadline = Date.now() + 5000;
    while ((await runtime.engine.watches("1", sessionId)).length > 0) {
      assert.ok(Date.now() < deadline, "等待批应立即对账并清除");
      await sleep(15);
    }
    assert.ok(go.seen.some((request) => request.path.endsWith("/tasks/status")));
    const settledEvents = await runtime.app.inject({ url: `/agent/sessions/${sid}/events?after=0`, headers });
    assert.ok(settledEvents.json().data.filter((event: { type: string }) => event.type === "run.status")
      .every((event: { run_id: string }) => event.run_id === started.json().data.id),
      "默认不额外开启审查运行，已有运行仍可接收结果");
  } finally {
    await runtime?.close();
    await go.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("启动：建数据目录和库、起 REST；/health 不要令牌；REST 要令牌和用户；数据重启后还在", () =>
  withService(async (_u, cfg, go) => {
    const codec = createIdCodec(ID_KEY);
    const a = await startDurable(cfg, () => {});
    let sessionId = "";
    try {
      const health = await fetch(`${a.url}/health`);
      assert.deepEqual([health.status, await health.json()], [200, { ok: true }]);
      assert.equal((await fetch(`${a.url}/agent/models`)).status, 401, "REST 要令牌");
      const h = {
        "x-agent-service-token": TOKEN,
        "x-agent-user": "1",
        "content-type": "application/json",
      };
      const models = (await (await fetch(`${a.url}/agent/models`, { headers: h })).json()) as any;
      assert.equal(models.data[0].key, "claude", "模型清单来自 Go");
      const created = (await (
        await fetch(`${a.url}/canvas/${codec.encode(7n)}/agent/sessions`, {
          method: "POST",
          headers: h,
          body: JSON.stringify({ title: "持久化" }),
        })
      ).json()) as any;
      assert.equal(created.code, 0);
      sessionId = created.data.id;
      assert.ok(go.paths().includes("POST /canvases/check"), "画布归属问了 Go");
    } finally {
      await a.close();
    }
    // 重启：同一个库，会话还在，雪花 id 还能继续分配
    const b = await startDurable(cfg, () => {});
    try {
      const h = { "x-agent-service-token": TOKEN, "x-agent-user": "1" };
      const list = (await (
        await fetch(`${b.url}/canvas/${codec.encode(7n)}/agent/sessions`, { headers: h })
      ).json()) as any;
      assert.deepEqual(
        list.data.map((s: { id: string; title: string }) => [s.id, s.title]),
        [[sessionId, "持久化"]],
      );
    } finally {
      await b.close();
    }
  }));

test("事件推送：运行产生的事件按序号成批推给 Go（带临时的文字增量），停机前推完", async () => {
  const dir = mkdtempSync(join(tmpdir(), "durable-"));
  const go = await fakeGo({
    turns: [{ text: "你好呀，这是一段需要流一会儿的回答", charDelayMs: 25 }],
  });
  const cfg = configFromEnv({
    ...base,
    AGENT_DB_PATH: join(dir, "agent.sqlite"),
    AGENT_BRIDGE_URL: go.url,
    AGENT_LISTEN: "127.0.0.1:0",
  });
  const codec = createIdCodec(ID_KEY);
  const svc = await startDurable(cfg, () => {});
  try {
    const h = {
      "x-agent-service-token": TOKEN,
      "x-agent-user": "1",
      "content-type": "application/json",
    };
    const created = (await (
      await fetch(`${svc.url}/canvas/${codec.encode(7n)}/agent/sessions`, {
        method: "POST",
        headers: h,
        body: "{}",
      })
    ).json()) as any;
    const run = await fetch(`${svc.url}/agent/sessions/${created.data.id}/runs`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ message: "打个招呼" }),
    });
    assert.equal(run.status, 202);
    const pushed = () =>
      go.seen
        .filter((s) => s.path === "/internal/platform/v1/events")
        .flatMap(
          (s) =>
            s.body.events as Array<{
              seq: number;
              type: string;
              user_id: string;
              canvas_id: string;
              run_id: string;
            }>,
        );
    const t0 = Date.now();
    while (
      !pushed().some((e) => e.type === "run.status" && (e as any).data?.status === "succeeded")
    ) {
      if (Date.now() - t0 > 5000)
        assert.fail("运行结束的事件没有推给 Go：" + JSON.stringify(pushed().map((e) => e.type)));
      await sleep(10);
    }
    const events = pushed();
    assert.ok(
      events.every((e) => e.user_id === "1" && e.canvas_id === "7"),
      "用户和画布 id 是十进制",
    );
    assert.ok(
      events.some((e) => e.seq === 0 && e.type === "message.delta"),
      "临时的文字增量也推",
    );
    const done = events.findIndex((e) => e.type === "message.done");
    assert.ok(
      done >= 0 && events.slice(done).every((e) => e.type !== "message.delta"),
      "增量不会排在 message.done 之后",
    );
    const persisted = events.filter((e) => e.seq > 0).map((e) => e.seq);
    assert.deepEqual(
      persisted,
      [...persisted].sort((a, b) => a - b),
      "落库的事件序号递增",
    );
    assert.deepEqual(persisted, [...new Set(persisted)], "没有重复");
  } finally {
    await svc.close();
    await go.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("停机：关闭后不再接受请求；关闭是幂等的", () =>
  withService(async (_u, cfg) => {
    const a = await startDurable(cfg, () => {});
    await a.close();
    await a.close();
    await assert.rejects(fetch(`${a.url}/health`));
  }));

test("ID 密钥自检：和 Go 一致 /health 是 200；不一致 /health 是 503 并说明；Go 改对之后恢复", async () => {
  const dir = mkdtempSync(join(tmpdir(), "durable-"));
  const go = await fakeGo({ turns: [], idKey: "another-go-key" }); // Go 用的密钥和 Agent 的（ID_KEY）不一样
  const cfg = configFromEnv({
    ...base,
    AGENT_DB_PATH: join(dir, "agent.sqlite"),
    AGENT_BRIDGE_URL: go.url,
    AGENT_LISTEN: "127.0.0.1:0",
  });
  const logs: string[] = [];
  const svc = await startDurable(cfg, (m) => logs.push(m), { idCheckIntervalMs: 5 });
  try {
    for (let i = 0; i < 300 && !logs.some((l) => /ID 编码密钥和 Go 不一致/.test(l)); i++)
      await sleep(10);
    const res = await fetch(`${svc.url}/health`);
    assert.equal(res.status, 503);
    assert.match(((await res.json()) as { error: string }).error, /AGENT_ID_KEY/);
    assert.ok(logs.some((l) => /APP_SERVER_ID_KEY/.test(l)));
  } finally {
    await svc.close();
    await go.close();
  }
  const ok = await fakeGo({ turns: [] }); // 默认密钥和 Agent 的一致
  const svc2 = await startDurable(
    configFromEnv({
      ...base,
      AGENT_DB_PATH: join(dir, "agent.sqlite"),
      AGENT_BRIDGE_URL: ok.url,
      AGENT_LISTEN: "127.0.0.1:0",
    }),
    () => {},
    { idCheckIntervalMs: 5 },
  );
  try {
    await sleep(100);
    assert.deepEqual([(await fetch(`${svc2.url}/health`)).status], [200]);
    assert.ok(
      ok.paths().some((p) => p.startsWith("GET /ids/")),
      "启动后核对过",
    );
  } finally {
    await svc2.close();
    await ok.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

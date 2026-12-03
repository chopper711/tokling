// 中转和小助手那一侧（helper/src/relay.ts）连起来测：请求、请求体、事件流、断开、密钥、路径限制
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RelayAgent, relayAllowed } from "../../helper/src/relay";
import { allowedPath, serve } from "../src/relay";

const ID = "testhost_0123456789abcdef";
const SECRET = "s".repeat(40);
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function startRelay() {
  const dir = mkdtempSync(join(tmpdir(), "relay-test-"));
  const { relay, server } = serve({ port: 0, storePath: join(dir, "hosts.json"), log: () => {} });
  cleanups.push(() => {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  });
  return { relay, base: `http://127.0.0.1:${server.port}`, dir };
}

async function startAgent(base: string, handle: (req: Request) => Promise<Response>, secret = SECRET) {
  const agent = new RelayAgent({ url: base, id: ID, secret, handle, log: () => {} });
  cleanups.push(() => agent.stop());
  agent.start();
  for (let i = 0; i < 100 && agent.state !== "online"; i++) await Bun.sleep(20);
  return agent;
}

test("没有电脑连着时回 503", async () => {
  const { base } = startRelay();
  const r = await fetch(`${base}/h/${ID}/v1/snapshot`);
  expect(r.status).toBe(503);
  expect((await r.json()).code).toBe("relayOffline");
});

test("GET 原样转过去：路径、查询串、头", async () => {
  const { base } = startRelay();
  let seen: Request | null = null;
  await startAgent(base, async (req) => {
    seen = req;
    return Response.json({ ok: 1 }, { headers: { "x-secret": "no" } });
  });
  const r = await fetch(`${base}/h/${ID}/v1/status?refresh=1`, { headers: { authorization: "Bearer tok", cookie: "c=1", "x-tp-env": "env" } });
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: 1 });
  expect(r.headers.get("x-secret")).toBeNull(); // 回复头只带白名单里的
  const u = new URL(seen!.url);
  expect(u.pathname).toBe("/v1/status");
  expect(u.search).toBe("?refresh=1");
  expect(u.host).toBe("relay.invalid");
  expect(seen!.headers.get("authorization")).toBe("Bearer tok");
  expect(seen!.headers.get("x-tp-env")).toBe("env");
  expect(seen!.headers.get("cookie")).toBeNull();
});

test("POST 的请求体和状态码", async () => {
  const { base } = startRelay();
  await startAgent(base, async (req) => Response.json({ got: await req.json(), m: req.method }, { status: 201 }));
  const r = await fetch(`${base}/h/${ID}/v1/control/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: "中文" }) });
  expect(r.status).toBe(201);
  expect(await r.json()).toEqual({ got: { a: "中文" }, m: "POST" });
});

test("事件流一段一段推，手机断开后电脑那边的请求被取消", async () => {
  const { base } = startRelay();
  let aborted = false;
  await startAgent(base, async (req) => {
    req.signal.addEventListener("abort", () => (aborted = true));
    let n = 0;
    let timer: ReturnType<typeof setInterval>;
    const stream = new ReadableStream({
      start(ctrl) {
        timer = setInterval(() => {
          try {
            ctrl.enqueue(new TextEncoder().encode(`data: ${n++}\n\n`));
          } catch {
            clearInterval(timer);
          }
        }, 20);
      },
      cancel() {
        clearInterval(timer);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  });
  const ac = new AbortController();
  const r = await fetch(`${base}/h/${ID}/v1/events?since=0`, { signal: ac.signal });
  expect(r.headers.get("content-type")).toBe("text/event-stream");
  const reader = r.body!.getReader();
  let text = "";
  while (!text.includes("data: 2")) text += new TextDecoder().decode((await reader.read()).value);
  expect(text.startsWith("data: 0\n\n")).toBe(true);
  ac.abort();
  for (let i = 0; i < 50 && !aborted; i++) await Bun.sleep(20);
  expect(aborted).toBe(true);
});

test("配对接口、非 /v1 路径过不去", async () => {
  const { base } = startRelay();
  let hits = 0;
  await startAgent(base, async () => {
    hits++;
    return Response.json({});
  });
  for (const p of ["/v1/pair", "/v1/pair/request", "/local/control/enable", "/ui", "/v1/../local/x"]) {
    const r = await fetch(`${base}/h/${ID}${p}`, { method: "POST" });
    expect(r.status).toBe(404);
  }
  expect(hits).toBe(0);
  expect(allowedPath("/v1/snapshot")).toBe(true);
  expect(relayAllowed("/v1/pair/request/abc")).toBe(false);
  expect(relayAllowed("/local/hook/permission")).toBe(false);
});

test("编号被认领后，换一把密钥连不上", async () => {
  const { base } = startRelay();
  const a = await startAgent(base, async () => Response.json({ who: "a" }));
  a.stop();
  const b = new RelayAgent({ url: base, id: ID, secret: "x".repeat(40), handle: async () => Response.json({ who: "b" }), log: () => {} });
  cleanups.push(() => b.stop());
  b.start();
  await Bun.sleep(300);
  expect(b.state).not.toBe("online");
  const r = await fetch(`${base}/h/${ID}/v1/snapshot`);
  expect(r.status).toBe(503);
});

test("电脑处理时抛错回 502；电脑断线时挂着的请求回 503", async () => {
  const { base } = startRelay();
  const agent = await startAgent(base, async (req) => {
    if (new URL(req.url).pathname === "/v1/boom") throw new Error("boom");
    await Bun.sleep(5000);
    return Response.json({});
  });
  expect((await fetch(`${base}/h/${ID}/v1/boom`)).status).toBe(502);
  const p = fetch(`${base}/h/${ID}/v1/slow`);
  await Bun.sleep(100);
  agent.stop();
  expect((await p).status).toBe(503);
});

test("电脑发心跳，中转回 pong；空闲时不会被当成断线", async () => {
  const { base } = startRelay();
  const ws = new WebSocket(`${base.replace("http", "ws")}/agent?id=${ID}`, { headers: { authorization: `Bearer ${SECRET}` } } as any);
  const got: string[] = [];
  ws.onmessage = (e) => got.push(JSON.parse(String(e.data)).t);
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ t: "ping" }));
  for (let i = 0; i < 50 && !got.includes("pong"); i++) await Bun.sleep(10);
  expect(got).toContain("hello");
  expect(got).toContain("pong");
  ws.close();
});

// 小助手经中转对外：子进程里起真实的小助手（打开“在外网也能连”），测试进程里起中转（relay/src/relay.ts），
// 从中转那头发请求，确认：普通接口和遥控接口照常用、配对和本机专用的接口进不来、关掉开关后就断开
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../../relay/src/relay";
import { localOnly } from "../src/panel";
import { RELAY_IP } from "../src/relay";

const TOKEN = "test-token-0123456789abcdef";
const RELAY_ID = "relayid_0123456789abcdef";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const savedProxy = { NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy };

let root = "";
let base = ""; // 小助手本机地址
let relayBase = ""; // 中转地址
let via = ""; // 经中转访问这台电脑的前缀
let stopAll: () => Promise<void> = async () => {};

beforeAll(async () => {
  process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1";
  root = mkdtempSync(join(tmpdir(), "tp-relay-"));
  const { server: relaySrv } = serve({ port: 0, storePath: join(root, "relay", "hosts.json"), log: () => {} });
  relayBase = `http://127.0.0.1:${relaySrv.port}`;
  via = `${relayBase}/h/${RELAY_ID}`;

  const home = join(root, "tokenpet");
  const user = join(root, "user");
  for (const d of [home, user, join(root, "claude")]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(home, "config.json"),
    JSON.stringify({
      hostId: "h-relay",
      hostName: "中转电脑",
      devices: [{ id: "dev1", token: TOKEN, name: "测试手机", pairedAt: new Date().toISOString() }],
      relay: { enabled: true, id: RELAY_ID, secret: "r".repeat(43), url: relayBase },
    }),
  );
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const port = s.port!;
  s.stop(true);
  base = `http://127.0.0.1:${port}`;
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "control-server.ts")], {
    cwd: join(import.meta.dir, ".."),
    env: {
      ...process.env,
      TOKENPET_HOME: home,
      TOKENPET_PORT: String(port),
      CLAUDE_CONFIG_DIR: join(root, "claude"),
      HOME: user,
      CODEX_HOME: join(user, ".codex"),
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      http_proxy: "http://127.0.0.1:9",
      https_proxy: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      TOKENPET_FAKE_AGENTS: "1",
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  stopAll = async () => {
    child.kill("SIGTERM");
    await Promise.race([child.exited, sleep(3000)]);
    child.kill("SIGKILL");
    relaySrv.stop(true);
    rmSync(root, { recursive: true, force: true });
  };
  // 等小助手连上中转
  const until = Date.now() + 15_000;
  for (;;) {
    const r = await fetch(`${via}/v1/hello`).catch(() => null);
    if (r?.status === 200) break;
    if (Date.now() > until) throw new Error("小助手没连上中转");
    await sleep(100);
  }
}, 20_000);

afterAll(async () => {
  await stopAll();
  for (const [k, v] of Object.entries(savedProxy)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const auth = { authorization: `Bearer ${TOKEN}` };

test("经中转：hello 带 relay 能力，带令牌能取会话，没令牌是 401", async () => {
  const hello = await (await fetch(`${via}/v1/hello`)).json();
  expect(hello.caps).toContain("relay");
  expect(hello.id).toBe("h-relay");
  expect((await fetch(`${via}/v1/sessions`, { headers: auth })).status).toBe(200);
  expect((await fetch(`${via}/v1/sessions`)).status).toBe(401);
  const ctl = await fetch(`${via}/v1/control`, { headers: auth });
  expect(ctl.status).toBe(200);
  expect(ctl.headers.get("date")).toBeTruthy(); // 手机靠 Date 头校时间
});

test("手机在局域网里能读到中转地址", async () => {
  const r = await (await fetch(`${base}/v1/relay`, { headers: auth })).json();
  expect(r).toEqual({ enabled: true, url: relayBase, id: RELAY_ID });
});

test("配对接口不经中转", async () => {
  for (const p of ["/v1/pair", "/v1/pair/request"]) {
    const r = await fetch(`${via}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(404);
  }
});

test("经中转进来的请求被当成外部来源：本机专用接口一律 403", () => {
  const req = new Request("http://relay.invalid/local/control/enable", { method: "POST" });
  expect(localOnly(req, RELAY_IP, 47615)?.status).toBe(403);
});

test("事件流能经中转一直连着", async () => {
  const ac = new AbortController();
  const r = await fetch(`${via}/v1/events?since=0`, { headers: auth, signal: ac.signal });
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toContain("text/event-stream");
  const reader = r.body!.getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  expect(first).toContain("retry:");
  ac.abort();
});

test("面板上关掉后中转就连不到这台电脑；再打开又能连上", async () => {
  const off = await fetch(`${base}/local/relay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: false }) });
  expect((await off.json()).relay.enabled).toBe(false);
  await sleep(200);
  expect((await fetch(`${via}/v1/hello`)).status).toBe(503);
  expect(await (await fetch(`${base}/v1/relay`, { headers: auth })).json()).toEqual({ enabled: false });
  await fetch(`${base}/local/relay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: true }) });
  const until = Date.now() + 5000;
  let status = 0;
  while (Date.now() < until && status !== 200) {
    status = (await fetch(`${via}/v1/hello`)).status;
    if (status !== 200) await sleep(100);
  }
  expect(status).toBe(200);
});

// 配对和 hello 的回包带上平台：子进程里起一个真实小助手（临时目录、临时端口，配对确认框换成自动“允许”）
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { platformTag } from "../src/hostinfo";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const p = s.port!;
  s.stop(true);
  return p;
}

let root = "";
let base = "";
let child: ReturnType<typeof Bun.spawn> | null = null;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "tp-pair-"));
  const home = join(root, "tokenpet");
  const user = join(root, "user");
  for (const d of [home, join(root, "claude"), user]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ hostId: "h1", hostName: "测试电脑", devices: [] }));
  const port = freePort();
  base = `http://127.0.0.1:${port}`;
  const env: Record<string, string | undefined> = {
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
  };
  delete env.TOKENPET_UPDATE_URL;
  child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "control-server.ts")], { cwd: join(import.meta.dir, ".."), env, stdout: "ignore", stderr: "ignore" });
  const until = Date.now() + 15_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/v1/hello`)).ok) break;
    } catch {}
    if (Date.now() > until) throw new Error("小助手没起来");
    await sleep(50);
  }
});

afterAll(async () => {
  child?.kill("SIGTERM");
  const done = await Promise.race([child?.exited.then(() => true), sleep(3000).then(() => false)]);
  if (!done) child?.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
});

test("hello 带平台", async () => {
  const j = (await (await fetch(`${base}/v1/hello`)).json()) as any;
  expect(j.platform).toBe(platformTag());
  expect(["mac", "win", "other"]).toContain(j.platform);
});

test("发起配对和查结果的回包都带平台", async () => {
  const r = await fetch(`${base}/v1/pair/request`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceName: "测试手机" }) });
  const j = (await r.json()) as any;
  expect(r.status).toBe(200);
  expect(j.platform).toBe(platformTag());
  let res: any = null;
  for (let i = 0; i < 40; i++) {
    res = await (await fetch(`${base}/v1/pair/request/${j.id}`)).json();
    if (res.status !== "pending") break;
    expect(res.platform).toBe(platformTag());
    await sleep(25);
  }
  expect(res.status).toBe("allow");
  expect(res.platform).toBe(platformTag());
  expect(typeof res.token).toBe("string");
});

test("配对码过期时告诉用户去面板里重新拿，不让敲命令", async () => {
  const r = await fetch(`${base}/v1/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "000000" }) });
  const j = (await r.json()) as any;
  expect(r.status).toBe(410);
  expect(j.error).toContain("用配对码连接");
  expect(j.error).not.toContain("tokenpet pair");
});

// 钩子子命令：问本机小助手，把回复翻译成 Claude Code 要的标准输出。任何失败都只能是空串
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookStdout } from "../src/control/hook";
import { bypassProxyForLoopback, runPermissionHook } from "../src/control/hookcli";

const INPUT = JSON.stringify({
  session_id: "s1",
  cwd: "/tmp/proj",
  hook_event_name: "PermissionRequest",
  tool_name: "Bash",
  tool_input: { command: "ls" },
});
const ALLOW = hookStdout({ decision: "allow" });

type Fake = { port: number; hits: string[]; stop: () => void };
const fakes: Fake[] = [];

/** 假的小助手：每次请求都用 reply 回，收到的请求体记在 hits 里 */
function fake(reply: () => Response | Promise<Response>): Fake {
  const hits: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (req.method !== "POST" || url.pathname !== "/local/hook/permission") return new Response("not found", { status: 404 });
      hits.push(await req.text());
      return reply();
    },
  });
  const f = { port: server.port!, hits, stop: () => server.stop(true) };
  fakes.push(f);
  return f;
}

/** 一个刚关掉、没人听的端口 */
function deadPort(): number {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const p = s.port!;
  s.stop(true);
  return p;
}

const json = (x: unknown) => Response.json(x);

// 开着 HTTP_PROXY 时连本机也会走代理，没人听的端口要等代理回 502 才失败，测试会慢好几秒
process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1";

afterEach(() => {
  while (fakes.length) fakes.pop()!.stop();
});

describe("runPermissionHook", () => {
  test("小助手回 allow → 输出是同意那串 JSON，请求体是标准输入原文", async () => {
    const f = fake(() => json({ decision: "allow" }));
    expect(await runPermissionHook(INPUT, { port: f.port, env: {} })).toBe(ALLOW);
    expect(f.hits).toEqual([INPUT]);
  });

  test("回 deny → 输出带 message", async () => {
    const f = fake(() => json({ decision: "deny", message: "手机上拒绝了" }));
    const out = await runPermissionHook(INPUT, { port: f.port, env: {} });
    expect(out).toBe(hookStdout({ decision: "deny", message: "手机上拒绝了" }));
    expect(JSON.parse(out).hookSpecificOutput.decision).toEqual({ behavior: "deny", message: "手机上拒绝了" });
  });

  test("回 none → 空串", async () => {
    const f = fake(() => json({ decision: "none" }));
    expect(await runPermissionHook(INPUT, { port: f.port, env: {} })).toBe("");
  });

  test("端口上没人听 → 空串，不抛", async () => {
    expect(await runPermissionHook(INPUT, { port: deadPort(), env: {} })).toBe("");
  });

  test("小助手回 500 → 空串（哪怕正文是 allow）", async () => {
    const f = fake(() => Response.json({ decision: "allow" }, { status: 500 }));
    expect(await runPermissionHook(INPUT, { port: f.port, env: {} })).toBe("");
  });

  test("回一段不是 JSON 的东西 → 空串", async () => {
    const f = fake(() => new Response("allow"));
    expect(await runPermissionHook(INPUT, { port: f.port, env: {} })).toBe("");
  });

  test("回不认识的结构 → 空串", async () => {
    for (const body of [{ decision: "yes" }, { decision: "deny" }, { decision: "deny", message: 1 }, ["allow"], null, "allow"]) {
      const f = fake(() => json(body));
      expect(await runPermissionHook(INPUT, { port: f.port, env: {} })).toBe("");
    }
  });

  test("小助手 2 秒不回，timeoutMs=100 → 空串", async () => {
    const f = fake(() => new Promise((r) => setTimeout(() => r(json({ decision: "allow" })), 2000)));
    const t0 = Date.now();
    expect(await runPermissionHook(INPUT, { port: f.port, env: {}, timeoutMs: 100 })).toBe("");
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  test("假小助手回 302 → 不跟着跳，输出空串", async () => {
    let followed = 0;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/local/hook/permission") return new Response(null, { status: 302, headers: { location: "/elsewhere" } });
        followed++;
        return json({ decision: "allow" });
      },
    });
    fakes.push({ port: server.port!, hits: [], stop: () => server.stop(true) });
    expect(await runPermissionHook(INPUT, { port: server.port!, env: {} })).toBe("");
    expect(followed).toBe(0);
  });

  test("TOKENPET_MANAGED=1 → 空串，假小助手一个请求都没收到", async () => {
    const f = fake(() => json({ decision: "allow" }));
    expect(await runPermissionHook(INPUT, { port: f.port, env: { TOKENPET_MANAGED: "1" } })).toBe("");
    expect(f.hits).toEqual([]);
  });
});

describe("bypassProxyForLoopback", () => {
  const parts = (s: string | undefined) => (s ?? "").split(",").filter(Boolean);

  test("NO_PROXY 是空串、no_proxy 有值 → 两个变量都同时有 a.com 和 127.0.0.1", () => {
    const env: Record<string, string | undefined> = { NO_PROXY: "", no_proxy: "a.com" };
    bypassProxyForLoopback(env);
    for (const k of ["NO_PROXY", "no_proxy"]) {
      expect(parts(env[k])).toContain("a.com");
      expect(parts(env[k])).toContain("127.0.0.1");
    }
  });

  test("两个都有值 → 合并去重", () => {
    const env: Record<string, string | undefined> = { NO_PROXY: "a.com, b.com", no_proxy: "b.com,c.com" };
    bypassProxyForLoopback(env);
    expect(parts(env.NO_PROXY)).toEqual(["a.com", "b.com", "c.com", "127.0.0.1"]);
    expect(env.no_proxy).toBe(env.NO_PROXY);
  });

  test("都没有 → 只有 127.0.0.1；已经有 127.0.0.1 不重复", () => {
    const env: Record<string, string | undefined> = {};
    bypassProxyForLoopback(env);
    expect(env.NO_PROXY).toBe("127.0.0.1");
    expect(env.no_proxy).toBe("127.0.0.1");
    const env2: Record<string, string | undefined> = { no_proxy: "127.0.0.1,x.com" };
    bypassProxyForLoopback(env2);
    expect(parts(env2.NO_PROXY)).toEqual(["127.0.0.1", "x.com"]);
  });
});

describe("tokenpet hook permission（端到端）", () => {
  let home = "";
  afterEach(() => {
    if (home) rmSync(home, { recursive: true, force: true });
    home = "";
  });

  async function run(port: number, extra: string[] = []) {
    home = mkdtempSync(join(tmpdir(), "tokenpet-hookcli-"));
    const p = Bun.spawn(["bun", "run", join(import.meta.dir, "..", "src", "cli.ts"), "hook", "permission", ...extra], {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, TOKENPET_HOME: home, TOKENPET_PORT: String(port), TOKENPET_MANAGED: "", NO_PROXY: "", no_proxy: "" },
      stdin: new Blob([INPUT]),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { stdout, code };
  }

  test("小助手回 allow → 退出码 0，标准输出正好是同意那串", async () => {
    const f = fake(() => json({ decision: "allow" }));
    const r = await run(f.port);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(ALLOW);
    expect(f.hits).toEqual([INPUT]);
  });

  test("端口没人听 → 退出码仍是 0，标准输出为空", async () => {
    const r = await run(deadPort());
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
  });

  test("hook permission codex → 请求带 ?tool=codex，回复格式和 Claude 的一样", async () => {
    const queries: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        queries.push(new URL(req.url).search);
        await req.text();
        return json({ decision: "deny", message: "手机上拒绝了" });
      },
    });
    fakes.push({ port: server.port!, hits: [], stop: () => server.stop(true) });
    const r = await run(server.port!, ["codex"]);
    expect(r.code).toBe(0);
    expect(queries).toEqual(["?tool=codex"]);
    expect(r.stdout).toBe(hookStdout({ decision: "deny", message: "手机上拒绝了" }));
  });
});

describe("runPermissionHook 的 tool 参数", () => {
  test("tool 是 codex → 地址带 ?tool=codex；不传 → 不带（老钩子）", async () => {
    const queries: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        queries.push(new URL(req.url).search);
        return json({ decision: "allow" });
      },
    });
    fakes.push({ port: server.port!, hits: [], stop: () => server.stop(true) });
    expect(await runPermissionHook(INPUT, { port: server.port!, env: {}, tool: "codex" })).toBe(ALLOW);
    expect(await runPermissionHook(INPUT, { port: server.port!, env: {} })).toBe(ALLOW);
    expect(queries).toEqual(["?tool=codex", ""]);
  });

  test("Codex 的托管会话（TOKENPET_MANAGED=1）→ 空串，不发请求", async () => {
    const f = fake(() => json({ decision: "allow" }));
    expect(await runPermissionHook(INPUT, { port: f.port, env: { TOKENPET_MANAGED: "1" }, tool: "codex" })).toBe("");
    expect(f.hits).toEqual([]);
  });
});

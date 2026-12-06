// 遥控接进真实小助手：子进程里起 Helper（临时的 TOKENPET_HOME、端口、CLAUDE_CONFIG_DIR、HOME），从外面打 HTTP。
// 放子进程是因为 config.ts 在加载时就定下了数据目录，同一个测试进程里别的文件早已加载过它
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { derive, newKeyPair, open, seal, type Envelope } from "../src/control/secure";
import { localOnly } from "../src/panel";

const TOKEN = "test-token-0123456789abcdef";
const BASH = { session_id: "s1", cwd: "/Users/x/proj", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "ls -la" } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const savedProxy = { NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy };

/** 一个刚关掉、没人用的端口 */
function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const p = s.port!;
  s.stop(true);
  return p;
}

type Running = {
  root: string;
  home: string;
  claudeDir: string;
  port: number;
  base: string;
  err: () => string;
  stop: () => Promise<void>;
  /** 直接杀掉子进程（SIGKILL，不走正常退出），临时目录留着，好用 reuseRoot 重启 */
  kill: () => Promise<void>;
};

/**
 * 在子进程里起一个小助手，目录全在临时目录。beforeStart 可以在启动前往临时目录里放文件。
 * reuseRoot 给了就沿用那个临时目录（配置、会话表、聊天记录都在），不重新写配置
 */
async function startHelper(
  config: Record<string, unknown>,
  beforeStart?: (dirs: { home: string; claudeDir: string }) => void,
  reuseRoot?: string,
): Promise<Running> {
  const root = reuseRoot ?? mkdtempSync(join(tmpdir(), "tp-ctl-server-"));
  const home = join(root, "tokenpet");
  const claudeDir = join(root, "claude");
  const user = join(root, "user");
  for (const d of [home, claudeDir, user]) mkdirSync(d, { recursive: true });
  if (!reuseRoot) writeFileSync(join(home, "config.json"), JSON.stringify(config));
  beforeStart?.({ home, claudeDir });
  const port = freePort();
  const base = `http://127.0.0.1:${port}`;
  const env: Record<string, string | undefined> = {
    ...process.env,
    TOKENPET_HOME: home,
    TOKENPET_PORT: String(port),
    CLAUDE_CONFIG_DIR: claudeDir,
    HOME: user,
    CODEX_HOME: join(user, ".codex"),
    // 子进程不往外连：外网请求都指向一个没人听的代理，本机不走代理
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    http_proxy: "http://127.0.0.1:9",
    https_proxy: "http://127.0.0.1:9",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    // 用假驱动，不起真的 claude / codex
    TOKENPET_FAKE_AGENTS: "1",
  };
  delete env.TOKENPET_UPDATE_URL;
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "control-server.ts")], {
    cwd: join(import.meta.dir, ".."),
    env,
    stdout: "ignore",
    stderr: "pipe",
  });
  let childErr = "";
  void (async () => {
    const dec = new TextDecoder();
    for await (const chunk of child.stderr as ReadableStream<Uint8Array>) childErr += dec.decode(chunk);
  })().catch(() => {});
  const stop = async () => {
    child.kill("SIGTERM");
    const exited = await Promise.race([child.exited.then(() => true), sleep(3000).then(() => false)]);
    if (!exited) child.kill("SIGKILL");
    await child.exited;
    rmSync(root, { recursive: true, force: true });
  };
  const kill = async () => {
    child.kill("SIGKILL");
    await child.exited;
  };
  const until = Date.now() + 15_000;
  for (;;) {
    try {
      const r = await fetch(`${base}/v1/hello`);
      if (r.ok) break;
    } catch {}
    if (Date.now() > until) {
      await stop();
      throw new Error(`小助手没起来：${childErr}`);
    }
    await sleep(50);
  }
  return { root, home, claudeDir, port, base, err: () => childErr, stop, kill };
}

let main: Running | null = null;
let root = "";
let claudeDir = "";
let base = "";

beforeAll(async () => {
  // 本机开着 HTTP_PROXY 时 Bun 的 fetch 连 127.0.0.1 也走代理，测试进程这边要绕开
  process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1";
  main = await startHelper({ hostId: "h-test", hostName: "测试电脑", devices: [{ id: "dev1", token: TOKEN, name: "测试手机", pairedAt: new Date().toISOString() }] });
  ({ root, claudeDir, base } = main);
}, 20_000);

afterAll(async () => {
  if (main) await main.stop();
  for (const [k, v] of Object.entries(savedProxy)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const auth = { authorization: `Bearer ${TOKEN}` };

function local(path: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) {
  return fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal });
}

async function localJson(path: string, body: unknown) {
  const r = await local(path, body);
  expect(r.status).toBe(200);
  return (await r.json()) as any;
}

/** 一台手机：申请遥控，拿到密钥后带信封调接口、读事件流 */
async function enroll(scope: "approve" | "full" = "approve") {
  const kp = newKeyPair();
  const r = await fetch(`${base}/v1/control/enroll`, { method: "POST", headers: auth, body: JSON.stringify({ pub: kp.pub, scope }) });
  expect(r.status).toBe(200);
  const { id, pub } = (await r.json()) as { id: string; pub: string };
  const key = derive(kp.priv, pub, kp.pub, pub).key;
  let status = "pending";
  for (let i = 0; i < 100 && status === "pending"; i++) {
    status = ((await (await fetch(`${base}/v1/control/enroll/${id}`, { headers: auth })).json()) as any).status;
    if (status === "pending") await sleep(20);
  }
  expect(status).toBe("allow");
  const envHeader = (path: string) => Buffer.from(JSON.stringify(seal(key, "req", "GET", path, {}))).toString("base64url");
  return {
    /** 带信封调接口，解开回复；path 里的会话 key 要先百分号编码 */
    async req(method: string, path: string, body: unknown = {}): Promise<{ status: number; body: any }> {
      const p = path.split("?")[0]!;
      const init: RequestInit =
        method === "GET"
          ? { headers: { ...auth, "x-tp-env": envHeader(p) } }
          : { method, headers: auth, body: JSON.stringify(seal(key, "req", method, p, body)) };
      const r = await fetch(base + path, init);
      const j = (await r.json()) as any;
      return { status: r.status, body: j && typeof j === "object" && "c" in j ? open(key, "res", method, p, j as Envelope) : j };
    },
    async stream() {
      const ac = new AbortController();
      const path = "/v1/control/events";
      const r = await fetch(base + path, { headers: { ...auth, "x-tp-env": envHeader(path) }, signal: ac.signal });
      expect(r.status).toBe(200);
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let ended = false;
      const queue: any[] = [];
      const pump = (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i: number;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const block = buf.slice(0, i);
              buf = buf.slice(i + 2);
              for (const line of block.split("\n")) {
                if (line.startsWith("data: ")) queue.push(open(key, "evt", "GET", path, JSON.parse(line.slice(6)) as Envelope));
              }
            }
          }
        } catch {}
        ended = true;
      })();
      return {
        /** 下一条符合条件的事件，没有返回 null */
        async next(pred: (e: any) => boolean = () => true, ms = 2000): Promise<any> {
          const until = Date.now() + ms;
          for (;;) {
            const i = queue.findIndex(pred);
            if (i >= 0) return queue.splice(i, 1)[0];
            if (ended || Date.now() > until) return null;
            await sleep(10);
          }
        },
        get ended() {
          return ended;
        },
        async close() {
          ac.abort();
          await pump;
        },
      };
    },
    async decide(id: string, decision: string) {
      const path = `/v1/control/approvals/${id}`;
      const r = await fetch(base + path, { method: "POST", headers: auth, body: JSON.stringify(seal(key, "req", "POST", path, { decision })) });
      expect(r.status).toBe(200);
      return open<{ ok: boolean }>(key, "res", "POST", path, (await r.json()) as Envelope);
    },
  };
}

describe("本机接口的门 localOnly", () => {
  const P = 47615;
  const req = (method: string, origin?: string, host?: string) =>
    new Request(`http://127.0.0.1:${P}/local/control/enable`, { method, headers: { ...(origin ? { origin } : {}), ...(host ? { host } : {}) } });

  test("不是回环地址 → 403", () => {
    expect(localOnly(req("POST"), "192.168.1.5", P)?.status).toBe(403);
    expect(localOnly(req("GET"), "10.0.0.2", P)?.status).toBe(403);
  });
  test("回环地址、没带 Origin 或带本机 Origin → 放行", () => {
    for (const ip of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(localOnly(req("POST"), ip, P)).toBeNull();
    expect(localOnly(req("POST", "http://127.0.0.1:47615"), "127.0.0.1", P)).toBeNull();
    expect(localOnly(req("POST", "http://localhost:47615"), "127.0.0.1", P)).toBeNull();
  });
  test("回环地址但写操作带外站 Origin（包括 null）→ 403", () => {
    expect(localOnly(req("POST", "https://evil.example"), "127.0.0.1", P)?.status).toBe(403);
    expect(localOnly(req("POST", "null"), "127.0.0.1", P)?.status).toBe(403);
  });
  test("Host 头必须是本机名加小助手的端口，GET 也查（防 DNS 重绑定）", () => {
    for (const host of [`127.0.0.1:${P}`, `localhost:${P}`, `[::1]:${P}`, `LOCALHOST:${P}`]) {
      expect(localOnly(req("GET", undefined, host), "127.0.0.1", P)).toBeNull();
    }
    for (const host of [`evil.example:${P}`, "127.0.0.1", `127.0.0.1:${P + 1}`, `127.0.0.1.evil.example:${P}`, `localhost:${P}.evil`]) {
      expect(localOnly(req("GET", undefined, host), "127.0.0.1", P)?.status).toBe(403);
      expect(localOnly(req("POST", undefined, host), "127.0.0.1", P)?.status).toBe(403);
    }
  });
  test("新加的 /local/live 同样过 localOnly 这道门", () => {
    const liveReq = (host?: string) => new Request(`http://127.0.0.1:${P}/local/live`, { method: "GET", headers: host ? { host } : {} });
    expect(localOnly(liveReq(), "192.168.1.5", P)?.status).toBe(403);
    expect(localOnly(liveReq(`evil.example:${P}`), "127.0.0.1", P)?.status).toBe(403);
    expect(localOnly(liveReq(`127.0.0.1:${P}`), "127.0.0.1", P)).toBeNull();
  });
});

describe("电脑端语言", () => {
  test("面板设置里选语言：写进配置，页面按选的语言出；选回跟随系统就删掉", async () => {
    const cfgFile = join(root, "tokenpet", "config.json");
    expect(((await (await fetch(base + "/local/state")).json()) as any).lang).toBe("auto");
    expect((await localJson("/local/settings", { lang: "en" })).lang).toBe("en");
    expect(JSON.parse(readFileSync(cfgFile, "utf8")).lang).toBe("en");
    expect(await (await fetch(base + "/ui")).text()).toContain('const CHOSEN = "en"');
    // 乱填的值不认
    expect((await localJson("/local/settings", { lang: "fr" })).lang).toBe("en");
    expect((await localJson("/local/settings", { lang: "auto" })).lang).toBe("auto");
    expect(JSON.parse(readFileSync(cfgFile, "utf8")).lang).toBeUndefined();
    expect(await (await fetch(base + "/ui")).text()).toContain('const CHOSEN = "auto"');
  });

  test("跟随系统时页面用小助手查到的系统语言，不看网页自己的 navigator.language", async () => {
    // 测试的小助手子进程由 setup.ts 固定 TOKENPET_LANG=zh
    const html = await (await fetch(base + "/ui")).text();
    expect(html).toContain('"zh" === "zh"');
    expect(html).not.toContain("__OS_LANG__");
    expect(html).not.toContain("navigator.language ||");
  });

  test("本机面板 GET /local/live 返回现场数据，POST 返回 404", async () => {
    const r = await fetch(base + "/local/live");
    expect(r.status).toBe(200);
    const j = (await r.json()) as any;
    expect(typeof j.running).toBe("number");
    expect(typeof j.waiting).toBe("number");
    expect(typeof j.today?.turnsDone).toBe("number");
    expect(typeof j.today?.workSec).toBe("number");
    expect(typeof j.today?.longestTurnSec).toBe("number");
    expect(Array.isArray(j.sessions)).toBe(true);
    expect(Array.isArray(j.topProjects)).toBe(true);
    expect(Array.isArray(j.events)).toBe(true);
    const post = await fetch(base + "/local/live", { method: "POST", body: "{}" });
    expect(post.status).toBe(404);
  });
});

describe("真实小助手上的遥控接口", () => {
  test("hello 的 caps 里有 control", async () => {
    const j = (await (await fetch(`${base}/v1/hello`)).json()) as any;
    expect(j.caps).toContain("control");
    expect(j.caps).toContain("chatStream");
  });

  test("没带令牌调 /v1/control → 401，code 是 unpaired", async () => {
    for (const path of ["/v1/control", "/v1/control/events"]) {
      const r = await fetch(`${base}${path}`);
      expect(r.status).toBe(401);
      expect(await r.json()).toMatchObject({ code: "unpaired", error: "未配对" });
    }
  });

  test("带令牌调 /v1/control → 看得到总开关和授权状态", async () => {
    const j = (await (await fetch(`${base}/v1/control`, { headers: auth })).json()) as any;
    expect(j).toMatchObject({ enabled: false, granted: false, hook: false });
  });

  test("/local/control/enable 带外站 Origin → 403，总开关没变", async () => {
    const r = await local("/local/control/enable", { on: true }, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
    const hook = await local("/local/hook/permission", BASH, { origin: "https://evil.example" });
    expect(hook.status).toBe(403);
    const s = (await (await fetch(`${base}/local/state`)).json()) as any;
    expect(s.control.enabled).toBe(false);
  });

  test("Host: evil.example 的 GET /local/state → 403；127.0.0.1 照常", async () => {
    const port = main!.port;
    const evil = await fetch(`${base}/local/state`, { headers: { host: `evil.example:${port}` } });
    expect(evil.status).toBe(403);
    expect(await evil.text()).not.toContain("pairCode");
    for (const path of ["/ui", "/local/hook/permission", "/local/control/enable"]) {
      const r = await fetch(base + path, { method: path === "/ui" ? "GET" : "POST", headers: { host: `evil.example:${port}` }, body: path === "/ui" ? undefined : "{}" });
      expect(r.status).toBe(403);
    }
    expect((await fetch(`${base}/local/state`)).status).toBe(200);
    expect((await fetch(`http://localhost:${port}/local/state`)).status).toBe(200);
  });

  test("/local/state 里有 control 字段", async () => {
    const s = (await (await fetch(`${base}/local/state`)).json()) as any;
    expect(s.control).toMatchObject({ enabled: false, hook: { installed: false } });
    expect(s.control.devices).toEqual([{ id: "dev1", name: "测试手机", granted: false, online: false, scope: null }]);
    expect(Array.isArray(s.control.log)).toBe(true);
  });

  test("完整一圈：打开总开关 → 手机申请并获准 → 连事件流 → 钩子来一条 Bash → 手机同意 → 钩子得到 allow", async () => {
    expect((await localJson("/local/control/enable", { on: true })).enabled).toBe(true);
    const ph = await enroll();
    const s = await ph.stream();
    try {
      const hook = local("/local/hook/permission", BASH).then((r) => r.json());
      const add = await s.next((e) => e.type === "approval" && e.op === "add");
      expect(add).not.toBeNull();
      expect(add.approval.detail).toBe("ls -la");
      expect(add.approval.tool).toBe("Bash");
      expect((await ph.decide(add.approval.id, "allow")).ok).toBe(true);
      expect(await hook).toEqual({ decision: "allow" });
      const st = (await (await fetch(`${base}/local/state`)).json()) as any;
      expect(st.control.devices[0]).toMatchObject({ id: "dev1", granted: true, online: true });
      expect(st.control.log.map((l: any) => l.action)).toContain("allow");
    } finally {
      await s.close();
    }
  });

  test("钩子那边断开（终端先处理了）→ Bun 触发 req.signal，待批准撤回", async () => {
    const ph = await enroll();
    const s = await ph.stream();
    try {
      const ac = new AbortController();
      const hook = local("/local/hook/permission", { ...BASH, tool_input: { command: "echo hi" } }, {}, ac.signal).catch(() => "aborted");
      const add = await s.next((e) => e.type === "approval" && e.op === "add");
      expect(add?.approval.detail).toBe("echo hi");
      ac.abort();
      expect(await hook).toBe("aborted");
      const rm = await s.next((e) => e.type === "approval" && e.op === "remove" && e.id === add.approval.id, 3000);
      expect(rm).toMatchObject({ reason: "elsewhere" });
    } finally {
      await s.close();
    }
  });

  test("钩子带 transcript_path，终端先处理了（日志里追加了 tool_result）→ 钩子 3 秒内得到 none，手机收到 remove", async () => {
    await localJson("/local/control/enable", { on: true });
    const transcript = join(root, "transcript-s1.jsonl");
    const input = { command: "echo 终端里处理" };
    writeFileSync(
      transcript,
      JSON.stringify({ type: "user", message: { content: "跑一下" } }) +
        "\n" +
        JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_e2e", name: "Bash", input }] } }) +
        "\n",
    );
    const ph = await enroll();
    const s = await ph.stream();
    try {
      const hook = local("/local/hook/permission", { ...BASH, transcript_path: transcript, tool_input: input }).then((r) => r.json());
      const add = await s.next((e) => e.type === "approval" && e.op === "add");
      expect(add?.approval.detail).toBe("echo 终端里处理");
      const t0 = Date.now();
      appendFileSync(transcript, JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_e2e", content: "ok" }] } }) + "\n");
      const r = await Promise.race([hook, sleep(3000).then(() => "超时")]);
      expect(r).toEqual({ decision: "none" });
      expect(Date.now() - t0).toBeLessThan(3000);
      const rm = await s.next((e) => e.type === "approval" && e.op === "remove" && e.id === add.approval.id, 1000);
      expect(rm).toMatchObject({ reason: "elsewhere" });
    } finally {
      await s.close();
    }
  });

  test("打开钩子开关 → 临时 CLAUDE_CONFIG_DIR 的 settings.json 多了我们的条目；关总开关 → 条目没了", async () => {
    const settings = join(claudeDir, "settings.json");
    expect((await localJson("/local/control/enable", { on: true })).enabled).toBe(true);
    const on = await localJson("/local/control/hook", { on: true });
    expect(on.hook.installed).toBe(true);
    expect(on.hook.command).toContain("hook permission");
    const json = JSON.parse(readFileSync(settings, "utf8"));
    expect(json.hooks.PermissionRequest[0].hooks[0].command).toBe(on.hook.command);
    const off = await localJson("/local/control/enable", { on: false });
    expect(off.enabled).toBe(false);
    expect(off.hook.installed).toBe(false);
    // settings.json 原本不存在，是装钩子时新建的：卸掉后连文件一起删，不留 {}
    expect(existsSync(settings)).toBe(false);
  });

  test("取消配对 → 这台手机的事件流断开", async () => {
    await localJson("/local/control/enable", { on: true });
    const ph = await enroll();
    const s = await ph.stream();
    try {
      await localJson("/local/devices/remove", { id: "dev1" });
      const until = Date.now() + 2000;
      while (!s.ended && Date.now() < until) await sleep(10);
      expect(s.ended).toBe(true);
      expect((await fetch(`${base}/v1/control`, { headers: auth })).status).toBe(401);
    } finally {
      await s.close();
    }
  });
});

describe("真实小助手上的对话（假驱动）", () => {
  let h: Running;
  const saved = { base: "" };
  beforeAll(async () => {
    h = await startHelper({ hostId: "h-chat", hostName: "对话电脑", devices: [{ id: "dev1", token: TOKEN, name: "测试手机", pairedAt: new Date().toISOString() }] });
    saved.base = base;
    base = h.base; // enroll / local 这些辅助函数用的是全局 base
  }, 20_000);
  afterAll(async () => {
    base = saved.base;
    await h.stop();
  });

  const fakeLog = () => {
    try {
      return readFileSync(join(h.home, "fake-agents.log"), "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };

  test("面板加一个临时目录为项目 → 手机的项目列表里出现；隐藏后消失；加一个不存在的路径 → 400", async () => {
    await localJson("/local/control/enable", { on: true });
    const ph = await enroll("full");
    const dirA = join(realpathSync(h.root), "项目甲");
    mkdirSync(dirA);
    const st = await localJson("/local/control/projects", { add: dirA });
    expect(st.projects.map((p: any) => p.path)).toContain(dirA);
    const state = (await (await fetch(`${base}/local/state`)).json()) as any;
    expect(state.control.projects.find((p: any) => p.path === dirA)).toMatchObject({ name: "项目甲" });
    expect(state.control.devices[0]).toMatchObject({ id: "dev1", granted: true, scope: "full" });
    const list = await ph.req("GET", "/v1/control/projects");
    expect(list.status).toBe(200);
    expect(list.body.projects.map((p: any) => p.name)).toContain("项目甲");
    expect(JSON.stringify(list.body)).not.toContain(h.root);
    const hid = await localJson("/local/control/projects", { hide: dirA });
    expect(hid.hiddenProjects).toEqual([dirA]);
    expect((await ph.req("GET", "/v1/control/projects")).body.projects.map((p: any) => p.name)).not.toContain("项目甲");
    await localJson("/local/control/projects", { unhide: dirA });
    const bad = await local("/local/control/projects", { add: join(h.root, "没有这个") });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error).toContain("不存在");
    const evil = await local("/local/control/projects", { add: dirA }, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
  });

  test("完整一圈：打开总开关 → 手机申请 full → 列项目 → 发起会话 → 收到 AI 的回复 → 发第二条 → 翻聊天记录有四条 → 删掉", async () => {
    await localJson("/local/control/enable", { on: true });
    const dirB = join(h.root, "项目乙");
    mkdirSync(dirB, { recursive: true });
    await localJson("/local/control/projects", { add: dirB });
    const ph = await enroll("full");
    const ctl = (await (await fetch(`${base}/v1/control`, { headers: auth })).json()) as any;
    expect(ctl).toMatchObject({ enabled: true, granted: true, scope: "full", tools: { claude: { installed: true }, codex: { installed: true } } });
    expect(JSON.stringify(ctl)).not.toContain("path");
    const s = await ph.stream();
    try {
      const proj = (await ph.req("GET", "/v1/control/projects")).body.projects.find((p: any) => p.name === "项目乙");
      expect(proj).toBeTruthy();
      const started = await ph.req("POST", "/v1/control/sessions", { tool: "codex", projectId: proj.id, mode: "edits", text: "第一句", clientMsgId: "a1" });
      expect(started.status).toBe(200);
      const key: string = started.body.session.key;
      expect(key).toMatch(/^codex:/);
      expect(await s.next((e) => e.type === "chat" && e.item.role === "assistant" && e.item.text === "收到：第一句")).not.toBeNull();
      const enc = encodeURIComponent(key);
      expect((await ph.req("POST", `/v1/control/sessions/${enc}/messages`, { text: "第二句", clientMsgId: "a2" })).body).toEqual({ ok: true });
      expect(await s.next((e) => e.type === "chat" && e.item.text === "收到：第二句")).not.toBeNull();
      const items = await ph.req("GET", `/v1/control/sessions/${enc}/messages?after=0`);
      expect(items.body.items.map((i: any) => `${i.role}:${i.text}`)).toEqual(["user:第一句", "assistant:收到：第一句", "user:第二句", "assistant:收到：第二句"]);
      expect(items.body.last).toBe(4);
      expect(fakeLog()).toContain(`open codex edits -`);
      expect((await ph.req("DELETE", `/v1/control/sessions/${enc}`)).body).toEqual({ ok: true });
      expect((await ph.req("GET", "/v1/control/sessions")).body).toEqual({ sessions: [] });
      const log = ((await (await fetch(`${base}/local/state`)).json()) as any).control.log.map((l: any) => l.action);
      expect(log).toContain("start");
      expect(log).toContain("message");
    } finally {
      await s.close();
    }
  });

  test("关总开关 → 假驱动的句柄被关", async () => {
    await localJson("/local/control/enable", { on: true });
    const dirC = join(h.root, "项目丙");
    mkdirSync(dirC, { recursive: true });
    await localJson("/local/control/projects", { add: dirC });
    const ph = await enroll("full");
    const proj = (await ph.req("GET", "/v1/control/projects")).body.projects.find((p: any) => p.name === "项目丙");
    const r = await ph.req("POST", "/v1/control/sessions", { tool: "claude", projectId: proj.id, mode: "ask", text: "这一步要批准", clientMsgId: "c1" });
    expect(r.status).toBe(200);
    expect(fakeLog().filter((l) => l === "close claude")).toHaveLength(0);
    await localJson("/local/control/enable", { on: false });
    expect(fakeLog()).toContain("close claude");
  });
});

describe("B15 经过 HTTP 和事件流的崩溃与重启（假驱动）", () => {
  let h: Running;
  const saved = { base: "" };
  beforeAll(async () => {
    h = await startHelper({ hostId: "h-crash", hostName: "崩溃电脑", devices: [{ id: "dev1", token: TOKEN, name: "测试手机", pairedAt: new Date().toISOString() }] });
    saved.base = base;
    base = h.base;
  }, 20_000);
  afterAll(async () => {
    base = saved.base;
    await h.stop();
  });
  const fakeLog = () => {
    try {
      return readFileSync(join(h.home, "fake-agents.log"), "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  async function newProject(name: string) {
    await localJson("/local/control/enable", { on: true });
    const d = join(h.root, name);
    mkdirSync(d, { recursive: true });
    await localJson("/local/control/projects", { add: d });
    const ph = await enroll("full");
    const proj = (await ph.req("GET", "/v1/control/projects")).body.projects.find((p: any) => p.name === name);
    expect(proj).toBeTruthy();
    return { ph, proj };
  }

  test("一轮跑到一半驱动 fatal → 事件流收到 system、running:false、待批准撤销；再发消息能接上（带 resumeId）", async () => {
    const { ph, proj } = await newProject("崩溃项目");
    const s = await ph.stream();
    try {
      const started = await ph.req("POST", "/v1/control/sessions", { tool: "claude", projectId: proj.id, mode: "ask", text: "第一句", clientMsgId: "k1" });
      const key: string = started.body.session.key;
      const sid = key.slice("claude:".length);
      expect(await s.next((e) => e.type === "chat" && e.item.text === "收到：第一句")).not.toBeNull();
      const enc = encodeURIComponent(key);
      expect((await ph.req("POST", `/v1/control/sessions/${enc}/messages`, { text: "这次会崩溃", clientMsgId: "k2" })).body).toEqual({ ok: true });
      const add = await s.next((e) => e.type === "approval" && e.op === "add" && e.approval.sessionKey === key);
      expect(add).not.toBeNull();
      const sys = await s.next((e) => e.type === "chat" && e.key === key && e.item.role === "system");
      expect(sys.item.text).toContain("假驱动崩溃了");
      // 聊天记录里的 system 文字抹掉了路径
      expect(sys.item.text).not.toContain("/Users/someone");
      expect(await s.next((e) => e.type === "chatState" && e.key === key && e.running === false)).not.toBeNull();
      expect(await s.next((e) => e.type === "approval" && e.op === "remove" && e.id === add.approval.id)).toMatchObject({ reason: "withdrawn" });
      expect(await s.next((e) => e.type === "chat" && e.key === key && e.item.role === "activity" && e.item.status === "error")).not.toBeNull();
      expect((await ph.req("POST", `/v1/control/sessions/${enc}/messages`, { text: "接上了吗", clientMsgId: "k3" })).body).toEqual({ ok: true });
      expect(await s.next((e) => e.type === "chat" && e.item.text === "收到：接上了吗")).not.toBeNull();
      expect(fakeLog()).toContain(`open claude ask ${sid}`);
    } finally {
      await s.close();
    }
  });

  test("发起对话 → 杀掉子进程 → 同一目录重启 → 列表和记录还在、有'小助手重启了' → 接着聊", async () => {
    const { ph, proj } = await newProject("重启项目");
    const started = await ph.req("POST", "/v1/control/sessions", { tool: "codex", projectId: proj.id, mode: "edits", text: "一直卡住", clientMsgId: "r1" });
    expect(started.status).toBe(200);
    const key: string = started.body.session.key;
    const sid = key.slice("codex:".length);
    await h.kill();
    h = await startHelper({}, undefined, h.root);
    base = h.base;
    const list = await ph.req("GET", "/v1/control/sessions");
    expect(list.status).toBe(200);
    const mine = list.body.sessions.find((x: any) => x.key === key);
    expect(mine).toMatchObject({ key, running: false, title: "一直卡住" });
    const enc = encodeURIComponent(key);
    const items = (await ph.req("GET", `/v1/control/sessions/${enc}/messages?after=0`)).body.items.map((i: any) => `${i.role}:${i.text}`);
    expect(items).toEqual(["user:一直卡住", "system:小助手重启了，这一轮没跑完"]);
    const s = await ph.stream();
    try {
      expect((await ph.req("POST", `/v1/control/sessions/${enc}/messages`, { text: "重启后接着聊", clientMsgId: "r2" })).body).toEqual({ ok: true });
      expect(await s.next((e) => e.type === "chat" && e.item.text === "收到：重启后接着聊")).not.toBeNull();
      expect(fakeLog()).toContain(`open codex edits ${sid}`);
    } finally {
      await s.close();
    }
  }, 30_000);
});

describe("启动时重装过期钩子", () => {
  test("总开关关着、hook 记着 true、settings.json 里是旧路径 → 启动不动 settings.json", async () => {
    const stale = JSON.stringify(
      { hooks: { PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command: '"/old/place/tokenpet" hook permission', timeout: 900 }] }] } },
      null,
      2,
    );
    let settings = "";
    const h = await startHelper(
      { hostId: "h-test2", hostName: "测试电脑2", devices: [], control: { enabled: false, hook: true } },
      ({ claudeDir }) => {
        settings = join(claudeDir, "settings.json");
        writeFileSync(settings, stale);
      },
    );
    try {
      await sleep(300);
      expect(readFileSync(settings, "utf8")).toBe(stale);
      expect(readdirSync(join(h.claudeDir))).toEqual(["settings.json"]);
    } finally {
      await h.stop();
    }
  }, 20_000);
});

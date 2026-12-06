// 对话接口：真实的 Control + 假驱动的 Chats + 假项目清单。不起真的 claude / codex，不弹框、不碰真实目录
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDriver } from "../src/control/agent";
import { Audit } from "../src/control/audit";
import { ChatRoutes } from "../src/control/chat-routes";
import { ChatError, Chats } from "../src/control/chats";
import { Control } from "../src/control/index";
import type { Project } from "../src/control/projects";
import { open, seal, type Envelope } from "../src/control/secure";
import type { Config, PairedDevice } from "../src/config";
import type { ControlScope, Tool } from "../src/types";
import { fakeDrivers } from "./fixtures/fake-agents";

const T0 = 1_800_000_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dir = "";
const stops: (() => void)[] = [];
beforeEach(() => {
  // macOS 的临时目录经过符号链接（/var → /private/var），取真实路径好和 realpath 后的结果比
  dir = realpathSync(mkdtempSync(join(tmpdir(), "tp-chat-routes-")));
});
afterEach(() => {
  for (const f of stops.splice(0)) f();
  rmSync(dir, { recursive: true, force: true });
});

function device(id: string, scope?: ControlScope): PairedDevice {
  const d: PairedDevice = { id, token: `tok-${id}`, name: `手机${id}`, pairedAt: new Date(T0).toISOString() };
  if (scope) d.control = { pub: randomBytes(32).toString("base64url"), key: randomBytes(32).toString("base64url"), grantedAt: new Date(T0).toISOString(), scope };
  return d;
}

const PROJECTS: Project[] = [
  { id: "p1", name: "demo", path: "/Users/secret/demo", lastUsedAt: new Date(T0).toISOString(), tools: ["claude"] },
  { id: "p2", name: "other", path: "/Users/secret/other", tools: [], manual: true },
];

function make(devices: PairedDevice[], opts: { drivers?: Partial<Record<Tool, AgentDriver>>; projects?: () => Project[] } = {}) {
  /** 假的会话追踪器：测试往 feed 里喂会话事件 */
  const subs: ((e: any) => void)[] = [];
  const feed = (e: any) => subs.forEach((f) => f(e));
  const cfg: Config = {
    hostId: "h",
    hostName: "测试电脑",
    port: 0,
    devices,
    apiKeys: {},
    monthlyPriceUSD: {},
    plans: {},
    enabled: {},
    refreshMinutes: 10,
    contentLevel: "project",
    control: { enabled: true, hook: false, extraProjects: [], hiddenProjects: [] },
  };
  const t = { now: T0 };
  const log: string[] = [];
  const audit = new Audit(join(dir, "control.log"));
  let chats!: Chats;
  const c = new Control({
    cfg,
    save: () => {},
    hostName: cfg.hostName,
    now: () => t.now,
    idleMs: () => 999_999,
    confirm: async () => "deny",
    audit,
    hook: { state: () => ({ installed: false }), install: () => null, uninstall: () => null },
    chats: ({ approvals, emit }) => (chats = new Chats({ drivers: opts.drivers ?? fakeDrivers((l) => log.push(l)), approvals, dir, emit })),
    projects: opts.projects ?? (() => PROJECTS),
    onSessionEvent: (fn) => {
      subs.push(fn);
      return () => void subs.splice(subs.indexOf(fn), 1);
    },
    bins: (tool) => ({ installed: tool === "claude", path: `/Users/secret/bin/${tool}`, ...(tool === "claude" ? { version: "2.1.332" } : {}) }),
  });
  stops.push(() => c.stop());
  return { c, cfg, t, log, audit, feed, chats: () => chats };
}

type H = ReturnType<typeof make>;

/** 一台手机：路径原样参与附加认证数据（会话 key 要先百分号编码） */
function phone(h: H, dev: PairedDevice) {
  const key = () => dev.control!.key;
  const call = (method: string, path: string, init: RequestInit = {}) => {
    const url = new URL(`http://192.168.1.5:47615${path}`);
    return h.c.handle(new Request(url, { method, ...init }), url, dev).then((r) => r!);
  };
  const raw = (method: string, path: string, body: unknown = {}) => {
    const p = path.split("?")[0]!;
    const env = seal(key(), "req", method, p, method === "GET" ? {} : body, h.t.now);
    if (method === "GET") return call(method, path, { headers: { "x-tp-env": Buffer.from(JSON.stringify(env)).toString("base64url") } });
    return call(method, path, { body: JSON.stringify(env) });
  };
  /** 解开回复，返回状态码和明文 */
  const req = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const r = await raw(method, path, body);
    const j = (await r.json()) as any;
    if (j && typeof j === "object" && "c" in j && "n" in j) return { status: r.status, body: open(key(), "res", method, path.split("?")[0]!, j as Envelope, h.t.now) };
    return { status: r.status, body: j };
  };
  return {
    call,
    raw,
    req,
    async start(text = "你好", extra: Record<string, unknown> = {}) {
      return req("POST", "/v1/control/sessions", { tool: "claude", projectId: "p1", mode: "ask", text, clientMsgId: `m-${Math.random()}`, ...extra });
    },
    send(k: string, text: string, clientMsgId = `m-${Math.random()}`) {
      return req("POST", `/v1/control/sessions/${encodeURIComponent(k)}/messages`, { text, clientMsgId });
    },
    items(k: string, after = 0) {
      return req("GET", `/v1/control/sessions/${encodeURIComponent(k)}/messages?after=${after}`);
    },
    async stream() {
      const ac = new AbortController();
      const r = await raw("GET", "/v1/control/events");
      expect(r.status).toBe(200);
      const k = key();
      const rd = r.body!.getReader();
      const dec = new TextDecoder();
      const queue: any[] = [];
      let buf = "";
      const pump = (async () => {
        try {
          for (;;) {
            const { value, done } = await rd.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i: number;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const block = buf.slice(0, i);
              buf = buf.slice(i + 2);
              for (const line of block.split("\n"))
                if (line.startsWith("data: ")) queue.push(open(k, "evt", "GET", "/v1/control/events", JSON.parse(line.slice(6)) as Envelope, h.t.now));
            }
          }
        } catch {}
      })();
      return {
        queue,
        async next(pred: (e: any) => boolean, ms = 1000): Promise<any> {
          const until = Date.now() + ms;
          for (;;) {
            const i = queue.findIndex(pred);
            if (i >= 0) return queue.splice(i, 1)[0];
            if (Date.now() > until) return null;
            await sleep(5);
          }
        },
        async close() {
          ac.abort();
          try {
            await rd.cancel();
          } catch {}
          await pump;
        },
      };
    },
  };
}

/** 等到条件成立，最多 ms 毫秒 */
async function until(fn: () => boolean, ms = 1000) {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await sleep(5);
  return fn();
}

const ROUTES: [string, string][] = [
  ["GET", "/v1/control/projects"],
  ["GET", "/v1/control/sessions"],
  ["POST", "/v1/control/sessions"],
  ["POST", `/v1/control/sessions/${encodeURIComponent("claude:x")}/messages`],
  ["GET", `/v1/control/sessions/${encodeURIComponent("claude:x")}/messages`],
  ["POST", `/v1/control/sessions/${encodeURIComponent("claude:x")}/interrupt`],
  ["DELETE", `/v1/control/sessions/${encodeURIComponent("claude:x")}`],
];

describe("门：授权范围、获准、信封", () => {
  test("approve 的设备调每一个会话接口都是 403 scopeTooLow", async () => {
    const d = device("a", "approve");
    const h = make([d]);
    const p = phone(h, d);
    for (const [m, path] of ROUTES) {
      const r = await p.req(m, path, { tool: "claude", projectId: "p1", mode: "ask", text: "hi", clientMsgId: "1" });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("scopeTooLow");
    }
    expect(h.log).toEqual([]);
  });

  test("没获准的设备是 403 notGranted；不带信封是 401", async () => {
    const no = device("n");
    const full = device("f", "full");
    const h = make([no, full]);
    for (const [m, path] of ROUTES) {
      const r = await phone(h, no).call(m, path, m === "GET" ? {} : { body: "{}" });
      expect(r.status).toBe(403);
      expect(((await r.json()) as any).code).toBe("notGranted");
      const r2 = await phone(h, full).call(m, path, m === "GET" ? {} : { body: JSON.stringify({ tool: "claude" }) });
      expect(r2.status).toBe(401);
      expect(((await r2.json()) as any).code).toBe("badEnvelope");
    }
  });

  test("总开关关着 → 409 notEnabled", async () => {
    const d = device("a", "full");
    const h = make([d]);
    h.cfg.control.enabled = false;
    const r = await phone(h, d).req("GET", "/v1/control/sessions");
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("notEnabled");
  });

  test("会话 key 解码失败 → 400", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const r = await phone(h, d).req("GET", "/v1/control/sessions/%E0%A4%A/messages");
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("badRequest");
  });
});

describe("项目和会话", () => {
  test("projects 的回复里没有 path 字段", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const r = await phone(h, d).req("GET", "/v1/control/projects");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      projects: [
        { id: "p1", name: "demo", lastUsedAt: new Date(T0).toISOString(), tools: ["claude"] },
        { id: "p2", name: "other", tools: [], manual: true },
      ],
    });
    expect(JSON.stringify(r.body)).not.toContain("secret");
  });

  test("发起会话 → 回 key；手机事件流收到 chat（user 那条）和 chatState running", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    try {
      const r = await p.start("帮我看看", { clientMsgId: "c1" });
      expect(r.status).toBe(200);
      const key: string = r.body.session.key;
      expect(key).toMatch(/^claude:fake-/);
      expect(r.body.session).toMatchObject({ tool: "claude", project: "demo", title: "帮我看看", mode: "ask" });
      const user = await s.next((e) => e.type === "chat" && e.item.role === "user");
      expect(user).toMatchObject({ key, item: { n: 1, role: "user", text: "帮我看看", clientMsgId: "c1" } });
      expect(await s.next((e) => e.type === "chatState" && e.running === true)).toMatchObject({ key });
      expect(await s.next((e) => e.type === "chat" && e.item.role === "assistant")).toMatchObject({ key, item: { text: "收到：帮我看看" } });
      expect(await s.next((e) => e.type === "chatState" && e.running === false)).toMatchObject({ key });
      expect(h.log[0]).toBe("open claude ask -");
      const list = await p.req("GET", "/v1/control/sessions");
      expect(list.body.sessions.map((x: any) => x.key)).toEqual([key]);
    } finally {
      await s.close();
    }
  });

  test("发消息：回 ok，AI 回了；同一个 clientMsgId 重发不重复", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("第一句")).body.session.key;
    expect((await p.send(key, "第二句", "dup")).body).toEqual({ ok: true });
    expect((await p.send(key, "第二句", "dup")).body).toEqual({ ok: true });
    expect(await until(() => h.log.filter((l) => l.startsWith("send")).length === 2)).toBe(true);
    await sleep(20);
    const r = await p.items(key);
    expect(r.status).toBe(200);
    expect(r.body.items.map((i: any) => `${i.role}:${i.text}`)).toEqual(["user:第一句", "assistant:收到：第一句", "user:第二句", "assistant:收到：第二句"]);
    expect(r.body.last).toBe(4);
  });

  test("翻聊天记录：after 之后的；after 不对 → 400", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("你好")).body.session.key;
    await sleep(20);
    const r = await p.items(key, 1);
    expect(r.body).toEqual({ items: [expect.objectContaining({ n: 2, role: "assistant", text: "收到：你好" })], last: 2 });
    const bad = await p.items(key, -1);
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("badRequest");
    expect((await p.items("claude:没有这个")).status).toBe(404);
  });

  test("after 和 limit 严格解析：只认非负整数的十进制写法；缺省 after=0、limit=200", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("你好")).body.session.key;
    await sleep(20);
    const base = `/v1/control/sessions/${encodeURIComponent(key)}/messages`;
    const all = await p.req("GET", base);
    expect(all.status).toBe(200);
    expect(all.body.items).toHaveLength(2);
    expect((await p.req("GET", `${base}?after=1&limit=1`)).body.items.map((i: any) => i.n)).toEqual([2]);
    expect((await p.req("GET", `${base}?after=0&limit=1`)).body.items.map((i: any) => i.n)).toEqual([1]);
    for (const q of ["after=1.0", "after=1e0", "after=0x1", "after=%201", "after=", "after=-0", "limit=2.5", "limit=-1", "limit=1e2", "limit=", "limit=abc"]) {
      const r = await p.req("GET", `${base}?${q}`);
      expect([q, r.status]).toEqual([q, 400]);
      expect(r.body.code).toBe("badRequest");
    }
  });

  test("过了门的出错回复是明文 { error, code }，成功回复是信封", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const r = await p.raw("POST", "/v1/control/sessions", { tool: "claude", projectId: "nope", mode: "ask", text: "hi", clientMsgId: "1" });
    expect(r.status).toBe(404);
    const j = (await r.json()) as any;
    expect(j).toEqual({ code: "notFound", error: expect.any(String) });
    const okRaw = await p.raw("GET", "/v1/control/sessions");
    expect(okRaw.status).toBe(200);
    const env = (await okRaw.json()) as any;
    expect(env.c).toBeString();
    expect(env.code).toBeUndefined();
  });

  test("停止：正在等批准的那一轮被停掉，聊天记录里有'已停止'", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("这一步要批准")).body.session.key;
    expect(await until(() => h.c.approvals.list().length === 1)).toBe(true);
    const r = await p.req("POST", `/v1/control/sessions/${encodeURIComponent(key)}/interrupt`, {});
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(h.log).toContain("interrupt claude");
    expect(h.c.approvals.list()).toEqual([]);
    const items = (await p.items(key)).body.items;
    expect(items.at(-1)).toMatchObject({ role: "system", text: "已停止" });
  });

  test("删会话：从列表里没了，聊天记录也没了，进程被关", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("你好")).body.session.key;
    const r = await p.req("DELETE", `/v1/control/sessions/${encodeURIComponent(key)}`, {});
    expect(r).toEqual({ status: 200, body: { ok: true } });
    expect(h.log).toContain("close claude");
    expect((await p.req("GET", "/v1/control/sessions")).body).toEqual({ sessions: [] });
    expect((await p.items(key)).status).toBe(404);
    const again = await p.req("DELETE", `/v1/control/sessions/${encodeURIComponent(key)}`, {});
    expect(again.status).toBe(404);
    expect(again.body.code).toBe("notFound");
  });

  test("projectId 不存在 → 404；tool / mode / text / clientMsgId 不合格 → 400", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const nf = await p.start("hi", { projectId: "nope" });
    expect(nf.status).toBe(404);
    expect(nf.body.code).toBe("notFound");
    const bad: Record<string, unknown>[] = [
      { tool: "gemini" },
      { tool: undefined },
      { mode: "bypassPermissions" },
      { mode: "auto" },
      { text: "   \n " },
      { text: 123 },
      { text: "x".repeat(20_001) },
      { clientMsgId: "" },
      { clientMsgId: "x".repeat(65) },
      { clientMsgId: 5 },
      { projectId: 1 },
    ];
    for (const b of bad) {
      const r = await p.start("hi", b);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("badRequest");
    }
    expect((await p.start("x".repeat(20_000), { clientMsgId: "x".repeat(64) })).status).toBe(200);
    const key = (await p.req("GET", "/v1/control/sessions")).body.sessions[0].key;
    for (const b of [{ text: " " }, { text: "a", clientMsgId: "" }, { clientMsgId: "a" }]) {
      const r = await p.req("POST", `/v1/control/sessions/${encodeURIComponent(key)}/messages`, b);
      expect(r.status).toBe(400);
    }
  });

  test("第 6 次发起 → 429 rateLimited；过了 60 秒又可以", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    for (let i = 0; i < 5; i++) {
      const r = await p.start(`第 ${i} 个`);
      expect(r.status).toBe(200);
      await sleep(10); // 等这一轮结束，进程空下来
    }
    const r = await p.start("第 6 个");
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("rateLimited");
    h.t.now += 60_001;
    expect((await p.start("又可以了")).status).toBe(200);
  });

  test("B10 同一个 clientMsgId 重发发起不占额度：发满 5 个后重发第 1 个照样拿到同一个会话", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const keys: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await p.start(`第 ${i} 个`, { clientMsgId: `dup-${i}` });
      expect(r.status).toBe(200);
      keys.push(r.body.session.key);
      await sleep(10);
    }
    const again = await p.start("第 0 个", { clientMsgId: "dup-0" });
    expect(again.status).toBe(200);
    expect(again.body.session.key).toBe(keys[0]);
    expect((await p.start("第 6 个")).status).toBe(429);
  });

  test("第 31 条消息 → 429 rateLimited；别的手机不受影响", async () => {
    const d = device("a", "full");
    const d2 = device("b", "full");
    const h = make([d, d2]);
    const p = phone(h, d);
    const key = (await p.start("开始")).body.session.key;
    for (let i = 0; i < 30; i++) expect((await p.send(key, `消息 ${i}`)).status).toBe(200);
    const r = await p.send(key, "第 31 条");
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("rateLimited");
    expect((await phone(h, d2).send(key, "另一台")).status).toBe(200);
  });

  test("ChatError busy → 429 busy", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    // 三个都卡在等批准，进程都在跑
    for (let i = 0; i < 3; i++) expect((await p.start(`要批准 ${i}`)).status).toBe(200);
    expect(await until(() => h.c.approvals.list().length === 3)).toBe(true);
    const r = await p.start("第四个");
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("busy");
  });

  test("驱动在拿到会话 id 之前报错 → 502 agentFailed，error 是驱动的原话", async () => {
    const d = device("a", "full");
    const failing: AgentDriver = {
      tool: "claude",
      open: (o) => {
        queueMicrotask(() => o.onEvent({ k: "fatal", reason: "Claude Code 没登录" }));
        return { send() {}, async interrupt() {}, close() {} };
      },
    };
    const h = make([d], { drivers: { claude: failing } });
    const r = await phone(h, d).start("你好");
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ code: "agentFailed", error: "Claude Code 没登录" });
  });

  test("驱动的 open 直接抛普通异常 → 502 agentFailed", async () => {
    const d = device("a", "full");
    const h = make([d], {
      drivers: {
        claude: {
          tool: "claude",
          open: () => {
            throw new Error("起不来");
          },
        },
      },
    });
    const errs: unknown[][] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void errs.push(a);
    try {
      const r = await phone(h, d).start("你好");
      expect(r.status).toBe(502);
      expect(r.body.code).toBe("agentFailed");
    } finally {
      console.error = orig;
    }
  });

  test("托管会话要批准 → 手机收到 approval add（source managed）→ 同意 → 假驱动的 ask 得到 allow", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    try {
      const key = (await p.start("这一步要批准")).body.session.key;
      const add = await s.next((e) => e.type === "approval" && e.op === "add");
      expect(add.approval).toMatchObject({ source: "managed", sessionKey: key, project: "demo", tool: "Bash" });
      const r = await p.req("POST", `/v1/control/approvals/${add.approval.id}`, { decision: "allow" });
      expect(r.body).toEqual({ ok: true });
      expect(await until(() => h.log.includes("ask claude allow"))).toBe(true);
      expect(await s.next((e) => e.type === "chat" && e.item.role === "assistant")).toMatchObject({ item: { text: "收到：这一步要批准" } });
    } finally {
      await s.close();
    }
  });

  test("tool=antigravity 是合法的工具名；没有驱动时说没装", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const r = await phone(h, d).start("你好", { tool: "antigravity" });
    expect(r.status).toBe(400);
    expect(r.body.error).not.toContain("tool 只能是");
    expect(JSON.stringify(r.body)).toContain("电脑上没装 Antigravity，装好后再试");
    const bad = await phone(h, d).start("你好", { tool: "gemini" });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain("tool 只能是 claude、codex、antigravity、grok 或 cursor");
  });

  test("接着聊 Antigravity 的会话不能分叉", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const r = await phone(h, d).req("POST", "/v1/control/sessions/adopt", { key: "antigravity:abc-123", mode: "ask", text: "接着来", clientMsgId: "m1", fork: true });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("Antigravity 不支持另开一份");
  });

  test("GET /v1/control 有 tools 字段，且任何地方都没有 path", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const r = await phone(h, d).call("GET", "/v1/control");
    const j = (await r.json()) as any;
    expect(j.tools).toEqual({ claude: { installed: true, version: "2.1.332" }, codex: { installed: false }, antigravity: { installed: false }, grok: { installed: false }, cursor: { installed: false } });
    expect(j.claude).toEqual({ installed: true, version: "2.1.332" });
    expect(j.scope).toBe("full");
    const text = JSON.stringify(j);
    expect(text).not.toContain("path");
    expect(text).not.toContain("secret");
  });

  test("删会话写一条 delete 日志，不记正文", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("机密的话")).body.session.key;
    await p.req("DELETE", `/v1/control/sessions/${encodeURIComponent(key)}`, {});
    expect(h.audit.recent(1)[0]).toMatchObject({ action: "delete", device: "a", session: key, tool: "claude" });
    expect(JSON.stringify(h.audit.recent(10))).not.toContain("机密");
    // 删不存在的不记
    await p.req("DELETE", `/v1/control/sessions/${encodeURIComponent(key)}`, {});
    expect(h.audit.recent(10).filter((l) => l.action === "delete")).toHaveLength(1);
  });

  test("遥控日志里有 start / message / interrupt，且没有正文", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("机密的第一句")).body.session.key;
    await sleep(10);
    await p.send(key, "机密的第二句");
    await p.req("POST", `/v1/control/sessions/${encodeURIComponent(key)}/interrupt`, {});
    const lines = h.audit.recent(10);
    expect(lines.map((l) => l.action).reverse()).toEqual(["start", "message", "interrupt"]);
    for (const l of lines) expect(l).toMatchObject({ device: "a", deviceName: "手机a", session: key, tool: "claude" });
    expect(JSON.stringify(lines)).not.toContain("机密");
  });
});

describe("A4 隐藏的项目不能接着聊", () => {
  test("项目被隐藏 → 发消息 404 notFound；列表、聊天记录照常，能删", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("你好")).body.session.key;
    await until(() => h.log.some((l) => l.startsWith("send claude")));
    // 存的写法和会话目录不完全一样（多一个斜杠），按 resolve 后比较
    h.cfg.control.hiddenProjects = ["/Users/secret/demo/"];
    const r = await p.send(key, "接着聊");
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ code: "notFound", error: "这个项目在电脑上被隐藏了，不能再接着聊" });
    expect(h.log.filter((l) => l === "send claude 接着聊")).toEqual([]);
    expect((await p.req("GET", "/v1/control/sessions")).body.sessions.map((s: any) => s.key)).toEqual([key]);
    expect((await p.items(key)).status).toBe(200);
    expect((await p.req("DELETE", `/v1/control/sessions/${encodeURIComponent(key)}`)).status).toBe(200);
  });

  test("只是不在清单里（比如 30 天没用）的项目，旧会话照常接着聊", async () => {
    const d = device("a", "full");
    const projects = [...PROJECTS];
    const h = make([d], { projects: () => projects });
    const p = phone(h, d);
    const key = (await p.start("你好")).body.session.key;
    projects.splice(0);
    expect((await p.send(key, "还在吗")).body).toEqual({ ok: true });
  });

  test("隐藏目录经符号链接也认", async () => {
    const real = join(dir, "真目录");
    mkdirSync(real);
    const link = join(dir, "链接");
    symlinkSync(real, link);
    const d = device("a", "full");
    const h = make([d], { projects: () => [{ id: "p1", name: "真目录", path: real }] });
    const p = phone(h, d);
    const key = (await p.start("你好")).body.session.key;
    h.cfg.control.hiddenProjects = [link];
    expect((await p.send(key, "接着聊")).status).toBe(404);
  });
});

describe("B2 追踪器的事件不撤托管会话的待批准", () => {
  test("托管会话有待批准时来一个同 key 的 ended → 待批准还在；别的会话的 ended 照常撤", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("这一步要批准")).body.session.key;
    expect(await until(() => h.c.approvals.list().length === 1)).toBe(true);
    h.feed({ type: "ended", key, seq: 1 });
    h.feed({ type: "done", key, seq: 2 });
    expect(h.c.approvals.list().map((a) => a.sessionKey)).toEqual([key]);
    const other = h.c.approvals.add({ sessionKey: "claude:terminal", source: "hook", tool: "Bash", kind: "shell", title: "t", detail: "ls", canAllowForSession: false });
    h.feed({ type: "ended", key: "claude:terminal", seq: 3 });
    expect((await other.done).decision).toBe("none");
    expect(h.c.approvals.list().map((a) => a.sessionKey)).toEqual([key]);
  });
});

describe("开关和钩子", () => {
  test("关总开关 → 进程都被关掉，会话还在", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("这一步要批准")).body.session.key;
    expect(await until(() => h.c.approvals.list().length === 1)).toBe(true);
    const url = new URL("http://127.0.0.1:47615/local/control/enable");
    await h.c.handleLocal(new Request(url, { method: "POST", body: JSON.stringify({ on: false }) }), url);
    expect(h.log).toContain("close claude");
    expect(h.c.approvals.list()).toEqual([]);
    expect(h.chats().has(key)).toBe(true);
  });

  test("A1 关总开关：在跑 + 排队两条 → 不再在跑、记两条 system、句柄关掉；再打开后发新消息，驱动只收到新的", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("这一步要批准")).body.session.key;
    expect(await until(() => h.c.approvals.list().length === 1)).toBe(true);
    await p.send(key, "排队二");
    await p.send(key, "排队三");
    const enable = (on: boolean) => {
      const url = new URL("http://127.0.0.1:47615/local/control/enable");
      return h.c.handleLocal(new Request(url, { method: "POST", body: JSON.stringify({ on }) }), url);
    };
    await enable(false);
    expect(h.log).toContain("close claude");
    expect(h.chats().list()[0]).toMatchObject({ key, running: false });
    const sys = h.chats().items(key).items.filter((i) => i.role === "system").map((i) => i.text);
    expect(sys).toEqual(["电脑上关掉了遥控", "还有 2 条消息没有发出"]);
    await enable(true);
    const before = h.log.filter((l) => l.startsWith("send claude")).length;
    expect((await p.send(key, "新的一句")).body).toEqual({ ok: true });
    expect(await until(() => h.log.includes("send claude 新的一句"))).toBe(true);
    const sends = h.log.filter((l) => l.startsWith("send claude")).slice(before);
    expect(sends).toEqual(["send claude 新的一句"]);
  });

  test("收回设备、降成 approve：会话和进程不动", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const key = (await phone(h, d).start("你好")).body.session.key;
    const url = new URL("http://127.0.0.1:47615/local/control/revoke");
    await h.c.handleLocal(new Request(url, { method: "POST", body: JSON.stringify({ id: "a" }) }), url);
    expect(h.log).not.toContain("close claude");
    expect(h.chats().has(key)).toBe(true);
  });
});

describe("本机接口 /local/control/projects", () => {
  function local(h: H, body: unknown) {
    const url = new URL("http://127.0.0.1:47615/local/control/projects");
    return h.c.handleLocal(new Request(url, { method: "POST", body: JSON.stringify(body) }), url).then((r) => r!);
  }

  test("加一个存在的目录 → 进 extraProjects；不存在或是文件 → 400 带中文原因", async () => {
    const h = make([]);
    const proj = join(dir, "我的项目");
    mkdirSync(proj);
    const ok = await local(h, { add: proj });
    expect(ok.status).toBe(200);
    expect(h.cfg.control.extraProjects).toEqual([proj]);
    await local(h, { add: proj + "/" });
    expect(h.cfg.control.extraProjects).toEqual([proj]);
    const missing = await local(h, { add: join(dir, "没有") });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as any).error).toContain("不存在");
    const file = join(dir, "a.txt");
    writeFileSync(file, "x");
    const notDir = await local(h, { add: file });
    expect(notDir.status).toBe(400);
    expect(((await notDir.json()) as any).error).toContain("不是文件夹");
    expect((await local(h, {})).status).toBe(400);
    expect((await local(h, { add: "" })).status).toBe(400);
    expect(h.cfg.control.extraProjects).toEqual([proj]);
  });

  test("~ 展开成用户目录", async () => {
    const h = make([]);
    expect((await local(h, { add: "~" })).status).toBe(200);
    expect(h.cfg.control.extraProjects).toEqual([realpathSync(homedir())]);
  });

  test("相对路径 → 400 请填完整路径", async () => {
    const h = make([]);
    for (const add of ["code/app", ".", "./x", "..", "~user/x"]) {
      const r = await local(h, { add });
      expect(r.status).toBe(400);
      expect(((await r.json()) as any).error).toContain("请填完整路径");
    }
    expect(h.cfg.control.extraProjects).toEqual([]);
  });

  test("经符号链接和真实路径添加同一个目录只算一个，存的是真实路径", async () => {
    const h = make([]);
    const real = join(dir, "真");
    mkdirSync(real);
    const link = join(dir, "链接");
    symlinkSync(real, link);
    expect((await local(h, { add: link })).status).toBe(200);
    expect((await local(h, { add: real })).status).toBe(200);
    expect(h.cfg.control.extraProjects).toEqual([real]);
  });

  test("B13 隐藏、恢复也按真实路径：经符号链接隐藏的存真实路径，用真实路径能恢复；目录不在了退回 resolve", async () => {
    const h = make([]);
    const real = join(dir, "真");
    mkdirSync(real);
    const link = join(dir, "链");
    symlinkSync(real, link);
    await local(h, { hide: link });
    expect(h.cfg.control.hiddenProjects).toEqual([real]);
    await local(h, { hide: real });
    expect(h.cfg.control.hiddenProjects).toEqual([real]);
    await local(h, { unhide: link });
    expect(h.cfg.control.hiddenProjects).toEqual([]);
    await local(h, { hide: "/Users/secret/gone/../demo" });
    expect(h.cfg.control.hiddenProjects).toEqual(["/Users/secret/demo"]);
  });

  test("隐藏、恢复；加回一个隐藏的目录等于恢复", async () => {
    const h = make([]);
    const r = await local(h, { hide: "/Users/secret/demo" });
    expect(r.status).toBe(200);
    expect(h.cfg.control.hiddenProjects).toEqual(["/Users/secret/demo"]);
    await local(h, { hide: "/Users/secret/demo" });
    expect(h.cfg.control.hiddenProjects).toEqual(["/Users/secret/demo"]);
    await local(h, { unhide: "/Users/secret/demo" });
    expect(h.cfg.control.hiddenProjects).toEqual([]);
    const proj = join(dir, "p");
    mkdirSync(proj);
    await local(h, { hide: proj });
    await local(h, { add: proj });
    expect(h.cfg.control.hiddenProjects).toEqual([]);
    expect(h.cfg.control.extraProjects).toEqual([proj]);
  });

  test("面板状态里有项目（带路径）、已隐藏的、设备的授权范围", async () => {
    const h = make([device("a", "full"), device("b", "approve"), device("c")]);
    await local(h, { hide: "/x/hidden" });
    const st = h.c.panelState();
    expect(st.projects).toEqual(PROJECTS);
    expect(st.hiddenProjects).toEqual(["/x/hidden"]);
    expect(st.devices.map((d) => d.scope)).toEqual(["full", "approve", null]);
  });
});

describe("agentFailed 的文案不带电脑上的路径", () => {
  /** 直接测 ChatRoutes：chats.start 抛给定的异常 */
  async function startWith(e: unknown) {
    const chats = { start: async () => Promise.reject(e), startDuplicate: () => false } as unknown as Chats;
    const routes = new ChatRoutes({ chats, projects: () => PROJECTS, audit: new Audit(join(dir, "a.log")), now: () => T0 });
    const url = new URL("http://x/v1/control/sessions");
    return routes.handle("POST", url, { tool: "codex", projectId: "p1", mode: "ask", text: "hi", clientMsgId: "1" }, device("a", "full"));
  }
  function quiet<T>(fn: () => Promise<T>) {
    const logged: unknown[][] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void logged.push(a);
    return fn().then(
      (r) => ((console.error = orig), { r, logged }),
      (x) => {
        console.error = orig;
        throw x;
      },
    );
  }

  test("ChatError failed：保留消息，路径抹成最后一段", async () => {
    const r = await startWith(new ChatError("failed", "没能启动：spawn /Users/someone/bin/codex ENOENT"));
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ code: "agentFailed", error: "没能启动：spawn codex ENOENT" });
  });

  test("ChatError failed：Windows 路径、~ 开头的路径、中文标点前的路径；网址不动；截到 200 字", async () => {
    const cases: [string, string][] = [
      ["找不到 C:\\Users\\张三\\AppData\\codex.exe，装好再试", "找不到 codex.exe，装好再试"],
      ["没登录，在电脑的终端里运行 ~/.local/bin/claude login", "没登录，在电脑的终端里运行 claude login"],
      ["读不了 /home/u/proj/a.txt：权限不够", "读不了 a.txt：权限不够"],
      ["看 https://status.anthropic.com/x 的说明", "看 https://status.anthropic.com/x 的说明"],
      ['出错 "/opt/x/y" 了', '出错 "y" 了'],
    ];
    for (const [msg, want] of cases) expect((await startWith(new ChatError("failed", msg))).body).toEqual({ code: "agentFailed", error: want });
    const long = (await startWith(new ChatError("failed", "很长".repeat(300)))).body as any;
    expect(Array.from(long.error as string)).toHaveLength(200);
  });

  test("普通异常 → 固定文案，原文只写到小助手自己的日志", async () => {
    const { r, logged } = await quiet(() => startWith(new Error("boom /Users/x")));
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ code: "agentFailed", error: "电脑上的 AI 没能启动" });
    expect(JSON.stringify(r.body)).not.toContain("/Users");
    expect(String(logged.flat().map((x) => (x instanceof Error ? x.message : x)).join(" "))).toContain("boom /Users/x");
    const { r: r2 } = await quiet(() => startWith("不是 Error"));
    expect(r2.body).toEqual({ code: "agentFailed", error: "电脑上的 AI 没能启动" });
  });
});

describe("全部放行（bypass）和中途换模式接口", () => {
  test("发起对话接受 bypass；非法 mode 报错列出三档", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const ok = await p.start("冲吧", { mode: "bypass" });
    expect(ok.status).toBe(200);
    expect(ok.body.session.mode).toBe("bypass");

    const bad = await p.start("不行", { mode: "yolo" });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("badRequest");
    expect(bad.body.error).toContain("ask");
    expect(bad.body.error).toContain("edits");
    expect(bad.body.error).toContain("bypass");
  });

  test("发消息带可选 mode：校验合法性、更新会话模式并记审计日志 action=mode", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const p = phone(h, d);
    const key = (await p.start("第一句", { mode: "ask" })).body.session.key;

    // 非法 mode 拒掉
    const bad = await p.req("POST", `/v1/control/sessions/${encodeURIComponent(key)}/messages`, { text: "第二句", clientMsgId: "m-bad", mode: "nope" });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("badRequest");

    // 切到 bypass
    const switched = await p.req("POST", `/v1/control/sessions/${encodeURIComponent(key)}/messages`, { text: "第二句", clientMsgId: "m-2", mode: "bypass" });
    expect(switched.status).toBe(200);
    expect(h.c.chats!.find(key)?.mode).toBe("bypass");

    const logs = h.c.panelState().log.map((l) => l.action);
    expect(logs).toContain("mode");
    expect(logs).toContain("message");
  });
});

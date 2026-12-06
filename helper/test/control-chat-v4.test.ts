// 对话第四版（.superpowers/sdd/2026-11-26-chat-v2/contract-3.md）：接管前问客户端、Codex 撞写锁回 409、
// 发消息前对账、Codex 用完马上松手、没发出去的消息标 failed。
// 假驱动、假定时器、假的原会话读取（PcLog）；pc-log 的真实现只读临时目录里造的文件，不碰真实的 ~/.claude、~/.codex
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDriver, AgentEvent, AgentHandle } from "../src/control/agent";
import { Approvals } from "../src/control/approvals";
import { Audit } from "../src/control/audit";
import { ANCHOR_SETTLE_MS, Chats, IDLE_CLOSE_MS, PC_SINCE_DIVIDER, PC_SINCE_MAX } from "../src/control/chats";
import { looksLocked, makeCodexDriver, type RpcPipe } from "../src/control/codex-driver";
import { History, type HistSession } from "../src/control/history";
import { Control } from "../src/control/index";
import { claudeAfter, claudeClient, claudeDirName, claudeEntrypoint, claudeRecordItems, clientName, codexClient, codexRecordItems, makePcLog, type PcLog, type PcSince } from "../src/control/pc-log";
import { projectId, type Project } from "../src/control/projects";
import { open, seal } from "../src/control/secure";
import type { Config, PairedDevice } from "../src/config";
import type { ChatItem, PcClient, Tool } from "../src/types";

type OpenOpts = Parameters<AgentDriver["open"]>[0];
const T0 = 1_800_000_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dir = "";
const stops: (() => void)[] = [];
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "tp-chat-v4-")));
});
afterEach(() => {
  for (const f of stops.splice(0)) f();
  rmSync(dir, { recursive: true, force: true });
});

// ───────── 假驱动：手动发事件；locked 为真时 open 之后马上报写锁 ─────────

class Handle implements AgentHandle {
  sent: string[] = [];
  closed = false;
  constructor(public opts: OpenOpts) {}
  send(t: string) {
    this.sent.push(t);
  }
  async interrupt() {}
  close() {
    this.closed = true;
  }
  ev(e: AgentEvent) {
    this.opts.onEvent(e);
  }
}

class Driver implements AgentDriver {
  opens: Handle[] = [];
  locked = false;
  constructor(public tool: Tool) {}
  open(opts: OpenOpts): AgentHandle {
    const h = new Handle(opts);
    this.opens.push(h);
    if (this.locked) queueMicrotask(() => h.ev({ k: "fatal", reason: "电脑上正开着这个对话", locked: true }));
    return h;
  }
  get last() {
    return this.opens[this.opens.length - 1]!;
  }
}

/** 假的原会话读取：anchors 每次读都给当前值；pending 是锚点之后"电脑上新聊的" */
class FakePc implements PcLog {
  anchorNow = "a1";
  pending: PcSince | null = { items: [], anchor: "a1" };
  clientIs: PcClient = "terminal";
  lastModelIs?: string;
  throwOnSince = false;
  calls: string[] = [];
  client(): PcClient {
    return this.clientIs;
  }
  lastModel(): string | undefined {
    return this.lastModelIs;
  }
  anchor(tool: Tool, id: string): string | null {
    this.calls.push(`anchor ${tool}:${id}`);
    return this.anchorNow;
  }
  since(tool: Tool, id: string, _cwd: string, anchor: string): PcSince | null {
    this.calls.push(`since ${tool}:${id} ${anchor}`);
    if (this.throwOnSince) throw new Error("读坏了 /Users/me/.claude/x.jsonl");
    return this.pending;
  }
}

interface FakeTimer {
  fn: () => void;
  ms: number;
  cleared: boolean;
}

const PROJECT: Project = { id: "p1", name: "demo", path: "/tmp/demo", tools: ["claude", "codex"] };

function setup(opts: { pc?: FakePc; chatDir?: string } = {}) {
  const claude = new Driver("claude");
  const codex = new Driver("codex");
  const pc = opts.pc ?? new FakePc();
  const timers: FakeTimer[] = [];
  const events: any[] = [];
  const chatDir = opts.chatDir ?? join(dir, "data");
  const chats = new Chats({
    drivers: { claude, codex },
    approvals: new Approvals(),
    dir: chatDir,
    now: () => T0,
    emit: (e) => events.push(structuredClone(e)),
    pcLog: pc,
    setTimer: ((fn: () => void, ms: number) => {
      const t: FakeTimer = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    }) as unknown as typeof setTimeout,
    clearTimer: ((t: FakeTimer | undefined) => {
      if (t) t.cleared = true;
    }) as unknown as typeof clearTimeout,
  });
  const fire = (ms: number) => {
    for (const t of timers.filter((x) => x.ms === ms && !x.cleared)) {
      t.cleared = true;
      t.fn();
    }
  };
  return { chats, claude, codex, pc, fire, events, chatDir };
}

let seq = 0;
async function adoptOne(env: ReturnType<typeof setup>, d: Driver, id: string, opts: { fork?: boolean; client?: PcClient; earlierBefore?: number } = {}) {
  const p = env.chats.start({
    tool: d.tool,
    project: PROJECT,
    mode: "ask",
    text: "接着来",
    clientMsgId: `a${++seq}`,
    deviceId: "dev1",
    adopt: { id, fork: !!opts.fork, preface: [{ role: "user", text: "电脑上问的" }], ...(opts.client ? { client: opts.client } : {}), ...(opts.earlierBefore ? { earlierBefore: opts.earlierBefore } : {}) },
  });
  const h = d.last;
  h.ev({ k: "session", id: opts.fork ? `${id}-fork` : id });
  const s = await p;
  h.ev({ k: "text", text: "收到" });
  h.ev({ k: "turnEnd", outcome: "done" });
  return { s, h };
}

const rows = (items: ChatItem[]) => items.map((i) => [i.role, i.text, i.status ?? "", i.failReason ?? ""]);

describe("ManagedSession 带 client", () => {
  test("接原会话的带 client 和 clientName；fork 的、手机发起的不带", async () => {
    const env = setup();
    const a = await adoptOne(env, env.claude, "c1", { client: "desktop" });
    expect(a.s).toMatchObject({ origin: "pc", client: "desktop", clientName: "Claude 桌面端" });
    const f = await adoptOne(env, env.claude, "c2", { fork: true, client: "desktop" });
    expect(f.s.client).toBeUndefined();
    expect(f.s.clientName).toBeUndefined();
    // 落盘后重启还在
    const again = new Chats({ drivers: {}, approvals: new Approvals(), dir: env.chatDir, emit: () => {} });
    expect(again.find("claude:c1")).toMatchObject({ client: "desktop", clientName: "Claude 桌面端" });
  });
});

describe("接过来之前电脑上聊的（手机对话页上面自动拉出来）", () => {
  test("接原会话：earlier 指向原会话、到接手时为止；fork 的也指向原会话；手机发起的不带；重启后还在", async () => {
    const env = setup();
    const a = await adoptOne(env, env.claude, "c1", { earlierBefore: 37 });
    expect(a.s.earlier).toEqual({ key: "claude:c1", before: 37 });
    const f = await adoptOne(env, env.claude, "c2", { fork: true, earlierBefore: 5 });
    expect(f.s.earlier).toEqual({ key: "claude:c2", before: 5 });
    const plain = await adoptOne(env, env.claude, "c3");
    expect(plain.s.earlier).toBeUndefined();
    const again = new Chats({ drivers: {}, approvals: new Approvals(), dir: env.chatDir, emit: () => {} });
    expect(again.find("claude:c1")?.earlier).toEqual({ key: "claude:c1", before: 37 });
    expect(again.find("claude:c2-fork")?.earlier).toEqual({ key: "claude:c2", before: 5 });
  });
});

describe("发消息前对账", () => {
  test("锚点之后电脑上又聊了：插分隔线 + 内容，进程关掉重开（重新 resume），再发手机这句；锚点挪到新的", async () => {
    const env = setup();
    const { h } = await adoptOne(env, env.claude, "c1", { client: "terminal" });
    // 一轮结束后过一会儿记锚点
    env.fire(ANCHOR_SETTLE_MS);
    expect(env.pc.calls).toContain("anchor claude:c1");
    env.pc.pending = {
      anchor: "a2",
      items: [
        { role: "user", text: "电脑上后来问的" },
        { role: "activity", text: "读了 src/a.ts", kind: "read", status: "ok" },
        { role: "assistant", text: "电脑上后来答的" },
      ],
    };
    env.chats.send("claude:c1", "手机又一句", "m2");
    expect(h.closed).toBe(true);
    expect(env.claude.opens.length).toBe(2);
    expect(env.claude.last.opts.resumeId).toBe("c1");
    expect(env.claude.last.sent).toEqual(["手机又一句"]);
    expect(env.pc.calls).toContain("since claude:c1 a1");
    const items = env.chats.items("claude:c1").items;
    expect(rows(items).slice(-5)).toEqual([
      ["system", PC_SINCE_DIVIDER, "", ""],
      ["user", "电脑上后来问的", "", ""],
      ["activity", "读了 src/a.ts", "ok", ""],
      ["assistant", "电脑上后来答的", "", ""],
      ["user", "手机又一句", "", ""],
    ]);
    const table = JSON.parse(readFileSync(join(env.chatDir, "control-sessions.json"), "utf8"));
    expect(table[0].anchor).toBe("a2");
  });

  test("没有新内容：不插、不重开进程；最多插 30 条", async () => {
    const env = setup();
    const { h } = await adoptOne(env, env.claude, "c1");
    env.fire(ANCHOR_SETTLE_MS);
    env.chats.send("claude:c1", "第二句", "m2");
    expect(h.closed).toBe(false);
    expect(h.sent).toEqual(["接着来", "第二句"]);
    h.ev({ k: "turnEnd", outcome: "done" });
    env.fire(ANCHOR_SETTLE_MS);
    env.pc.pending = { anchor: "a9", items: Array.from({ length: 45 }, (_, i) => ({ role: "user" as const, text: `第${i}句` })) };
    env.chats.send("claude:c1", "第三句", "m3");
    const items = env.chats.items("claude:c1").items;
    const div = items.findIndex((i) => i.text === PC_SINCE_DIVIDER);
    expect(items.length - div - 2).toBe(PC_SINCE_MAX);
    expect(items[div + 1]!.text).toBe("第15句");
  });

  test("刚跑完一轮、锚点还没记：只记锚点不对账（不会把自己写的当成电脑上的）；在跑时不对账", async () => {
    const env = setup();
    await adoptOne(env, env.claude, "c1");
    env.pc.pending = { anchor: "a2", items: [{ role: "assistant", text: "其实是我们自己刚写的" }] };
    env.chats.send("claude:c1", "第二句", "m2");
    expect(env.pc.calls.filter((c) => c.startsWith("since"))).toEqual([]);
    expect(env.chats.items("claude:c1").items.some((i) => i.text === PC_SINCE_DIVIDER)).toBe(false);
    // 还在跑：再发一句只排队，不对账
    env.chats.send("claude:c1", "第三句", "m3");
    expect(env.pc.calls.filter((c) => c.startsWith("since"))).toEqual([]);
  });

  test("读出错、找不到锚点：不插内容，照常发，消息不丢", async () => {
    const env = setup();
    const { h } = await adoptOne(env, env.claude, "c1");
    env.fire(ANCHOR_SETTLE_MS);
    env.pc.throwOnSince = true;
    env.chats.send("claude:c1", "读坏了也要发", "m2");
    expect(h.sent).toContain("读坏了也要发");
    h.ev({ k: "turnEnd", outcome: "done" });
    env.fire(ANCHOR_SETTLE_MS);
    env.pc.throwOnSince = false;
    env.pc.pending = null;
    env.chats.send("claude:c1", "锚点没了也要发", "m3");
    expect(h.sent).toContain("锚点没了也要发");
    expect(env.chats.items("claude:c1").items.some((i) => i.text === PC_SINCE_DIVIDER)).toBe(false);
  });

  test("fork 的、手机发起的不对账", async () => {
    const env = setup();
    const { h } = await adoptOne(env, env.claude, "c1", { fork: true });
    env.fire(ANCHOR_SETTLE_MS);
    env.pc.pending = { anchor: "a2", items: [{ role: "user", text: "电脑上后来问的" }] };
    env.chats.send(`claude:c1-fork`, "第二句", "m2");
    expect(env.pc.calls).toEqual([]);
    expect(h.sent).toEqual(["接着来", "第二句"]);
  });

  test("Codex：对账读的是原会话；进程已经关了就直接重新 resume", async () => {
    const env = setup();
    const { h } = await adoptOne(env, env.codex, "t1");
    expect(h.closed).toBe(true);
    env.fire(ANCHOR_SETTLE_MS);
    env.pc.pending = { anchor: "o:9", items: [{ role: "user", text: "终端里后来问的" }] };
    env.chats.send("codex:t1", "回来了", "m2");
    expect(env.pc.calls).toContain("since codex:t1 a1");
    expect(env.codex.last.opts.resumeId).toBe("t1");
    expect(env.codex.last.sent).toEqual(["回来了"]);
  });
});

describe("Codex 用完马上松手、撞上写锁", () => {
  test("一轮跑完队列空了马上关进程；队列里还有就接着跑完再关", async () => {
    const env = setup();
    const p = env.chats.start({ tool: "codex", project: PROJECT, mode: "ask", text: "一", clientMsgId: "x1", deviceId: "d", adopt: { id: "t1", fork: false, preface: [] } });
    const h = env.codex.last;
    h.ev({ k: "session", id: "t1" });
    await p;
    env.chats.send("codex:t1", "二", "x2");
    h.ev({ k: "turnEnd", outcome: "done" });
    expect(h.closed).toBe(false);
    expect(h.sent).toEqual(["一", "二"]);
    h.ev({ k: "turnEnd", outcome: "done" });
    expect(h.closed).toBe(true);
    // 不再有 60 秒的空闲定时器那一套
    env.fire(IDLE_CLOSE_MS);
    expect(env.chats.find("codex:t1")!.running).toBe(false);
  });

  test("对话中途重新 resume 撞上写锁：这条标 failed + locked，补一句提示，clientMsgId 能再用；退出后重发成功", async () => {
    const env = setup();
    await adoptOne(env, env.codex, "t1", { client: "terminal" });
    env.fire(ANCHOR_SETTLE_MS);
    env.codex.locked = true;
    env.chats.send("codex:t1", "被挡住的", "m2");
    await sleep(0);
    const items = env.chats.items("codex:t1").items;
    const last2 = items.slice(-2);
    expect(last2[0]).toMatchObject({ role: "user", text: "被挡住的", status: "failed", failReason: "locked", clientMsgId: "m2" });
    expect(last2[1]).toMatchObject({ role: "system", text: "电脑上终端里的 Codex 正开着这个对话，先在电脑上退出它，再重新发" });
    expect(env.chats.seen("codex:t1", "m2")).toBe(false);
    expect(env.chats.find("codex:t1")!.running).toBe(false);
    // 推给手机的那一版也带 failed
    expect(env.events.some((e) => e.type === "chat" && e.item.clientMsgId === "m2" && e.item.status === "failed")).toBe(true);
    // 电脑上退出了，同一个 id 重发
    env.codex.locked = false;
    env.chats.send("codex:t1", "被挡住的", "m2");
    expect(env.codex.last.sent).toEqual(["被挡住的"]);
    expect(env.chats.seen("codex:t1", "m2")).toBe(true);
  });

  test("其它原因没发出去的也标 failed（不带 failReason），那句'还有 n 条没有发出'还在", async () => {
    const env = setup();
    const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "一", clientMsgId: "y1", deviceId: "d" });
    const h = env.claude.last;
    h.ev({ k: "session", id: "s1" });
    await p;
    env.chats.send("claude:s1", "二", "y2");
    env.chats.send("claude:s1", "三", "y3");
    h.ev({ k: "fatal", reason: "进程没了" });
    const items = env.chats.items("claude:s1").items;
    const u = items.filter((i) => i.role === "user");
    expect(u.map((i) => [i.text, i.status ?? ""])).toEqual([
      ["一", ""],
      ["二", "failed"],
      ["三", "failed"],
    ]);
    expect(u.every((i) => i.failReason === undefined)).toBe(true);
    expect(items.some((i) => i.text === "还有 2 条消息没有发出")).toBe(true);
    expect(env.chats.seen("claude:s1", "y2")).toBe(false);
  });

  test("小助手重启时还排着的消息标 failed", async () => {
    const env = setup();
    const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "一", clientMsgId: "z1", deviceId: "d" });
    env.claude.last.ev({ k: "session", id: "s1" });
    await p;
    env.chats.send("claude:s1", "二", "z2");
    env.chats.stop();
    const again = new Chats({ drivers: {}, approvals: new Approvals(), dir: env.chatDir, emit: () => {} });
    const u = again.items("claude:s1").items.filter((i) => i.role === "user");
    expect(u.map((i) => i.status ?? "")).toEqual(["", "failed"]);
    expect(again.seen("claude:s1", "z2")).toBe(false);
  });
});

describe("Codex 驱动认出写锁", () => {
  test("thread/resume 回 active writer → fatal 带 locked；别的错照旧", async () => {
    expect(looksLocked("thread 01a2 already has an active writer")).toBe(true);
    expect(looksLocked("no rollout found")).toBe(false);
    const run = (message: string) =>
      new Promise<AgentEvent>((resolve) => {
        let onLine: (l: string) => void = () => {};
        const pipe: RpcPipe = {
          write(line) {
            const m = JSON.parse(line);
            if (m.method === "initialize") queueMicrotask(() => onLine(JSON.stringify({ id: m.id, result: {} })));
            if (m.method === "thread/resume") queueMicrotask(() => onLine(JSON.stringify({ id: m.id, error: { code: -32600, message } })));
          },
          onLine: (fn) => void (onLine = fn),
          onExit() {},
          kill() {},
        };
        const d = makeCodexDriver({ bin: () => "/fake/codex", spawn: () => pipe });
        d.open({ cwd: "/tmp/demo", mode: "ask", resumeId: "t1", onEvent: (e) => e.k === "fatal" && resolve(e), ask: async () => ({ decision: "none", reason: "offline" }) });
      });
    const a = await run("thread t1 already has an active writer");
    expect(a).toMatchObject({ k: "fatal", locked: true });
    const b = await run("no rollout found for thread id t1");
    expect((b as any).locked).toBeUndefined();
  });
});

// ───────── 接口：adopt/info、adopt 撞锁 ─────────

function device(id: string): PairedDevice {
  return {
    id,
    token: `tok-${id}`,
    name: `手机${id}`,
    pairedAt: new Date(T0).toISOString(),
    control: { pub: randomBytes(32).toString("base64url"), key: randomBytes(32).toString("base64url"), grantedAt: new Date(T0).toISOString(), scope: "full" },
  };
}

function makeControl(opts: { hist: HistSession[]; hidden?: string[]; pc?: FakePc; codexLocked?: boolean; recentModel?: string }) {
  const projA = join(dir, "proj-a");
  mkdirSync(projA, { recursive: true });
  const projects: Project[] = [{ id: projectId(projA), name: "proj-a", path: projA, tools: ["claude", "codex"] }];
  const d = device("a");
  const cfg: Config = {
    hostId: "h",
    hostName: "测试电脑",
    port: 0,
    devices: [d],
    apiKeys: {},
    monthlyPriceUSD: {},
    plans: {},
    enabled: {},
    refreshMinutes: 10,
    contentLevel: "project",
    control: { enabled: true, hook: false, extraProjects: [], hiddenProjects: opts.hidden ?? [] },
  };
  const audit = new Audit(join(dir, "control.log"));
  const history = new History({
    list: { claude: async () => opts.hist.filter((h) => h.tool === "claude"), codex: async () => opts.hist.filter((h) => h.tool === "codex") },
    read: { claude: async () => [], codex: async () => [] },
    // 电脑上这个 Claude 会话之前聊了 3 条
    transcript: { claude: async () => [1, 2, 3].map((n) => ({ n, role: "user", text: `电脑上第${n}条` }) as ChatItem) },
    now: () => T0,
  });
  const claude = new Driver("claude");
  const codex = new Driver("codex");
  codex.locked = !!opts.codexLocked;
  const pc = opts.pc ?? new FakePc();
  const chatDir = join(dir, "data");
  const c = new Control({
    cfg,
    save: () => {},
    hostName: cfg.hostName,
    now: () => T0,
    idleMs: () => 999_999,
    confirm: async () => "deny",
    audit,
    hook: { state: () => ({ installed: false }), install: () => null, uninstall: () => null },
    chats: ({ approvals, emit }) => new Chats({ drivers: { claude, codex }, approvals, dir: chatDir, emit, pcLog: pc }),
    projects: () => projects.filter((p) => !(opts.hidden ?? []).includes(p.path)),
    bins: () => ({ installed: true }),
    history,
    tracker: { cwdOf: () => undefined, isOpen: () => true, recentModel: () => opts.recentModel },
  });
  stops.push(() => c.stop());
  const req = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const url = new URL(`http://192.168.1.5:47615${path}`);
    const p = path.split("?")[0]!;
    const env = seal(d.control!.key, "req", method, p, method === "GET" ? {} : (body ?? {}), T0);
    const init: RequestInit =
      method === "GET" ? { method, headers: { "x-tp-env": Buffer.from(JSON.stringify(env)).toString("base64url") } } : { method, body: JSON.stringify(env) };
    const r = (await c.handle(new Request(url, init), url, d))!;
    const j = (await r.json()) as any;
    if (j && typeof j === "object" && "c" in j && "n" in j) return { status: r.status, body: open(d.control!.key, "res", method, p, j, T0) };
    return { status: r.status, body: j };
  };
  return { req, audit, chatDir, claude, codex, projA, pc, c };
}

describe("接口", () => {
  const SID = "11111111-2222-3333-4444-555555555555";
  const hist = (cwd: string, tool: Tool = "claude"): HistSession => ({ tool, id: SID, cwd, updatedAt: T0, title: "电脑上的" });

  test("adopt/info：回 tool、client、clientName，不带路径；key 不对 400，找不到、隐藏 404", async () => {
    const projA = join(dir, "proj-a");
    const pc = new FakePc();
    pc.clientIs = "desktop";
    const h = makeControl({ hist: [hist(projA), hist(projA, "codex")], pc });
    const r = await h.req("GET", `/v1/control/adopt/info?key=${encodeURIComponent(`claude:${SID}`)}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ tool: "claude", client: "desktop", clientName: "Claude 桌面端" });
    pc.clientIs = "unknown";
    const x = await h.req("GET", `/v1/control/adopt/info?key=${encodeURIComponent(`codex:${SID}`)}`);
    expect(x.body).toEqual({ tool: "codex", client: "unknown", clientName: "电脑上的 Codex" });
    expect((await h.req("GET", "/v1/control/adopt/info?key=gemini:x")).status).toBe(400);
    expect((await h.req("GET", "/v1/control/adopt/info?key=claude:nope")).status).toBe(404);
    const hidden = makeControl({ hist: [hist(projA)], hidden: [projA] });
    expect((await hidden.req("GET", `/v1/control/adopt/info?key=${encodeURIComponent(`claude:${SID}`)}`)).status).toBe(404);
  });

  test("Claude adopt：追踪器说开着也照办；回的会话带 client", async () => {
    const projA = join(dir, "proj-a");
    const h = makeControl({ hist: [hist(projA)] });
    const p = h.req("POST", "/v1/control/sessions/adopt", { key: `claude:${SID}`, mode: "ask", text: "接着来", clientMsgId: "m1", fork: false });
    await sleep(5);
    h.claude.last.ev({ k: "session", id: SID });
    const r = await p;
    expect(r.status).toBe(200);
    expect(r.body.session).toMatchObject({ key: `claude:${SID}`, client: "terminal", clientName: "终端里的 Claude Code" });
    // 接手前电脑上聊的 3 条：手机对话页上面拉 n < 4 的
    expect(r.body.session.earlier).toEqual({ key: `claude:${SID}`, before: 4 });
  });

  test("Claude adopt（含 fork）与新对话：原会话模型 / 追踪器近期模型和实际模型不一致时带 modelMismatch", async () => {
    const projA = join(dir, "proj-a");
    const pc = new FakePc();
    pc.lastModelIs = "claude-opus-5-5";
    const h = makeControl({ hist: [hist(projA)], pc, recentModel: "claude-opus-5-5" });

    // fork adopt 也读取原会话模型并比较
    const pFork = h.req("POST", "/v1/control/sessions/adopt", { key: `claude:${SID}`, mode: "ask", text: "分叉聊", clientMsgId: "mf1", fork: true });
    await sleep(5);
    h.claude.last.ev({ k: "model", model: "claude-opus-5" });
    h.claude.last.ev({ k: "session", id: `${SID}-fork` });
    const rFork = await pFork;
    expect(rFork.status).toBe(200);
    expect(rFork.body.session.modelMismatch).toEqual({ pcModel: "claude-opus-5-5", pcModelName: "Opus 5.5" });

    // 手机新开对话走 tracker.recentModel
    const pNew = h.req("POST", "/v1/control/sessions", { tool: "claude", projectId: projectId(projA), mode: "ask", text: "新开一个", clientMsgId: "mn1" });
    await sleep(5);
    h.claude.last.ev({ k: "model", model: "claude-opus-5" });
    h.claude.last.ev({ k: "session", id: "new-sid" });
    const rNew = await pNew;
    expect(rNew.status).toBe(200);
    expect(rNew.body.session.modelMismatch).toEqual({ pcModel: "claude-opus-5-5", pcModelName: "Opus 5.5" });
  });

  test("Codex adopt 撞上写锁 → 409 sessionOpen（带客户端名字）；不建会话、不写聊天记录、不记审计；重试成功", async () => {
    const projA = join(dir, "proj-a");
    const h = makeControl({ hist: [hist(projA, "codex")], codexLocked: true });
    const body = { key: `codex:${SID}`, mode: "ask", text: "接着来", clientMsgId: "m1", fork: false };
    const r = await h.req("POST", "/v1/control/sessions/adopt", body);
    expect(r.status).toBe(409);
    expect(r.body).toEqual({
      code: "sessionOpen",
      error: "电脑上终端里的 Codex 正开着这个对话，Codex 同一时间只让一个地方写。先在电脑上退出它，再点重试；或者另开一份接着聊。",
    });
    expect((await h.req("GET", "/v1/control/sessions")).body.sessions).toEqual([]);
    expect(existsSync(join(h.chatDir, "control-chats"))).toBe(false);
    expect(h.audit.recent(10).filter((l) => l.action === "adopt")).toEqual([]);
    // 电脑上退出了，同一条再发一次
    h.codex.locked = false;
    const p = h.req("POST", "/v1/control/sessions/adopt", body);
    await sleep(5);
    h.codex.last.ev({ k: "session", id: SID });
    const ok = await p;
    expect(ok.status).toBe(200);
    expect(ok.body.session).toMatchObject({ key: `codex:${SID}`, client: "terminal" });
    expect(h.audit.recent(10).filter((l) => l.action === "adopt").length).toBe(1);
  });
});

// ───────── pc-log 的真实现（只读临时目录） ─────────

describe("pc-log", () => {
  test("客户端映射", () => {
    expect(claudeClient("cli")).toBe("terminal");
    expect(claudeClient("claude-desktop")).toBe("desktop");
    expect(claudeClient("claude-vscode")).toBe("ide");
    expect(claudeClient("sdk-ts")).toBe("unknown");
    expect(claudeClient("sdk-cli")).toBe("unknown");
    expect(claudeClient(undefined)).toBe("unknown");
    expect(codexClient("codex_cli_rs", "cli")).toBe("terminal");
    expect(codexClient("codex-tui", "vscode")).toBe("terminal");
    expect(codexClient("Codex Desktop", "vscode")).toBe("desktop");
    expect(codexClient("codex_vscode", "vscode")).toBe("ide");
    expect(codexClient("tokenpet", "vscode")).toBe("unknown");
    expect(codexClient("codex_exec", "exec")).toBe("unknown");
    expect(codexClient(undefined, "cli")).toBe("terminal");
    expect(clientName("claude", "ide")).toBe("编辑器里的 Claude Code");
    expect(clientName("codex", undefined)).toBe("电脑上的 Codex");
  });

  test("Claude：跳过我们写的 sdk-ts 和非对话记录认 entrypoint；锚点之后的记录转成条目", () => {
    const recs = [
      { type: "user", uuid: "u1", entrypoint: "claude-desktop", message: { role: "user", content: "电脑上问的" } },
      { type: "assistant", uuid: "u2", entrypoint: "claude-desktop", message: { role: "assistant", content: [{ type: "text", text: "电脑上答的" }] } },
      { type: "user", uuid: "u3", entrypoint: "sdk-ts", message: { role: "user", content: "手机上问的" } },
      { type: "last-prompt" },
    ];
    expect(claudeEntrypoint(recs)).toBe("claude-desktop");
    expect(claudeEntrypoint(recs.slice(2))).toBeUndefined();
    const after = claudeAfter(recs, "u1")!;
    expect(after.anchor).toBe("u3");
    expect(claudeRecordItems(after.after).map((i) => [i.role, i.text])).toEqual([
      ["assistant", "电脑上答的"],
      ["user", "手机上问的"],
    ]);
    expect(claudeAfter(recs, "gone")).toBeNull();
    // 子代理、元信息不算
    expect(claudeRecordItems([{ type: "user", isSidechain: true, message: { content: "子代理" } }, { type: "user", isMeta: true, message: { content: "元信息" } }])).toEqual([]);
  });

  test("Codex：新格式 item_completed 带工具；老格式只取文字", () => {
    const ev = (item: any) => ({ type: "event_msg", payload: { type: "item_completed", item } });
    const items = codexRecordItems([
      ev({ type: "UserMessage", content: [{ type: "text", text: "终端里问的" }] }),
      ev({ type: "CommandExecution", command: ["/bin/zsh", "-lc", "git status"], status: "completed", exit_code: 0 }),
      ev({ type: "CommandExecution", command: ["/bin/zsh", "-lc", "make"], status: "failed", exit_code: 2 }),
      ev({ type: "AgentMessage", content: [{ type: "Text", text: "终端里答的" }] }),
      ev({ type: "Reasoning" }),
      { type: "event_msg", payload: { type: "user_message", message: "重复的老格式" } },
    ]);
    expect(items.map((i) => [i.role, i.text, i.status ?? ""])).toEqual([
      ["user", "终端里问的", ""],
      ["activity", "跑了 git status", "ok"],
      ["activity", "跑了 make", "error"],
      ["assistant", "终端里答的", ""],
    ]);
    const old = codexRecordItems([
      { type: "event_msg", payload: { type: "user_message", message: "老的问" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [] } },
      { type: "event_msg", payload: { type: "agent_message", message: "老的答" } },
    ]);
    expect(old.map((i) => [i.role, i.text])).toEqual([
      ["user", "老的问"],
      ["assistant", "老的答"],
    ]);
  });

  test("makePcLog 读 Claude 会话文件：按 cwd 拼路径，认客户端，锚点超过 256KB 也找得到，找不到锚点给 null", () => {
    const claudeDir = join(dir, "claude-home");
    const cwd = "/Users/me/work/demo";
    const d = join(claudeDir, "projects", claudeDirName(cwd));
    mkdirSync(d, { recursive: true });
    const f = join(d, "c1.jsonl");
    const line = (o: any) => JSON.stringify(o) + "\n";
    writeFileSync(f, line({ type: "user", uuid: "u1", entrypoint: "cli", message: { role: "user", content: "终端里问的" } }));
    // 一大段不是对话的记录，把锚点挤到 256KB 以外
    for (let i = 0; i < 300; i++) appendFileSync(f, line({ type: "api-request-blob", data: "x".repeat(1000) }));
    const pc = makePcLog({ claudeDir, codexHome: join(dir, "codex-home") });
    expect(pc.client("claude", "c1", cwd)).toBe("terminal");
    expect(pc.anchor("claude", "c1", cwd)).toBe("u1");
    appendFileSync(f, line({ type: "assistant", uuid: "u2", entrypoint: "cli", message: { role: "assistant", content: [{ type: "text", text: "终端里答的" }] } }));
    for (let i = 0; i < 300; i++) appendFileSync(f, line({ type: "api-request-blob", data: "y".repeat(1000) }));
    const s = pc.since("claude", "c1", cwd, "u1")!;
    expect(s.anchor).toBe("u2");
    expect(s.items.map((i) => i.text)).toEqual(["终端里答的"]);
    expect(pc.since("claude", "c1", cwd, "nope")).toBeNull();
    // 目录名对不上时到 projects 下逐个找
    expect(pc.anchor("claude", "c1", "/somewhere/else")).toBe("u2");
    expect(pc.anchor("claude", "missing", cwd)).toBeNull();
    expect(pc.client("claude", "missing", cwd)).toBe("unknown");
    // 不能读时什么都不读
    const off = makePcLog({ claudeDir, enabled: () => false });
    expect(off.client("claude", "c1", cwd)).toBe("unknown");
    expect(off.anchor("claude", "c1", cwd)).toBeNull();
  });

  test("makePcLog.lastModel 读 Claude 原会话最后一条非 synthetic 主链 assistant 的模型", () => {
    const claudeDir = join(dir, "claude-model");
    const cwd = "/Users/me/work/demo";
    const d = join(claudeDir, "projects", claudeDirName(cwd));
    mkdirSync(d, { recursive: true });
    const f = join(d, "m1.jsonl");
    const line = (o: any) => JSON.stringify(o) + "\n";
    writeFileSync(
      f,
      line({ type: "assistant", message: { model: "claude-sonnet-4-5", content: [] } }) +
        line({ type: "assistant", message: { model: "claude-opus-5-5", content: [] } }) +
        line({ type: "assistant", isSidechain: true, message: { model: "claude-haiku-5-5", content: [] } }) +
        line({ type: "assistant", message: { model: "<synthetic>", content: [] } }),
    );
    const pc = makePcLog({ claudeDir, codexHome: join(dir, "codex-home") });
    expect(pc.lastModel?.("claude", "m1", cwd)).toBe("claude-opus-5-5");
    expect(pc.lastModel?.("claude", "missing", cwd)).toBeUndefined();
  });

  test("makePcLog 读 Codex 会话文件：sessions 下按 id 找，originator 认客户端，ordinal 做锚点", () => {
    const codexHome = join(dir, "codex-home");
    const d = join(codexHome, "sessions", "2026", "11", "27");
    mkdirSync(d, { recursive: true });
    const f = join(d, "rollout-2026-11-27T00-00-00-t1.jsonl");
    const line = (o: any) => JSON.stringify(o) + "\n";
    writeFileSync(
      f,
      line({ ordinal: 0, type: "session_meta", payload: { id: "t1", base_instructions: "很长".repeat(100), originator: "Codex Desktop", source: "vscode" } }) +
        line({ ordinal: 1, type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "桌面端问的" }] } } }),
    );
    const pc = makePcLog({ claudeDir: join(dir, "claude-home"), codexHome });
    expect(pc.client("codex", "t1", "/x")).toBe("desktop");
    expect(pc.anchor("codex", "t1", "/x")).toBe("o:1");
    appendFileSync(f, line({ ordinal: 2, type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "Text", text: "桌面端答的" }] } } }));
    const s = pc.since("codex", "t1", "/x", "o:1")!;
    expect(s).toEqual({ anchor: "o:2", items: [{ role: "assistant", text: "桌面端答的" }] });
    expect(pc.since("codex", "t1", "/x", "o:2")).toEqual({ anchor: "o:2", items: [] });
    expect(pc.since("codex", "t1", "/x", "o:99")).toBeNull();
    // thread/list 给的路径优先
    const pc2 = makePcLog({ claudeDir: join(dir, "claude-home"), codexHome: join(dir, "nowhere"), codexPath: () => f });
    expect(pc2.anchor("codex", "t1", "/x")).toBe("o:2");
  });
});

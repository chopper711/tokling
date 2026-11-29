// 对话第三版（.superpowers/sdd/2026-11-26-chat-v2/contract-2.md）：按工具分项目、模型白名单、接着聊电脑上的会话。
// 真实的 Control + 假驱动 + 假历史 / 假模型清单 / 假追踪器；不起真的 claude / codex，不碰真实目录
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Audit } from "../src/control/audit";
import { Chats, PC_DIVIDER } from "../src/control/chats";
import { claudeItems, claudePreface, codexItems, codexPreface, codexSession, History, ITEMS_PAGE, numberItems, PREFACE_MAX, type HistItem, type HistSession } from "../src/control/history";
import { Control } from "../src/control/index";
import { claudeList, codexList, Models, type ModelList } from "../src/control/models";
import { listProjects, projectId, projectsFor, projectsOfTool, RecentDirs, type Project } from "../src/control/projects";
import { open, seal, type Envelope } from "../src/control/secure";
import type { Config, PairedDevice } from "../src/config";
import { Sess } from "../src/sessions/machine";
import { SessionTracker } from "../src/sessions/tracker";
import type { Tool } from "../src/types";
import { fakeDrivers } from "./fixtures/fake-agents";

const T0 = 1_800_000_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dir = "";
const stops: (() => void)[] = [];
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "tp-chat-v3-")));
});
afterEach(() => {
  for (const f of stops.splice(0)) f();
  rmSync(dir, { recursive: true, force: true });
});

function device(id: string): PairedDevice {
  return {
    id,
    token: `tok-${id}`,
    name: `手机${id}`,
    pairedAt: new Date(T0).toISOString(),
    control: { pub: randomBytes(32).toString("base64url"), key: randomBytes(32).toString("base64url"), grantedAt: new Date(T0).toISOString(), scope: "full" },
  };
}

/** Claude 的假模型清单：opus 是用户设置里的默认 */
const CLAUDE_MODELS: ModelList = claudeList(
  [
    { value: "default", displayName: "Default (recommended)", description: "推荐", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
    { value: "opus", displayName: "Opus", description: "大", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
    { value: "haiku", displayName: "Haiku", description: "快", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
  ] as any,
  { model: "opus", effortLevel: "high" },
);
const CODEX_MODELS: ModelList = codexList(
  {
    data: [
      { id: "gpt-a", model: "gpt-a", displayName: "GPT A", description: "", hidden: false, isDefault: true, defaultReasoningEffort: "low", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] },
      { id: "gpt-b", model: "gpt-b", displayName: "GPT B", description: "", hidden: false, isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
    ],
  },
  { config: { model: "gpt-b" } },
);

function make(
  opts: {
    hist?: HistSession[];
    open?: Set<string>;
    trackerCwd?: Map<string, string>;
    hidden?: string[];
    preface?: any[];
    transcript?: (id: string, cwd: string) => Promise<HistItem[]>;
    version?: () => Promise<string | null>;
  } = {},
) {
  const projA = join(dir, "proj-a");
  const projB = join(dir, "proj-b");
  mkdirSync(projA, { recursive: true });
  mkdirSync(projB, { recursive: true });
  const projects: Project[] = [
    { id: projectId(projA), name: "proj-a", path: projA, tools: ["claude"] },
    { id: projectId(projB), name: "proj-b", path: projB, tools: ["codex"], manual: true },
  ];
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
  const t = { now: T0 };
  const log: string[] = [];
  const audit = new Audit(join(dir, "control.log"));
  const fetched: Record<Tool, number> = { claude: 0, codex: 0 };
  const models = new Models({
    fetch: {
      claude: async () => (fetched.claude++, CLAUDE_MODELS),
      codex: async () => (fetched.codex++, CODEX_MODELS),
    },
  });
  const hist = opts.hist ?? [];
  const history = new History({
    list: { claude: async () => hist.filter((h) => h.tool === "claude"), codex: async () => hist.filter((h) => h.tool === "codex") },
    read: { claude: async () => opts.preface ?? [], codex: async () => opts.preface ?? [] },
    ...(opts.transcript ? { transcript: { claude: opts.transcript, codex: opts.transcript } } : {}),
    ...(opts.version ? { version: { claude: opts.version, codex: opts.version } } : {}),
    home: "/Users/me",
    now: () => t.now,
  });
  const open = opts.open ?? new Set<string>();
  const trackerCwd = opts.trackerCwd ?? new Map<string, string>();
  const chatDir = join(dir, "data");
  const c = new Control({
    cfg,
    save: () => {},
    hostName: cfg.hostName,
    now: () => t.now,
    idleMs: () => 999_999,
    confirm: async () => "deny",
    audit,
    hook: { state: () => ({ installed: false }), install: () => null, uninstall: () => null },
    chats: ({ approvals, emit }) => new Chats({ drivers: fakeDrivers((l) => log.push(l)), approvals, dir: chatDir, emit }),
    projects: () => projects.filter((p) => !(opts.hidden ?? []).includes(p.path)),
    bins: () => ({ installed: true }),
    models,
    history,
    tracker: { cwdOf: (k) => trackerCwd.get(k), isOpen: (k) => open.has(k) },
  });
  stops.push(() => c.stop());
  const key = () => d.control!.key;
  const req = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const url = new URL(`http://192.168.1.5:47615${path}`);
    const p = path.split("?")[0]!;
    const env = seal(key(), "req", method, p, method === "GET" ? {} : (body ?? {}), t.now);
    const init: RequestInit =
      method === "GET" ? { method, headers: { "x-tp-env": Buffer.from(JSON.stringify(env)).toString("base64url") } } : { method, body: JSON.stringify(env) };
    const r = (await c.handle(new Request(url, init), url, d))!;
    const j = (await r.json()) as any;
    if (j && typeof j === "object" && "c" in j && "n" in j) return { status: r.status, body: open_(key(), method, p, j, t.now) };
    return { status: r.status, body: j };
  };
  const adopt = (body: Record<string, unknown>) => req("POST", "/v1/control/sessions/adopt", { mode: "ask", text: "接着来", clientMsgId: `m-${Math.random()}`, ...body });
  return { c, d, projA, projB, projects, req, adopt, log, audit, fetched, history, chatDir, t };
}
const open_ = (key: string, method: string, p: string, j: Envelope, now: number) => open(key, "res", method, p, j, now);

async function until(fn: () => boolean, ms = 1000) {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await sleep(5);
  return fn();
}

const iso = (t: number) => new Date(t).toISOString();

describe("项目按工具分", () => {
  test("listProjects：记下每个目录用过的工具，手动加的标 manual，按工具过滤时手动加的两边都列", () => {
    const list = listProjects({
      recent: [
        { cwd: "/w/a", at: iso(T0), tool: "claude" },
        { cwd: "/w/a", at: iso(T0 - 1000), tool: "codex" },
        { cwd: "/w/b", at: iso(T0 - 2000), tool: "codex" },
        { cwd: "/w/c", at: iso(T0 - 3000) }, // 老记录不知道工具
      ],
      extra: ["/w/m", "/w/b"],
      hidden: [],
      exists: () => true,
    });
    const by = (n: string) => list.find((p) => p.name === n)!;
    expect(by("a").tools).toEqual(["claude", "codex"]);
    expect(by("b").tools).toEqual(["codex"]);
    expect(by("b").manual).toBe(true);
    expect(by("c").tools).toEqual([]);
    expect(by("m")).toMatchObject({ tools: [], manual: true });
    expect(by("a").manual).toBeUndefined();
    expect(projectsOfTool(list, "claude").map((p) => p.name)).toEqual(["a", "b", "m"]);
    expect(projectsOfTool(list, "codex").map((p) => p.name)).toEqual(["a", "b", "m"]);
    expect(projectsOfTool(list, "claude").map((p) => p.name)).not.toContain("c");
  });

  test("projectsFor：合并历史、落盘记录、追踪器；历史里 30 天以前的不算；RecentDirs 按目录 + 工具分开记", () => {
    const store = new RecentDirs(join(dir, "recent.json"), () => T0);
    const list = projectsFor({
      enabled: true,
      store,
      current: [{ cwd: "/w/live", at: iso(T0 - 60_000), tool: "codex" }],
      history: [
        { cwd: "/w/old", at: iso(T0 - 40 * 86400e3), tool: "claude" },
        { cwd: "/w/h", at: iso(T0 - 86400e3), tool: "claude" },
        { cwd: "/w/live", at: iso(T0 - 2 * 86400e3), tool: "claude" },
      ],
      extra: [],
      hidden: [],
      exists: () => true,
      now: T0,
    });
    expect(list.map((p) => p.name)).toEqual(["live", "h"]);
    expect(list[0]!.tools).toEqual(["claude", "codex"]);
    expect(list[0]!.lastUsedAt).toBe(iso(T0 - 60_000));
    // 只记追踪器那一路（历史本来就在各家目录里），带上工具
    expect(store.list()).toEqual([{ cwd: "/w/live", at: iso(T0 - 60_000), tool: "codex" }]);
    store.note([{ cwd: "/w/live", at: iso(T0 - 30_000), tool: "claude" }]);
    expect(store.list().length).toBe(2);
    expect(new RecentDirs(join(dir, "recent.json"), () => T0).list().map((x) => x.tool).sort()).toEqual(["claude", "codex"]);
  });

  test("接口：?tool= 只列这个工具用过的 + 手动加的，不带 tool 照旧全部；tool 不对 400；不给路径", async () => {
    const h = make();
    const all = await h.req("GET", "/v1/control/projects");
    expect(all.body.projects.map((p: any) => p.name)).toEqual(["proj-a", "proj-b"]);
    const cl = await h.req("GET", "/v1/control/projects?tool=claude");
    // proj-b 是手动加的，两边都列
    expect(cl.body.projects).toEqual([
      { id: projectId(h.projA), name: "proj-a", tools: ["claude"] },
      { id: projectId(h.projB), name: "proj-b", tools: ["codex"], manual: true },
    ]);
    const cx = await h.req("GET", "/v1/control/projects?tool=codex");
    expect(cx.body.projects.map((p: any) => p.name)).toEqual(["proj-b"]);
    expect((await h.req("GET", "/v1/control/projects?tool=gemini")).status).toBe(400);
    expect(JSON.stringify(cl.body)).not.toContain(dir);
  });

  test("大量历史会话时算清单够快（缓存命中 < 20ms）", () => {
    const store = new RecentDirs(join(dir, "recent.json"), () => T0);
    const history = Array.from({ length: 3000 }, (_, i) => ({ cwd: `/w/p${i % 40}`, at: iso(T0 - i * 60_000), tool: (i % 2 ? "claude" : "codex") as Tool }));
    projectsFor({ enabled: true, store, current: [], history, extra: [], hidden: [], exists: () => true, now: T0 });
    const t = performance.now();
    const list = projectsFor({ enabled: true, store, current: [], history, extra: [], hidden: [], exists: () => true, now: T0 });
    expect(performance.now() - t).toBeLessThan(20);
    expect(list.length).toBe(40);
  });
});

describe("历史会话缓存", () => {
  test("第一次给空的、后台扫；60 秒内不重扫；过期先给旧的再后台扫；扫失败留着上次的", async () => {
    let now = T0;
    let calls = 0;
    let fail = false;
    const h = new History({
      now: () => now,
      list: {
        claude: async () => {
          calls++;
          if (fail) throw new Error("坏了");
          return [{ tool: "claude", id: `s${calls}`, cwd: "/w/a", updatedAt: T0, title: "t" }];
        },
      },
    });
    expect(h.sessions("claude")).toEqual([]);
    await h.refresh("claude");
    expect(h.sessions("claude").map((s) => s.id)).toEqual(["s1"]);
    now += 30_000;
    h.sessions("claude");
    await h.refresh("claude"); // 没在扫：refresh 会再扫一次，这里只看 sessions() 自己不触发
    expect(calls).toBe(2);
    now += 30_000;
    expect(h.sessions("claude").map((s) => s.id)).toEqual(["s2"]); // 没过期：不触发
    expect(calls).toBe(2);
    now += 61_000;
    fail = true;
    expect(h.sessions("claude").map((s) => s.id)).toEqual(["s2"]); // 过期：先给旧的
    await until(() => calls === 3);
    await sleep(5);
    expect(h.sessions("claude").map((s) => s.id)).toEqual(["s2"]); // 扫失败留着上次的
    // 缓存命中很快
    const t = performance.now();
    for (let i = 0; i < 100; i++) h.sessions();
    expect(performance.now() - t).toBeLessThan(20);
  });

  test("codexSession：子代理、临时会话不算；秒换成毫秒；标题用第一条消息", () => {
    expect(codexSession({ id: "x", cwd: "/w", updatedAt: 100, preview: "你好" })).toEqual({ tool: "codex", id: "x", cwd: "/w", updatedAt: 100_000, title: "你好" });
    expect(codexSession({ id: "x", cwd: "/w", updatedAt: 1, ephemeral: true })).toBeNull();
    expect(codexSession({ id: "x", cwd: "/w", updatedAt: 1, parentThreadId: "p" })).toBeNull();
    expect(codexSession({ id: "x", updatedAt: 1 })).toBeNull();
  });
});

describe("上文转换", () => {
  test("Claude：用户消息、AI 文字、工具一行摘要；命令回显和工具结果不算", () => {
    const items = claudePreface([
      { type: "user", message: { content: "帮我看看 a.ts" } },
      { type: "user", message: { content: "<command-name>/clear</command-name>" } },
      { type: "assistant", message: { content: [{ type: "thinking", thinking: "嗯" }, { type: "text", text: "好的" }, { type: "tool_use", id: "1", name: "Read", input: { file_path: "/Users/me/x/src/a.ts" } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "文件内容" }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "看完了" }] } },
    ]);
    expect(items).toEqual([
      { role: "user", text: "帮我看看 a.ts" },
      { role: "assistant", text: "好的" },
      { role: "activity", text: "读了 src/a.ts", kind: "read", status: "ok" },
      { role: "assistant", text: "看完了" },
    ]);
  });

  test("Codex：userMessage、agentMessage、命令和改文件", () => {
    const items = codexPreface([
      {
        items: [
          { type: "userMessage", content: [{ type: "text", text: "列一下目录" }] },
          { type: "reasoning", summary: [] },
          { type: "commandExecution", id: "c1", command: "ls -la", status: "completed", exitCode: 0 },
          { type: "commandExecution", id: "c2", command: "false", status: "failed", exitCode: 1 },
          { type: "agentMessage", text: "列好了" },
        ],
      },
    ]);
    expect(items.map((i) => [i.role, i.text, i.status])).toEqual([
      ["user", "列一下目录", undefined],
      ["activity", "跑了 ls -la", "ok"],
      ["activity", "跑了 false", "error"],
      ["assistant", "列好了", undefined],
    ]);
  });

  test("History.preface 最多 60 条（留最近的）；读出错给空的", async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ role: "user" as const, text: `第${i}句` }));
    const h = new History({ list: {}, read: { claude: async () => many, codex: async () => Promise.reject(new Error("x")) } });
    const got = await h.preface("claude", "id", "/w");
    expect(got.length).toBe(PREFACE_MAX);
    expect(got[0]!.text).toBe("第20句");
    expect(await h.preface("codex", "id", "/w")).toEqual([]);
  });
});

describe("模型和强度", () => {
  test("claudeList：设置里的模型（带 [1m] 后缀也认）是默认；强度按 SDK 给的；拿不到就是那一套默认", () => {
    const l = claudeList(
      [
        { value: "default", displayName: "D", description: "", supportsEffort: true, supportedEffortLevels: ["low", "high"] },
        { value: "opus", displayName: "O", description: "" },
        { value: "old", displayName: "Old", description: "", supportsEffort: false },
        { value: "--bad id", displayName: "坏", description: "" },
      ] as any,
      { model: "opus[1m]", effortLevel: "xhigh" },
    );
    expect(l.models.map((m) => m.id)).toEqual(["default", "opus", "old"]);
    expect(l.models[1]).toEqual({ id: "opus", name: "O", description: "", efforts: ["low", "medium", "high", "xhigh", "max"], isDefault: true, defaultEffort: "xhigh" });
    expect(l.models[2]!.efforts).toEqual([]);
    expect(l.default).toEqual({ model: "opus", effort: "xhigh" });
    // 设置里没写：default 那项代表跟电脑上一样
    expect(claudeList([{ value: "default", displayName: "D", description: "" }] as any, {}).default).toEqual({ model: "default" });
  });

  test("codexList：config 里的模型是默认，强度来自 supportedReasoningEfforts；隐藏的不列", () => {
    expect(CODEX_MODELS.default).toEqual({ model: "gpt-b", effort: "medium" });
    expect(CODEX_MODELS.models.map((m) => [m.id, m.efforts, m.isDefault ?? false])).toEqual([
      ["gpt-a", ["low", "high"], false],
      ["gpt-b", ["medium"], true],
    ]);
    const l = codexList({ data: [{ model: "h", hidden: true }, { model: "v", isDefault: true, supportedReasoningEfforts: [] }] }, {});
    expect(l.models.map((m) => m.id)).toEqual(["v"]);
    expect(l.default).toEqual({ model: "v" });
  });

  test("Models：缓存 10 分钟；失败回空清单和人话", async () => {
    let now = T0;
    let n = 0;
    const m = new Models({ now: () => now, fetch: { claude: async () => (n++, CLAUDE_MODELS), codex: async () => Promise.reject(new Error("spawn codex ENOENT")) } });
    await m.get("claude");
    await m.get("claude");
    expect(n).toBe(1);
    now += 11 * 60_000;
    await m.get("claude");
    expect(n).toBe(2);
    const bad = await m.get("codex");
    expect(bad.models).toEqual([]);
    expect(bad.default).toBeNull();
    expect(bad.error).toBeTruthy();
  });

  test("接口：models?tool= 给清单和默认；tool 不对 400", async () => {
    const h = make();
    const r = await h.req("GET", "/v1/control/models?tool=claude");
    expect(r.status).toBe(200);
    expect(r.body.default).toEqual({ model: "opus", effort: "high" });
    expect(r.body.models.find((x: any) => x.id === "haiku").efforts).toEqual(["low", "high"]);
    const cx = await h.req("GET", "/v1/control/models?tool=codex");
    expect(cx.body.default).toEqual({ model: "gpt-b", effort: "medium" });
    expect((await h.req("GET", "/v1/control/models")).status).toBe(400);
  });

  test("发起：不传就不往驱动里传；传白名单里的生效；非法模型 / 强度 400 且不起进程", async () => {
    const h = make();
    const base = { tool: "claude", projectId: projectId(h.projA), mode: "ask", text: "你好" };
    const a = await h.req("POST", "/v1/control/sessions", { ...base, clientMsgId: "1" });
    expect(a.status).toBe(200);
    expect(a.body.session.model).toBeUndefined();
    expect(a.body.session.origin).toBe("phone");
    expect(h.log.some((l) => l.startsWith("opts "))).toBe(false);

    for (const bad of [{ model: "gpt-a" }, { model: "--dangerously-skip-permissions" }, { model: 3 }, { effort: "ultra" }, { model: "haiku", effort: "max" }]) {
      const r = await h.req("POST", "/v1/control/sessions", { ...base, clientMsgId: `b-${Math.random()}`, ...bad });
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("badRequest");
    }
    expect(h.log.filter((l) => l.startsWith("open ")).length).toBe(1);

    const b = await h.req("POST", "/v1/control/sessions", { ...base, clientMsgId: "2", model: "haiku", effort: "high" });
    expect(b.status).toBe(200);
    expect(b.body.session).toMatchObject({ model: "haiku", effort: "high" });
    expect(h.log).toContain("opts claude fork=0 model=haiku effort=high");
    // 只传强度：按会话当前的模型（haiku）校验
    const k = b.body.session.key;
    await until(() => h.log.filter((l) => l.startsWith("send claude")).length === 2);
    const bad = await h.req("POST", `/v1/control/sessions/${encodeURIComponent(k)}/messages`, { text: "再来", clientMsgId: "3", effort: "max" });
    expect(bad.status).toBe(400);
    const ok = await h.req("POST", `/v1/control/sessions/${encodeURIComponent(k)}/messages`, { text: "再来", clientMsgId: "4", model: "opus", effort: "max" });
    expect(ok.status).toBe(200);
    await until(() => h.log.some((l) => l.startsWith("configure")));
    expect(h.log).toContain("configure claude opus max");
    const list = await h.req("GET", "/v1/control/sessions");
    expect(list.body.sessions.find((s: any) => s.key === k)).toMatchObject({ model: "opus", effort: "max" });
    // 不传：保持当前的，不再 configure
    await h.req("POST", `/v1/control/sessions/${encodeURIComponent(k)}/messages`, { text: "三", clientMsgId: "5" });
    await until(() => h.log.filter((l) => l === "send claude 三").length === 1);
    expect(h.log.filter((l) => l.startsWith("configure")).length).toBe(1);
  });
});

describe("接着聊电脑上的会话", () => {
  const SID = "11111111-2222-3333-4444-555555555555";
  const hist = (cwd: string, tool: Tool = "claude", id = SID): HistSession => ({ tool, id, cwd, updatedAt: T0 - 3600e3, title: "电脑上问的第一句 /Users/me/secret/x.ts" });

  test("窗口关着：直接接原会话（原 key、resume、不 fork），上文 + 分隔线 + 手机这句；审计记 adopt", async () => {
    const preface = [
      { role: "user", text: "电脑上问的" },
      { role: "assistant", text: "电脑上答的" },
    ];
    const hh = make({ hist: [hist(join(dir, "proj-a"))], preface });
    const r = await hh.adopt({ key: `claude:${SID}` });
    expect(r.status).toBe(200);
    expect(r.body.session).toMatchObject({ key: `claude:${SID}`, origin: "pc", title: "电脑上问的第一句 /Users/me/secret/x.ts" });
    expect(r.body.session.forked).toBeUndefined();
    expect(hh.log).toContain(`open claude ask ${SID}`);
    expect(hh.log.some((l) => l.startsWith("opts ") && l.includes("fork=1"))).toBe(false);
    await until(() => hh.log.includes("send claude 接着来"));
    const items = await hh.req("GET", `/v1/control/sessions/${encodeURIComponent(`claude:${SID}`)}/messages`);
    expect(items.body.items.map((i: any) => [i.role, i.text])).toEqual([
      ["user", "电脑上问的"],
      ["assistant", "电脑上答的"],
      ["system", PC_DIVIDER],
      ["user", "接着来"],
      ["assistant", "收到：接着来"],
    ]);
    expect(hh.audit.recent(5).map((l) => l.action)).toContain("adopt");
  });

  test("第四版：追踪器说窗口开着也不拦，fork:false 照办接原会话；fork:true 照旧分一份", async () => {
    const projA = join(dir, "proj-a");
    const h = make({ hist: [hist(projA), hist(projA, "claude", "22222222-2222-3333-4444-555555555555")], open: new Set([`claude:${SID}`]) });
    const r = await h.adopt({ key: `claude:${SID}` });
    expect(r.status).toBe(200);
    expect(r.body.session.key).toBe(`claude:${SID}`);
    expect(h.log).toContain(`open claude ask ${SID}`);
    const f = await h.adopt({ key: "claude:22222222-2222-3333-4444-555555555555", fork: true });
    expect(f.status).toBe(200);
    expect(f.body.session.key).not.toBe("claude:22222222-2222-3333-4444-555555555555");
    expect(f.body.session.key.startsWith("claude:fake-")).toBe(true);
    expect(f.body.session).toMatchObject({ origin: "pc", forked: true });
    expect(f.body.session.client).toBeUndefined();
    expect(h.log).toContain(`opts claude fork=1 model=- effort=-`);
  });

  test("已经被手机接管着（Claude，进程留着）：不重复建，这次的话当普通消息发进去；同一个 clientMsgId 不重发；model 生效；fork 也一样", async () => {
    const projA = join(dir, "proj-a");
    const h = make({ trackerCwd: new Map([[`claude:${SID}`, projA]]) });
    const a = await h.adopt({ key: `claude:${SID}`, clientMsgId: "first" });
    expect(a.status).toBe(200);
    await until(() => h.log.includes("send claude 接着来"));
    const b = await h.adopt({ key: `claude:${SID}`, text: "又一句", clientMsgId: "second", model: "opus", effort: "high" });
    expect(b.status).toBe(200);
    expect(b.body.session.key).toBe(a.body.session.key);
    expect(b.body.session).toMatchObject({ model: "opus", effort: "high" });
    await until(() => h.log.includes("send claude 又一句"));
    expect(h.log).toContain("configure claude opus high");
    // 重发同一个 clientMsgId（手机没收到回复又发一次）：不再发
    expect((await h.adopt({ key: `claude:${SID}`, text: "又一句", clientMsgId: "second" })).status).toBe(200);
    expect((await h.adopt({ key: `claude:${SID}`, clientMsgId: "first" })).status).toBe(200);
    // fork 也当普通消息发进已有的会话
    const f = await h.adopt({ key: `claude:${SID}`, text: "第三句", clientMsgId: "third", fork: true });
    expect(f.body.session.key).toBe(a.body.session.key);
    await until(() => h.log.includes("send claude 第三句"));
    await sleep(20);
    expect(h.log.filter((l) => l.startsWith("open ")).length).toBe(1);
    expect(h.log.filter((l) => l.startsWith("send claude ")).length).toBe(3);
    expect(h.log.filter((l) => l === "send claude 又一句").length).toBe(1);
    expect(h.audit.recent(20).filter((l) => l.action === "adopt").length).toBe(1);
    expect(h.audit.recent(20).filter((l) => l.action === "message").length).toBe(2);
    // 非法模型照样 400，不发
    const bad = await h.adopt({ key: `claude:${SID}`, text: "坏的", clientMsgId: "bad", model: "gpt-a" });
    expect(bad.status).toBe(400);
  });

  test("已被接管的会话所在项目被隐藏了：再 adopt 回 404，不发", async () => {
    const projA = join(dir, "proj-a");
    const hidden: string[] = [];
    const h = make({ trackerCwd: new Map([[`codex:${SID}`, projA]]), hidden });
    expect((await h.adopt({ key: `codex:${SID}` })).status).toBe(200);
    hidden.push(projA);
    const r = await h.adopt({ key: `codex:${SID}`, text: "隐藏后", clientMsgId: "h2" });
    expect(r.status).toBe(404);
    await sleep(20);
    expect(h.log).not.toContain("send codex 隐藏后");
  });

  test("隐藏的项目、找不到的会话、不在清单里的目录 → 404；key 不对 400", async () => {
    const projA = join(dir, "proj-a");
    const hidden = make({ hist: [hist(projA)], hidden: [projA] });
    expect((await hidden.adopt({ key: `claude:${SID}` })).status).toBe(404);
    const h = make({ hist: [hist(join(dir, "elsewhere"))] });
    expect((await h.adopt({ key: `claude:${SID}` })).status).toBe(404);
    expect((await h.adopt({ key: "claude:nope" })).status).toBe(404);
    for (const key of ["gemini:x", "claude:", "claude:../../etc", 5]) expect((await h.adopt({ key })).status).toBe(400);
    expect((await h.adopt({ key: `claude:${SID}`, fork: "yes" })).status).toBe(400);
    expect(h.log).toEqual([]);
  });

  test("删除手机这边的对话只删手机的记录，不碰电脑上的原会话文件", async () => {
    const projA = join(dir, "proj-a");
    // 假装是电脑上的原会话文件
    const original = join(dir, "claude-home", "projects", "x", `${SID}.jsonl`);
    mkdirSync(join(original, ".."), { recursive: true });
    writeFileSync(original, '{"type":"user"}\n');
    const h = make({ hist: [hist(projA)] });
    const r = await h.adopt({ key: `claude:${SID}` });
    expect(r.status).toBe(200);
    await until(() => h.log.includes("send claude 接着来"));
    const chatFile = join(h.chatDir, "control-chats", `claude_${SID}.jsonl`);
    expect(await until(() => existsSync(chatFile))).toBe(true);
    const del = await h.req("DELETE", `/v1/control/sessions/${encodeURIComponent(`claude:${SID}`)}`);
    expect(del.status).toBe(200);
    expect(existsSync(chatFile)).toBe(false);
    expect(readFileSync(original, "utf8")).toBe('{"type":"user"}\n');
  });

  test("history?tool=&projectId=：这个项目最近 20 个，标题去路径、最多 40 字，带 open；手机接管着的不列", async () => {
    const projA = join(dir, "proj-a");
    const many: HistSession[] = Array.from({ length: 25 }, (_, i) => ({ tool: "claude", id: `id-${i}`, cwd: projA, updatedAt: T0 - i * 1000, title: `第${i}个 ${"很长".repeat(30)}` }));
    many.push({ tool: "claude", id: "other-dir", cwd: join(dir, "proj-b"), updatedAt: T0, title: "x" });
    many.push({ tool: "codex", id: "cx", cwd: projA, updatedAt: T0, title: "codex 的" });
    many.push(hist(projA));
    const h = make({ hist: many, open: new Set(["claude:id-1"]) });
    const r = await h.req("GET", `/v1/control/history?tool=claude&projectId=${projectId(projA)}`);
    expect(r.status).toBe(200);
    expect(r.body.sessions.length).toBe(20);
    expect(r.body.sessions[0]).toEqual({ key: "claude:id-0", title: [...`第0个 ${"很长".repeat(30)}`].slice(0, 40).join(""), updatedAt: iso(T0), open: false });
    expect(r.body.sessions[1].open).toBe(true);
    expect(r.body.sessions.some((s: any) => s.key === "claude:other-dir" || s.key === "codex:cx")).toBe(false);
    // 接管之后不再列
    await h.adopt({ key: "claude:id-0" });
    const after = await h.req("GET", `/v1/control/history?tool=claude&projectId=${projectId(projA)}`);
    expect(after.body.sessions.some((s: any) => s.key === "claude:id-0")).toBe(false);
    const titled = (await h.req("GET", `/v1/control/history?tool=claude&projectId=${projectId(projA)}`)).body.sessions;
    expect(JSON.stringify(titled)).not.toContain("/Users/me");
    expect((await h.req("GET", `/v1/control/history?tool=claude&projectId=nope`)).status).toBe(404);
    expect((await h.req("GET", `/v1/control/history?projectId=${projectId(projA)}`)).status).toBe(400);
  });
});

describe("会话追踪器", () => {
  function tracker() {
    const t = new SessionTracker({ level: () => "project" });
    const add = (key: string, f: Partial<Sess> & Record<string, unknown>) => {
      const s = new Sess(key, key.split(":")[0] as Tool);
      Object.assign(s, { lastT: Date.now() - 1000, cwd: "/w/a", ...f });
      (t as any).sessions.set(key, s);
      return s;
    };
    return { t, add };
  }

  test("isOpen：没退场且 30 分钟内有动静算开着；无界面的一次性会话空闲了算关着", () => {
    const { t, add } = tracker();
    add("claude:a", { state: "idle", entry: "cli" });
    add("claude:b", { state: "idle", entry: "sdk" });
    add("claude:c", { state: "working", entry: "sdk" });
    add("codex:d", { state: "idle", entry: "exec" });
    add("claude:e", { state: "idle", entry: "cli", lastT: Date.now() - 31 * 60_000 });
    expect(t.isOpen("claude:a")).toBe(true);
    expect(t.isOpen("claude:b")).toBe(false);
    expect(t.isOpen("claude:c")).toBe(true);
    expect(t.isOpen("codex:d")).toBe(false);
    expect(t.isOpen("claude:e")).toBe(false);
    expect(t.isOpen("claude:none")).toBe(false);
    expect(t.cwdOf("claude:a")).toBe("/w/a");
  });

  test("托管的会话不在会话列表、详情、事件里重复出现", () => {
    const { t, add } = tracker();
    const managed = add("claude:m", { state: "idle", entry: "sdk" });
    add("claude:x", { state: "idle", entry: "cli" });
    t.hideKeys((k) => k === "claude:m");
    expect(t.state().sessions.map((s) => s.key)).toEqual(["claude:x"]);
    expect(t.detail("claude:m")).toBeNull();
    expect(t.detail("claude:x")).not.toBeNull();
    (t as any).emit("progress", managed, { t: Date.now() });
    (t as any).emit("progress", (t as any).sessions.get("claude:x"), { t: Date.now() });
    expect(t.eventsSince(0)!.map((e) => e.key)).toEqual(["claude:x"]);
    // 判断出错就照常出现
    t.hideKeys(() => {
      throw new Error("x");
    });
    expect(t.state().sessions.length).toBe(2);
  });
});

describe("电脑会话最近的对话（只读）", () => {
  const SID = "aaaaaaaa-2222-3333-4444-555555555555";
  const hist = (cwd: string, tool: Tool = "claude", id = SID): HistSession => ({ tool, id, cwd, updatedAt: T0 - 3600e3, title: "第一句" });
  /** n 条假对话：用户、AI 轮流 */
  const convo = (n: number): HistItem[] => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `第${i + 1}条`, atMs: T0 + i * 1000 }) as HistItem);
  const path = (key: string, q = "") => `/v1/control/history/${encodeURIComponent(key)}/items${q}`;

  test("默认最近 40 条，带 total / more；before 往前翻到头 more=false；limit 最多 100", async () => {
    let reads = 0;
    const h = make({ hist: [hist(join(dir, "proj-a"))], transcript: async () => (reads++, convo(130)), version: async () => "v1" });
    const r = await h.req("GET", path(`claude:${SID}`));
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBe(ITEMS_PAGE);
    expect(r.body.total).toBe(130);
    expect(r.body.more).toBe(true);
    expect(r.body.items[0]).toMatchObject({ n: 91, role: "user", text: "第91条", at: new Date(T0 + 90_000).toISOString() });
    expect(r.body.items.at(-1).n).toBe(130);
    const p2 = await h.req("GET", path(`claude:${SID}`, `?before=91&limit=80`));
    expect(p2.body.items.map((i: any) => i.n)).toEqual(Array.from({ length: 80 }, (_, i) => 11 + i));
    expect(p2.body.more).toBe(true);
    const p3 = await h.req("GET", path(`claude:${SID}`, `?before=11&limit=500`));
    expect(p3.body.items.map((i: any) => i.n)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(p3.body.more).toBe(false);
    const big = await h.req("GET", path(`claude:${SID}`, `?limit=500`));
    expect(big.body.items.length).toBe(100);
    // 版本没变：只解析了一遍
    expect(reads).toBe(1);
    expect((await h.req("GET", path(`claude:${SID}`, "?limit=0"))).status).toBe(400);
    expect((await h.req("GET", path(`claude:${SID}`, "?before=x"))).status).toBe(400);
  });

  test("缓存以文件版本为键：版本变了重新读；版本一样过了 60 秒也重新读；同时来的请求只读一遍", async () => {
    let reads = 0;
    let ver = "v1";
    let n = 3;
    const h = make({ hist: [hist(join(dir, "proj-a"))], transcript: async () => (reads++, await sleep(20), convo(n)), version: async () => ver });
    const [a, b] = await Promise.all([h.req("GET", path(`claude:${SID}`)), h.req("GET", path(`claude:${SID}`))]);
    expect(a.body.total).toBe(3);
    expect(b.body.total).toBe(3);
    expect(reads).toBe(1);
    n = 5;
    expect((await h.req("GET", path(`claude:${SID}`))).body.total).toBe(3); // 文件没变：用缓存
    ver = "v2"; // 会话还在跑，文件变了
    expect((await h.req("GET", path(`claude:${SID}`))).body.total).toBe(5);
    expect(reads).toBe(2);
    n = 6;
    h.t.now += 61_000;
    expect((await h.req("GET", path(`claude:${SID}`))).body.total).toBe(6);
    expect(reads).toBe(3);
  });

  test("会话不存在 / 项目被隐藏 / key 不对 → 404 / 400；读出错 502 不带路径；追踪器里的会话也能看", async () => {
    const projA = join(dir, "proj-a");
    const h = make({ hist: [hist(projA)], transcript: async () => convo(2) });
    expect((await h.req("GET", path(`claude:bbbbbbbb-2222-3333-4444-555555555555`))).status).toBe(404);
    expect((await h.req("GET", path(`gemini:${SID}`))).status).toBe(400);
    expect((await h.req("GET", path(`claude:../../etc`))).status).toBe(400);
    const hidden = make({ hist: [hist(projA)], hidden: [projA], transcript: async () => convo(2) });
    const r = await hidden.req("GET", path(`claude:${SID}`));
    expect(r.status).toBe(404);
    // 追踪器里有、历史里还没有
    const tr = make({ trackerCwd: new Map([[`codex:${SID}`, projA]]), transcript: async () => convo(2) });
    expect((await tr.req("GET", path(`codex:${SID}`))).body.total).toBe(2);
    const broken = make({ hist: [hist(projA)], transcript: async () => Promise.reject(new Error(`读 ${projA} 坏了`)) });
    const e = await broken.req("GET", path(`claude:${SID}`));
    expect(e.status).toBe(502);
    expect(JSON.stringify(e.body)).not.toContain(dir);
    // 小助手没有这个能力
    const none = make({ hist: [hist(projA)] });
    expect((await none.req("GET", path(`claude:${SID}`))).status).toBe(404);
  });

  test("只给 full 的设备", async () => {
    const h = make({ hist: [hist(join(dir, "proj-a"))], transcript: async () => convo(2) });
    h.d.control!.scope = "approve";
    const r = await h.req("GET", path(`claude:${SID}`));
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("scopeTooLow");
  });

  test("Claude 转换：工具结果补状态和详情（退出码、diff、出错、拒绝），压缩摘要换成提示，子代理和 meta 不算", () => {
    const items = claudeItems(
      [
        { type: "user", message: { content: "跑一下测试" }, timestamp: "2026-11-27T01:00:00.000Z" },
        {
          type: "assistant",
          timestamp: "2026-11-27T01:00:01.000Z",
          message: {
            content: [
              { type: "text", text: "好的，**先跑**" },
              { type: "tool_use", id: "b1", name: "Bash", input: { command: "bun test" } },
              { type: "tool_use", id: "e1", name: "Edit", input: { file_path: "/w/p/src/a.ts", old_string: "a\n", new_string: "b\n" } },
              { type: "tool_use", id: "r1", name: "Read", input: { file_path: "/w/p/x.ts" } },
              { type: "tool_use", id: "d1", name: "Bash", input: { command: "rm -rf x" } },
            ],
          },
        },
        {
          type: "user",
          message: {
            content: [
              { type: "tool_result", tool_use_id: "b1", content: "Exit code 1\n2 fail /w/p/test/a.test.ts", is_error: true },
              { type: "tool_result", tool_use_id: "e1", content: "ok" },
              { type: "tool_result", tool_use_id: "r1", content: [{ type: "text", text: "内容 /Users/me/z" }] },
              { type: "tool_result", tool_use_id: "d1", content: "The user doesn't want to proceed with this tool use.", is_error: true },
            ],
          },
        },
        { type: "assistant", parent_tool_use_id: "x", message: { content: [{ type: "text", text: "子代理说的" }] } },
        { type: "user", is_meta: true, message: { content: "meta" } },
        { type: "user", isCompactSummary: true, message: { content: "This session is being continued..." } },
      ],
      { cwd: "/w/p", withDetail: true },
    );
    const got = numberItems(items, "/w/p", "/Users/me");
    expect(got.map((i) => [i.n, i.role, i.text, i.status])).toEqual([
      [1, "user", "跑一下测试", undefined],
      [2, "assistant", "好的，**先跑**", undefined],
      [3, "activity", "跑了 bun test", "error"],
      [4, "activity", "改了 src/a.ts", "ok"],
      [5, "activity", "读了 p/x.ts", "ok"],
      [6, "activity", "拒绝了：rm -rf x", "denied"],
      [7, "system", "前面的对话被压缩成了摘要", undefined],
    ]);
    expect(got[0]!.at).toBe("2026-11-27T01:00:00.000Z");
    expect(got[2]).toMatchObject({ detailKind: "output", exitCode: 1, detail: "2 fail test/a.test.ts" });
    expect(got[3]).toMatchObject({ detailKind: "diff" });
    expect(got[3]!.detail).toContain("+++ b/src/a.ts");
    expect(got[3]!.detail).toContain("-a\n+b");
    expect(got[4]).toMatchObject({ detailKind: "text", detail: "内容 ~/z" });
    expect(got[5]!.detail).toBeUndefined();
    // 上文仍是不带详情的那一套
    expect(claudePreface([{ type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Bash", input: { command: "ls" } }] } }])).toEqual([
      { role: "activity", text: "跑了 ls", kind: "shell", status: "ok" },
    ]);
  });

  test("Codex 转换：命令输出、退出码、耗时、diff；时间取 startedAtMs；超长命令输出留末尾", () => {
    const long = "x".repeat(20_000) + "END";
    const items = codexItems(
      [
        {
          items: [
            { type: "userMessage", content: [{ type: "text", text: "看看" }], startedAtMs: T0 },
            { type: "commandExecution", id: "c1", command: "ls", status: "completed", exitCode: 0, durationMs: 12, aggregatedOutput: "a\nb\n" },
            { type: "commandExecution", id: "c2", command: "cat big", status: "completed", exitCode: 0, aggregatedOutput: long },
            { type: "fileChange", id: "f1", status: "completed", changes: [{ path: "/w/p/a.ts", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-a\n+b" }] },
            { type: "agentMessage", text: "好了", startedAtMs: T0 + 5000 },
          ],
        },
      ],
      { cwd: "/w/p", withDetail: true },
    );
    const got = numberItems(items, "/w/p", "/Users/me");
    expect(got.map((i) => [i.role, i.text])).toEqual([
      ["user", "看看"],
      ["activity", "跑了 ls"],
      ["activity", "跑了 cat big"],
      ["activity", "改了 p/a.ts"],
      ["assistant", "好了"],
    ]);
    expect(got[1]).toMatchObject({ detail: "a\nb\n", detailKind: "output", exitCode: 0, durationMs: 12, at: new Date(T0).toISOString() });
    expect(got[2]!.detailTruncated).toBe(true);
    expect(got[2]!.detail!.endsWith("END")).toBe(true);
    expect(got[3]!.detailKind).toBe("diff");
    expect(got[4]!.at).toBe(new Date(T0 + 5000).toISOString());
    expect(codexPreface([{ items: [{ type: "commandExecution", command: "ls", status: "completed", exitCode: 0, aggregatedOutput: "a" }] }])).toEqual([
      { role: "activity", text: "跑了 ls", kind: "shell", status: "ok" },
    ]);
  });
});

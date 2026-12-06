// 会话管理：会话表、聊天记录、并发上限、空闲关进程、重启恢复、批准接线。全部用假驱动和假定时器
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDriver, AgentEvent, AgentHandle, AgentModel } from "../src/control/agent";
import { Approvals } from "../src/control/approvals";
import { activityText, ChatError, Chats, findPickId, IDLE_CLOSE_MS, MAX_RUNNING, normalizeModelId } from "../src/control/chats";
import { Models, type ModelList } from "../src/control/models";
import type { Project } from "../src/control/projects";
import type { ApprovalOutcome, ChatItem, Tool } from "../src/types";

type OpenOpts = Parameters<AgentDriver["open"]>[0];
type AskInput = Parameters<OpenOpts["ask"]>[0];

class FakeHandle implements AgentHandle {
  sent: string[] = [];
  configured: AgentModel[] = [];
  closed = false;
  interrupts = 0;
  constructor(public opts: OpenOpts) {}
  configure(m: AgentModel) {
    this.configured.push({ ...m });
  }
  send(text: string) {
    this.sent.push(text);
  }
  async interrupt() {
    this.interrupts++;
  }
  close() {
    this.closed = true;
  }
  ev(e: AgentEvent) {
    this.opts.onEvent(e);
  }
  ask(a: AskInput = ASK): Promise<ApprovalOutcome> {
    return this.opts.ask(a);
  }
}

class FakeDriver implements AgentDriver {
  opens: FakeHandle[] = [];
  constructor(public tool: Tool) {}
  open(opts: OpenOpts): AgentHandle {
    const h = new FakeHandle(opts);
    this.opens.push(h);
    return h;
  }
  get last(): FakeHandle {
    return this.opens[this.opens.length - 1]!;
  }
}

const ASK: AskInput = { tool: "Bash", kind: "shell", title: "要运行命令", detail: "ls", canAllowForSession: true };
const PROJECT: Project = { id: "p1", name: "demo", path: "/tmp/demo", tools: ["claude"] };

interface FakeTimer {
  fn: () => void;
  ms: number;
  cleared: boolean;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(
  opts: {
    dir?: string;
    drivers?: Partial<Record<Tool, AgentDriver>>;
    models?: Models;
    oldBin?: (tool: Tool) => { version: string; newer: string } | undefined;
    recentPcModel?: (tool: Tool) => string | undefined;
  } = {},
) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), "tp-chats-"));
  if (!opts.dir) dirs.push(dir);
  const claude = new FakeDriver("claude");
  const approvals = new Approvals();
  const events: any[] = [];
  const timers: FakeTimer[] = [];
  let clock = Date.parse("2026-11-26T10:00:00Z");
  const chats = new Chats({
    drivers: opts.drivers ?? { claude },
    approvals,
    dir,
    now: () => clock,
    emit: (e) => events.push(structuredClone(e)),
    ...(opts.models ? { models: opts.models } : {}),
    ...(opts.oldBin ? { oldBin: opts.oldBin } : {}),
    ...(opts.recentPcModel ? { recentPcModel: opts.recentPcModel } : {}),
    setTimer: ((fn: () => void, ms: number) => {
      const t: FakeTimer = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    }) as unknown as typeof setTimeout,
    clearTimer: ((t: FakeTimer | undefined) => {
      if (t) t.cleared = true;
    }) as unknown as typeof clearTimeout,
  });
  /** 触发所有还没清掉、时长为 ms 的定时器 */
  const fire = (ms: number) => {
    for (const t of timers.filter((x) => x.ms === ms && !x.cleared)) {
      t.cleared = true;
      t.fn();
    }
  };
  const tick = (ms: number) => (clock += ms);
  return { dir, chats, claude, approvals, events, timers, fire, tick };
}

let msgSeq = 0;
async function startOne(env: ReturnType<typeof setup>, id = "s1", text = "你好，帮我看看这个项目", drv?: FakeDriver) {
  const d = drv ?? env.claude;
  const p = env.chats.start({ tool: d.tool, project: PROJECT, mode: "ask", text, clientMsgId: `c${++msgSeq}`, deviceId: "dev1" });
  const h = d.last;
  h.ev({ k: "session", id });
  const s = await p;
  return { s, h };
}

const texts = (items: ChatItem[]) => items.map((i) => `${i.role}:${i.text}`);

describe("start", () => {
  test("驱动收到第一句话，key 是 claude:<id>，第 1 条是 user，会话表 0600，标题取前 40 字", async () => {
    const env = setup();
    const long = "一二三四五六七八九十".repeat(5);
    const { s, h } = await startOne(env, "abc", long);
    expect(h.sent).toEqual([long]);
    expect(h.opts.cwd).toBe("/tmp/demo");
    expect(h.opts.mode).toBe("ask");
    expect(h.opts.resumeId).toBeUndefined();
    expect(s.key).toBe("claude:abc");
    expect(s.title).toBe(long.slice(0, 40));
    expect(s.project).toBe("demo");
    expect(s.running).toBe(true);
    const { items } = env.chats.items("claude:abc");
    expect(items[0]).toMatchObject({ n: 1, role: "user", text: long });
    expect(items[0]!.clientMsgId).toBeTruthy();
    const table = join(env.dir, "control-sessions.json");
    expect(statSync(table).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(readFileSync(table, "utf8"));
    expect(saved[0]).toMatchObject({ key: "claude:abc", tool: "claude", resumeId: "abc", cwd: "/tmp/demo", mode: "ask", deviceId: "dev1" });
    const chatFile = join(env.dir, "control-chats", "claude_abc.jsonl");
    expect(statSync(chatFile).mode & 0o777).toBe(0o600);
    expect(env.chats.has("claude:abc")).toBe(true);
    expect(env.chats.has("claude:nope")).toBe(false);
  });

  test("驱动 30 秒没给 session → 报错，句柄被关，表里没有残留", async () => {
    const env = setup();
    const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "hi", clientMsgId: "c", deviceId: "d" });
    const h = env.claude.last;
    env.fire(30_000);
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect(err.code).toBe("failed");
    expect(err.message).toContain("30 秒");
    expect(h.closed).toBe(true);
    expect(env.chats.list()).toEqual([]);
    // 超时之后才来的 session 不算数
    h.ev({ k: "session", id: "late" });
    expect(env.chats.list()).toEqual([]);
  });

  test("拿到 session 之前就要批准：先挂起，拿到 key 再登记", async () => {
    const env = setup();
    const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "hi", clientMsgId: "c", deviceId: "d" });
    const h = env.claude.last;
    const outcome = h.ask();
    expect(env.approvals.list()).toEqual([]);
    h.ev({ k: "session", id: "s9" });
    await p;
    const [a] = env.approvals.list();
    expect(a).toMatchObject({ sessionKey: "claude:s9", source: "managed", project: "demo" });
    env.approvals.decide(a!.id, "allow", "dev1");
    expect(await outcome).toEqual({ decision: "allow", by: "dev1" });
  });

  test("拿到 session 之前就 fatal：start 报错，挂起的批准按 withdrawn 收尾", async () => {
    const env = setup();
    const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "hi", clientMsgId: "c", deviceId: "d" });
    const h = env.claude.last;
    const outcome = h.ask();
    h.ev({ k: "fatal", reason: "没登录 Claude Code" });
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect(err.code).toBe("failed");
    expect(err.message).toContain("没登录 Claude Code");
    expect(await outcome).toEqual({ decision: "none", reason: "withdrawn" });
    expect(h.closed).toBe(true);
    expect(env.chats.list()).toEqual([]);
  });

  test("5 分钟内同一个 clientMsgId 的 start 返回同一个会话，不起第二个进程", async () => {
    const env = setup();
    const o = { tool: "claude" as const, project: PROJECT, mode: "ask" as const, text: "hi", clientMsgId: "same", deviceId: "d" };
    const p1 = env.chats.start(o);
    const p2 = env.chats.start(o); // 还在进行中
    expect(env.claude.opens.length).toBe(1);
    env.claude.last.ev({ k: "session", id: "s1" });
    const [a, b] = await Promise.all([p1, p2]);
    expect(a.key).toBe("claude:s1");
    expect(b.key).toBe("claude:s1");
    env.tick(60_000);
    expect((await env.chats.start(o)).key).toBe("claude:s1"); // 已完成
    expect(env.claude.opens.length).toBe(1);
    env.tick(5 * 60_000);
    const p3 = env.chats.start(o); // 过了 5 分钟算新的
    expect(env.claude.opens.length).toBe(2);
    env.claude.last.ev({ k: "session", id: "s2" });
    expect((await p3).key).toBe("claude:s2");
  });

  test("去重命中但会话已被 remove → 当成新的 start", async () => {
    const env = setup();
    const o = { tool: "claude" as const, project: PROJECT, mode: "ask" as const, text: "hi", clientMsgId: "rm", deviceId: "d" };
    const p1 = env.chats.start(o);
    env.claude.last.ev({ k: "session", id: "s1" });
    await p1;
    env.chats.remove("claude:s1");
    const p2 = env.chats.start(o);
    expect(env.claude.opens.length).toBe(2);
    env.claude.last.ev({ k: "session", id: "s2" });
    expect((await p2).key).toBe("claude:s2");
  });

  test("start 失败后同一个 clientMsgId 可以重试", async () => {
    const env = setup();
    const o = { tool: "claude" as const, project: PROJECT, mode: "ask" as const, text: "hi", clientMsgId: "r", deviceId: "d" };
    const p1 = env.chats.start(o);
    env.claude.last.ev({ k: "fatal", reason: "挂了" });
    await p1.catch(() => {});
    const p2 = env.chats.start(o);
    expect(env.claude.opens.length).toBe(2);
    env.claude.last.ev({ k: "session", id: "ok" });
    expect((await p2).key).toBe("claude:ok");
  });

  test("驱动没有 → ChatError badRequest，说明没装", async () => {
    const env = setup();
    const err = await env.chats
      .start({ tool: "codex", project: PROJECT, mode: "ask", text: "hi", clientMsgId: "c", deviceId: "d" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect(err.code).toBe("badRequest");
    expect(err.message).toContain("没装");
    expect(err.message).toContain("Codex");
  });
});

describe("驱动事件 → 聊天记录和 emit", () => {
  test("text、activity running→ok 同一个 n、turnEnd aborted / failed、fatal", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    const key = s.key;
    h.ev({ k: "text", text: "好的，我先看看" });
    h.ev({ k: "activity", kind: "read", summary: '{"file_path":"/Users/me/proj/src/a.ts"}', status: "running", id: "t1" });
    h.ev({ k: "activity", kind: "read", summary: '{"file_path":"/Users/me/proj/src/a.ts"}', status: "ok", id: "t1" });
    h.ev({ k: "activity", kind: "shell", summary: "bun test", status: "running", id: "t2" });
    h.ev({ k: "turnEnd", outcome: "aborted" });
    env.chats.send(key, "继续", "m2");
    h.ev({ k: "turnEnd", outcome: "failed", reason: "额度用完了" });
    env.chats.send(key, "再来", "m3");
    h.ev({ k: "fatal", reason: "Claude Code 意外退出了" });

    const { items } = env.chats.items(key);
    expect(texts(items)).toEqual([
      "user:你好，帮我看看这个项目",
      "assistant:好的，我先看看",
      "activity:读了 src/a.ts",
      "activity:跑了 bun test",
      "system:已停止",
      "user:继续",
      "system:出错了：额度用完了",
      "user:再来",
      "system:Claude Code 意外退出了",
    ]);
    expect(items[2]).toMatchObject({ n: 3, kind: "read", status: "ok" });
    // 一轮 aborted 时还在 running 的那条改成 error，用原来的 n 重新发
    expect(items[3]).toMatchObject({ n: 4, kind: "shell", status: "error" });
    const shellEmits = env.events.filter((e) => e.type === "chat" && e.item.kind === "shell");
    expect(shellEmits.map((e) => [e.item.n, e.item.status])).toEqual([
      [4, "running"],
      [4, "error"],
    ]);

    const actEmits = env.events.filter((e) => e.type === "chat" && e.item.role === "activity" && e.item.kind === "read");
    expect(actEmits.map((e) => [e.item.n, e.item.status, e.item.text])).toEqual([
      [3, "running", "正在读 src/a.ts"],
      [3, "ok", "读了 src/a.ts"],
    ]);
    // 状态定下来时追加一版（同一个 n），不整个重写；读的时候后写的为准
    const lines = readFileSync(join(env.dir, "control-chats", "claude_s1.jsonl"), "utf8").trim().split("\n");
    const ns = lines.map((l) => JSON.parse(l).n);
    expect([...new Set(ns)].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const lastOf = (n: number) => JSON.parse(lines.filter((l) => JSON.parse(l).n === n).at(-1)!);
    expect(lastOf(3).status).toBe("ok");
    expect(lastOf(4).status).toBe("error");
  });

  test("activity 文字：JSON 取字段、路径留两段、取不到用兜底、密钥遮掉、截到 120 字", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    const act = (kind: any, summary: string, status: any = "ok") => {
      const id = `x${Math.random()}`;
      h.ev({ k: "activity", kind, summary, status, id });
      const { items } = env.chats.items(s.key);
      return items[items.length - 1]!.text;
    };
    expect(act("edit", "/Users/me/proj/src/b.ts")).toBe("改了 src/b.ts");
    expect(act("search", '{"pattern":"TODO","path":"/x/y/z"}')).toBe("搜了 y/z");
    expect(act("web", '{"url":"https://example.com/a"}')).toBe("查了 https://example.com/a");
    expect(act("web", "天气", "running")).toBe("正在查 天气");
    expect(act("other", "github.create_issue")).toBe("用了 github.create_issue");
    expect(act("other", '{"foo":1}')).toBe("用了 操作");
    expect(act("read", "{}", "running")).toBe("正在用 读文件");
    expect(act("shell", "export API_KEY=sk-abcdefghijklmnop123")).not.toContain("abcdefghijklmnop");
    expect([...act("shell", "x".repeat(500))].length).toBeLessThanOrEqual(120);
  });

  test("emit 抛错不影响记录（新增和 activity 改写都一样）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tp-chats-"));
    dirs.push(dir);
    const claude = new FakeDriver("claude");
    const log = spyOn(console, "error").mockImplementation(() => {});
    const chats = new Chats({
      drivers: { claude },
      approvals: new Approvals(),
      dir,
      emit: () => {
        throw new Error("通知炸了");
      },
    });
    const p = chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "hi", clientMsgId: "c", deviceId: "d" });
    claude.last.ev({ k: "session", id: "e1" });
    await p;
    claude.last.ev({ k: "activity", kind: "shell", summary: "ls", status: "running", id: "t1" });
    claude.last.ev({ k: "activity", kind: "shell", summary: "ls", status: "ok", id: "t1" });
    expect(chats.items("claude:e1").items.map((i) => i.status ?? i.role)).toEqual(["user", "ok"]);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
    chats.stop();
  });

  test("assistant 回复原样存，不做遮蔽", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    const raw = "你的 token sk-abcdefghijklmnopqrstuv 已经配好\n第二行";
    h.ev({ k: "text", text: raw });
    expect(env.chats.items(s.key).items[1]!.text).toBe(raw);
  });

  test("running 的变化发了 chatState", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "turnEnd", outcome: "done" });
    env.chats.send(s.key, "再来", "m2");
    h.ev({ k: "fatal", reason: "挂了" });
    const states = env.events.filter((e) => e.type === "chatState").map((e) => [e.key, e.running]);
    expect(states).toEqual([
      ["claude:s1", true],
      ["claude:s1", false],
      ["claude:s1", true],
      ["claude:s1", false],
    ]);
    expect(env.chats.list()[0]!.running).toBe(false);
  });
});

describe("send", () => {
  test("一轮没结束时 send → 先记下、排队，turnEnd 后一条一条交给驱动；running 到全部跑完才变假", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    env.chats.send(s.key, "第二句", "m2");
    env.chats.send(s.key, "第三句", "m3");
    expect(h.sent).toEqual(["你好，帮我看看这个项目"]);
    // 用户马上能看到自己发的话
    expect(texts(env.chats.items(s.key).items).slice(1)).toEqual(["user:第二句", "user:第三句"]);
    h.ev({ k: "text", text: "答一" });
    h.ev({ k: "turnEnd", outcome: "done" });
    expect(h.sent).toEqual(["你好，帮我看看这个项目", "第二句"]);
    expect(env.chats.list()[0]!.running).toBe(true);
    h.ev({ k: "turnEnd", outcome: "done" });
    expect(h.sent).toEqual(["你好，帮我看看这个项目", "第二句", "第三句"]);
    expect(env.chats.list()[0]!.running).toBe(true);
    h.ev({ k: "turnEnd", outcome: "done" });
    expect(env.chats.list()[0]!.running).toBe(false);
    expect(env.claude.opens.length).toBe(1);
    expect(texts(env.chats.items(s.key).items)).toEqual([
      "user:你好，帮我看看这个项目",
      "user:第二句",
      "user:第三句",
      "assistant:答一",
    ]);
    const states = env.events.filter((e) => e.type === "chatState").map((e) => e.running);
    expect(states).toEqual([true, false]);
  });

  test("在跑时发两条、驱动只回一个 turnEnd：running 符合定义，不会卡住", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    env.chats.send(s.key, "二", "m2");
    env.chats.send(s.key, "三", "m3");
    h.ev({ k: "turnEnd", outcome: "done" });
    // 第二条在驱动手里，第三条还在队列：在跑
    expect(h.sent).toEqual(["你好，帮我看看这个项目", "二"]);
    expect(env.chats.list()[0]!.running).toBe(true);
    // 驱动把"二""三"合成一轮回了一个 turnEnd 也不会漂：此刻交出"三"，再一个 turnEnd 就停
    h.ev({ k: "turnEnd", outcome: "done" });
    h.ev({ k: "turnEnd", outcome: "done" });
    expect(env.chats.list()[0]!.running).toBe(false);
    // 多出来的 turnEnd 不会把计数弄成负的
    h.ev({ k: "turnEnd", outcome: "done" });
    env.chats.send(s.key, "四", "m4");
    expect(env.chats.list()[0]!.running).toBe(true);
    h.ev({ k: "turnEnd", outcome: "done" });
    expect(env.chats.list()[0]!.running).toBe(false);
  });

  test("aborted → 队列里没发的丢掉，记一条还有 N 条没发出", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    env.chats.send(s.key, "二", "m2");
    env.chats.send(s.key, "三", "m3");
    h.ev({ k: "turnEnd", outcome: "aborted" });
    expect(h.sent).toEqual(["你好，帮我看看这个项目"]);
    expect(env.chats.list()[0]!.running).toBe(false);
    expect(texts(env.chats.items(s.key).items).slice(-2)).toEqual(["system:已停止", "system:还有 2 条消息没有发出"]);
    // 队列为空时不记
    env.chats.send(s.key, "四", "m4");
    h.ev({ k: "turnEnd", outcome: "aborted" });
    expect(texts(env.chats.items(s.key).items).slice(-1)).toEqual(["system:已停止"]);
  });

  test("fatal → 队列丢掉并记还有 N 条没发出；再 send 时驱动只收到新的", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    env.chats.send(s.key, "二", "m2");
    env.chats.send(s.key, "三", "m3");
    h.ev({ k: "fatal", reason: "Claude Code 意外退出了" });
    expect(env.chats.list()[0]!.running).toBe(false);
    expect(env.claude.opens.length).toBe(1); // 不自动重起
    expect(texts(env.chats.items(s.key).items).slice(-2)).toEqual([
      "system:Claude Code 意外退出了",
      "system:还有 2 条消息没有发出",
    ]);
    env.chats.send(s.key, "四", "m4");
    const h2 = env.claude.last;
    expect(h2.opts.resumeId).toBe("s1");
    expect(h2.sent).toEqual(["四"]);
    h2.ev({ k: "turnEnd", outcome: "done" });
    expect(h2.sent).toEqual(["四"]);
    expect(env.chats.list()[0]!.running).toBe(false);
  });

  test("fatal 时队列为空就不记还有 N 条", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "fatal", reason: "挂了" });
    expect(texts(env.chats.items(s.key).items).slice(-1)).toEqual(["system:挂了"]);
  });

  test("驱动的 send 抛错 → 按 fatal 收尾，计数不留着", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "activity", kind: "shell", summary: "ls", status: "running", id: "t1" });
    h.ev({ k: "turnEnd", outcome: "done" });
    h.send = () => {
      throw new Error("管道断了");
    };
    expect(() => env.chats.send(s.key, "二", "m2")).not.toThrow();
    expect(env.chats.list()[0]!.running).toBe(false);
    expect(h.closed).toBe(true);
    const items = env.chats.items(s.key).items;
    expect(items.at(-2)!.role).toBe("system");
    expect(items.at(-2)!.text).toContain("管道断了");
    // 正在交出去的那条也算没发出，不放回去
    expect(items.at(-1)).toMatchObject({ role: "system", text: "还有 1 条消息没有发出" });
    expect(items.find((i) => i.kind === "shell")!.status).toBe("error");
    env.chats.send(s.key, "三", "m3");
    expect(env.claude.last.sent).toEqual(["三"]);
  });

  test("同一个 clientMsgId 发两次只有一条", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    env.chats.send(s.key, "第二句", "m2");
    env.chats.send(s.key, "第二句", "m2");
    h.ev({ k: "turnEnd", outcome: "done" });
    h.ev({ k: "turnEnd", outcome: "done" });
    expect(h.sent.length).toBe(2);
    expect(env.chats.items(s.key).items.filter((i) => i.role === "user").length).toBe(2);
  });

  test("不存在的 key 的 send / interrupt / items → ChatError notFound", async () => {
    const env = setup();
    const codeOf = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e instanceof ChatError ? e.code : String(e);
      }
      return "没报错";
    };
    expect(codeOf(() => env.chats.send("claude:x", "hi", "c"))).toBe("notFound");
    expect(codeOf(() => env.chats.items("claude:x"))).toBe("notFound");
    const err = await env.chats.interrupt("claude:x").catch((e) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect(err.code).toBe("notFound");
  });

  test("interrupt 交给驱动", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    await env.chats.interrupt(s.key);
    expect(h.interrupts).toBe(1);
  });
});

describe("批准", () => {
  test("ask → approvals 多一条 managed、sessionKey 对、没有 expiresAt；手机 decide 后驱动拿到结局", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    const outcome = h.ask();
    const [a] = env.approvals.list();
    expect(a).toMatchObject({ sessionKey: s.key, source: "managed", project: "demo", tool: "Bash", detail: "ls" });
    expect(a!.expiresAt).toBeUndefined();
    env.approvals.decide(a!.id, "deny", "dev1");
    expect(await outcome).toEqual({ decision: "deny", by: "dev1" });
  });

  test("一轮结束时还挂着的批准被撤掉", async () => {
    const env = setup();
    const { h } = await startOne(env);
    const outcome = h.ask();
    h.ev({ k: "turnEnd", outcome: "aborted" });
    expect((await outcome).decision).toBe("none");
    expect(env.approvals.list()).toEqual([]);
  });

  test("fatal → 等待中的批准撤掉、ask 得到 none、running 为假；再 send → 重新 open 带 resumeId", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    const outcome = h.ask();
    h.ev({ k: "fatal", reason: "Claude Code 意外退出了" });
    expect((await outcome).decision).toBe("none");
    expect(env.approvals.list()).toEqual([]);
    expect(env.chats.list()[0]!.running).toBe(false);
    expect(h.closed).toBe(true);
    // 旧句柄的事件不再算数
    h.ev({ k: "text", text: "幽灵" });
    expect(env.chats.items(s.key).items.some((i) => i.text === "幽灵")).toBe(false);

    env.chats.send(s.key, "接着来", "m2");
    expect(env.claude.opens.length).toBe(2);
    const h2 = env.claude.last;
    expect(h2.opts.resumeId).toBe("s1");
    expect(h2.sent).toEqual(["接着来"]);
    expect(env.chats.list()[0]!.running).toBe(true);
  });
});

describe("空闲和上限", () => {
  test("空闲 15 分钟 → 句柄关掉、会话还在；再 send → 重新 open 带 resumeId", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "turnEnd", outcome: "done" });
    env.fire(IDLE_CLOSE_MS);
    expect(h.closed).toBe(true);
    expect(env.chats.list().map((x) => x.key)).toEqual([s.key]);
    env.chats.send(s.key, "还在吗", "m2");
    expect(env.claude.opens.length).toBe(2);
    expect(env.claude.last.opts.resumeId).toBe("s1");
  });

  test("接着聊电脑上原会话的 Codex 一轮跑完、队列空了马上关进程（释放写锁），下次发消息再 resume；fork 的、手机发起的、Claude 仍是 15 分钟", async () => {
    const codex = new FakeDriver("codex");
    const claude = new FakeDriver("claude");
    const env = setup({ drivers: { codex, claude } });
    const adopt = async (d: FakeDriver, id: string, fork: boolean) => {
      const p = env.chats.start({ tool: d.tool, project: PROJECT, mode: "ask", text: "接着来", clientMsgId: `a${++msgSeq}`, deviceId: "dev1", adopt: { id, fork, preface: [] } });
      const h = d.last;
      h.ev({ k: "session", id: fork ? `${id}-fork` : id });
      const s = await p;
      h.ev({ k: "turnEnd", outcome: "done" });
      return { s, h };
    };
    const pc = await adopt(codex, "t1", false);
    const forked = await adopt(codex, "t2", true);
    const phone = await startOne(env, "t3", "你好", codex);
    phone.h.ev({ k: "turnEnd", outcome: "done" });
    const cl = await adopt(claude, "c1", false);
    expect(pc.h.closed).toBe(true);
    expect([forked.h.closed, phone.h.closed, cl.h.closed]).toEqual([false, false, false]);
    expect(env.chats.list().find((x) => x.key === "codex:t1")!.running).toBe(false);
    env.chats.send("codex:t1", "回来了", "m9");
    expect(codex.last.opts.resumeId).toBe("t1");
    expect(codex.last.opts.fork).toBeFalsy();
    env.fire(IDLE_CLOSE_MS);
    expect([forked.h.closed, phone.h.closed, cl.h.closed]).toEqual([true, true, true]);
  });

  test("空闲期间来了新消息就取消定时器", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "turnEnd", outcome: "done" });
    env.chats.send(s.key, "又来了", "m2");
    env.fire(IDLE_CLOSE_MS);
    expect(h.closed).toBe(false);
  });

  test("前 3 个都在跑 → 第 4 个 busy；有一个空闲 → 关掉最久没动的，新的能起", async () => {
    const env = setup();
    const hs: FakeHandle[] = [];
    for (let i = 1; i <= MAX_RUNNING; i++) {
      hs.push((await startOne(env, `s${i}`)).h);
      env.tick(1000);
    }
    const err = await env.chats
      .start({ tool: "claude", project: PROJECT, mode: "ask", text: "四", clientMsgId: "c4", deviceId: "d" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect(err.code).toBe("busy");
    expect(err.message).toBe("电脑上已经有 3 个对话在跑");
    expect(env.claude.opens.length).toBe(3);

    // s2、s3 先后空闲，s2 最久没动
    hs[1]!.ev({ k: "turnEnd", outcome: "done" });
    env.tick(1000);
    hs[2]!.ev({ k: "turnEnd", outcome: "done" });
    const { s } = await startOne(env, "s4");
    expect(s.key).toBe("claude:s4");
    expect(hs[1]!.closed).toBe(true);
    expect(hs[2]!.closed).toBe(false);
    expect(hs[0]!.closed).toBe(false);

    // 关掉的 s2 想重新起进程，此时 s1、s4 在跑、s3 空闲 → 关掉 s3
    env.chats.send("claude:s2", "回来了", "m9");
    expect(hs[2]!.closed).toBe(true);
    expect(env.claude.last.opts.resumeId).toBe("s2");
  });
});

describe("重启和删除", () => {
  test("同一目录新建 Chats：list、items 还在；没跑完的补一句，残留 running 变 error", async () => {
    const env = setup();
    const a = await startOne(env, "a1");
    a.h.ev({ k: "text", text: "做完了" });
    a.h.ev({ k: "turnEnd", outcome: "done" });
    const b = await startOne(env, "b1");
    b.h.ev({ k: "activity", kind: "shell", summary: "bun test", status: "running", id: "t1" });
    const c = await startOne(env, "c1");
    c.h.ev({ k: "turnEnd", outcome: "done" });
    env.chats.send("claude:c1", "下一句", "m2");

    const env2 = setup({ dir: env.dir });
    const keys = env2.chats.list().map((x) => x.key).sort();
    expect(keys).toEqual(["claude:a1", "claude:b1", "claude:c1"]);
    expect(env2.chats.list().every((x) => !x.running)).toBe(true);

    expect(texts(env2.chats.items("claude:a1").items)).toEqual(["user:你好，帮我看看这个项目", "assistant:做完了"]);
    const bi = env2.chats.items("claude:b1").items;
    expect(bi.map((i) => [i.n, i.role, i.status])).toEqual([
      [1, "user", undefined],
      [2, "activity", "error"],
      [3, "system", undefined],
    ]);
    expect(bi[2]!.text).toBe("小助手重启了，这一轮没跑完");
    expect(env2.chats.items("claude:c1").items.at(-1)!.text).toBe("小助手重启了，这一轮没跑完");

    // 重启后 clientMsgId 去重照旧，发新消息用 resumeId 起进程
    env2.chats.send("claude:c1", "下一句", "m2");
    expect(env2.claude.opens.length).toBe(0);
    env2.chats.send("claude:c1", "新的一句", "m3");
    expect(env2.claude.last.opts.resumeId).toBe("c1");
    expect(env2.chats.items("claude:c1").items.at(-1)).toMatchObject({ n: 4, role: "user", text: "新的一句" });
  });

  test("重启：最后一条是 ok 的 activity 或 assistant 文字、但这一轮没结束，也补一句；标记清掉", async () => {
    const env = setup();
    const a = await startOne(env, "a1");
    a.h.ev({ k: "activity", kind: "read", summary: "/x/y/z.ts", status: "running", id: "t1" });
    a.h.ev({ k: "activity", kind: "read", summary: "/x/y/z.ts", status: "ok", id: "t1" });
    const b = await startOne(env, "b1");
    b.h.ev({ k: "text", text: "我先想想" });
    env.chats.stop(); // 小助手退出

    const env2 = setup({ dir: env.dir });
    expect(texts(env2.chats.items("claude:a1").items)).toEqual([
      "user:你好，帮我看看这个项目",
      "activity:读了 y/z.ts",
      "system:小助手重启了，这一轮没跑完",
    ]);
    expect(texts(env2.chats.items("claude:b1").items)).toEqual([
      "user:你好，帮我看看这个项目",
      "assistant:我先想想",
      "system:小助手重启了，这一轮没跑完",
    ]);
    // 标记清掉了：再重启一次不会重复补
    const env3 = setup({ dir: env.dir });
    expect(env3.chats.items("claude:a1").items.length).toBe(3);
    expect(env3.chats.items("claude:b1").items.length).toBe(3);
  });

  test("会话表损坏：坏文件改名留存，按空表继续", () => {
    const env = setup();
    const table = join(env.dir, "control-sessions.json");
    writeFileSync(table, "{坏了");
    const log = spyOn(console, "error").mockImplementation(() => {});
    const env2 = setup({ dir: env.dir });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
    expect(env2.chats.list()).toEqual([]);
    expect(existsSync(table)).toBe(false);
    const bad = readdirSync(env.dir).filter((f) => f.startsWith("control-sessions.json.bad-"));
    expect(bad.length).toBe(1);
    expect(readFileSync(join(env.dir, bad[0]!), "utf8")).toBe("{坏了");
  });

  test("会话表里字段不全或 key 和 tool 对不上的条目跳过", () => {
    const env = setup();
    const ok = { key: "claude:k1", tool: "claude", resumeId: "k1", cwd: "/tmp/demo", project: "demo", mode: "ask", deviceId: "d", title: "t", createdAt: "2026-11-26T00:00:00Z", updatedAt: "2026-11-26T00:00:00Z" };
    const recs = [
      ok,
      { ...ok, key: "claude:k2", cwd: undefined },
      { ...ok, key: "claude:k3", mode: undefined },
      { ...ok, key: "claude:k4", mode: "yolo" },
      { ...ok, key: "codex:k5" },
      { ...ok, key: undefined },
      { ...ok, key: "codex:k6", tool: undefined },
      null,
    ];
    writeFileSync(join(env.dir, "control-sessions.json"), JSON.stringify(recs));
    const env2 = setup({ dir: env.dir });
    expect(env2.chats.list().map((x) => x.key)).toEqual(["claude:k1"]);
  });

  test("remove：进程关了、待批准撤了、表里没了、聊天记录文件没了；不再给它发事件", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "activity", kind: "shell", summary: "ls", status: "running", id: "t1" });
    const outcome = h.ask();
    const file = join(env.dir, "control-chats", "claude_s1.jsonl");
    expect(existsSync(file)).toBe(true);
    const before = env.events.length;
    env.chats.remove(s.key);
    expect(env.events.length).toBe(before);
    expect(h.closed).toBe(true);
    expect((await outcome).decision).toBe("none");
    expect(env.chats.list()).toEqual([]);
    expect(existsSync(file)).toBe(false);
    expect(JSON.parse(readFileSync(join(env.dir, "control-sessions.json"), "utf8"))).toEqual([]);
    expect(setup({ dir: env.dir }).chats.list()).toEqual([]);
  });

  test("重启：在跑时排了两条 → 补没跑完、还有 2 条没发出；再 send 只发新的", async () => {
    const env = setup();
    const { s } = await startOne(env);
    env.chats.send(s.key, "二", "m2");
    env.chats.send(s.key, "三", "m3");
    env.chats.stop();
    const env2 = setup({ dir: env.dir });
    expect(texts(env2.chats.items(s.key).items).slice(-2)).toEqual([
      "system:小助手重启了，这一轮没跑完",
      "system:还有 2 条消息没有发出",
    ]);
    expect(env2.chats.list()[0]!.running).toBe(false);
    env2.chats.send(s.key, "四", "m4");
    expect(env2.claude.last.sent).toEqual(["四"]);
    const saved = JSON.parse(readFileSync(join(env.dir, "control-sessions.json"), "utf8"));
    expect(saved[0].queue).toBeUndefined();
  });

  test("旧表里有 queue 字段就忽略", () => {
    const env = setup();
    const rec = { key: "claude:k1", tool: "claude", resumeId: "k1", cwd: "/tmp/demo", project: "demo", mode: "ask", deviceId: "d", title: "t", createdAt: "2026-11-26T00:00:00Z", updatedAt: "2026-11-26T00:00:00Z", running: false, queue: ["旧的"] };
    writeFileSync(join(env.dir, "control-sessions.json"), JSON.stringify([rec]));
    const env2 = setup({ dir: env.dir });
    env2.chats.send("claude:k1", "新的", "m1");
    expect(env2.claude.last.sent).toEqual(["新的"]);
  });

  test("stop 关掉所有进程", async () => {
    const env = setup();
    const a = await startOne(env, "a");
    const b = await startOne(env, "b");
    env.chats.stop();
    expect(a.h.closed && b.h.closed).toBe(true);
  });
});

describe("items 分页和上限", () => {
  test("after / limit 分页，limit 最多 200；攒到 2200 条才剪回 2000，n 不重排", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    const file = join(env.dir, "control-chats", "claude_s1.jsonl");
    const lineCount = () => readFileSync(file, "utf8").trim().split("\n").length;
    for (let i = 0; i < 2199; i++) h.ev({ k: "text", text: `第${i}段` });
    // 一共 2200 条，还没到剪的时候
    expect(env.chats.items(s.key).items[0]!.n).toBe(1);
    expect(lineCount()).toBe(2200);
    h.ev({ k: "text", text: "再一段" });
    // 2201 条 → 剪回 2000：n 从 202 到 2201
    const first = env.chats.items(s.key);
    expect(first.items.length).toBe(200);
    expect(first.items[0]!.n).toBe(202);
    expect(first.last).toBe(401);
    expect(lineCount()).toBe(2000);
    const page = env.chats.items(s.key, 2190, 5);
    expect(page.items.map((i) => i.n)).toEqual([2191, 2192, 2193, 2194, 2195]);
    expect(page.last).toBe(2195);
    expect(env.chats.items(s.key, 0, 1000).items.length).toBe(200);
    expect(env.chats.items(s.key, 2201).items).toEqual([]);
    expect(env.chats.items(s.key, 2201).last).toBe(2201);
    // 重启后 n 接着往下数
    env.chats.stop();
    const env2 = setup({ dir: env.dir });
    expect(env2.chats.items(s.key, 2200).items.map((i) => i.n)).toEqual([2201, 2202]);
  });
});

describe("最终修复波", () => {
  test("A1 shutdown：在跑 + 排队两条 → running 为假、记两条 system、句柄关掉、批准撤掉；之后 send 只发新的", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "activity", kind: "shell", summary: "ls", status: "running", id: "t1" });
    const outcome = h.ask();
    env.chats.send(s.key, "二", "m2");
    env.chats.send(s.key, "三", "m3");
    env.chats.shutdown("电脑上关掉了遥控");
    expect(env.chats.list()[0]!.running).toBe(false);
    expect(h.closed).toBe(true);
    expect(await outcome).toEqual({ decision: "none", reason: "withdrawn" });
    const items = env.chats.items(s.key).items;
    expect(texts(items).slice(-2)).toEqual(["system:电脑上关掉了遥控", "system:还有 2 条消息没有发出"]);
    expect(items.find((i) => i.kind === "shell")!.status).toBe("error");
    expect(env.events.filter((e) => e.type === "chatState").at(-1)).toMatchObject({ key: s.key, running: false });
    // 不是给退出用的：会话表里不再标着在跑，重启时不会再补"这一轮没跑完"
    const saved = JSON.parse(readFileSync(join(env.dir, "control-sessions.json"), "utf8"));
    expect(saved[0]).toMatchObject({ running: false, queued: 0 });
    env.chats.send(s.key, "四", "m4");
    expect(env.claude.opens.length).toBe(2);
    expect(env.claude.last.sent).toEqual(["四"]);
  });

  test("A1 shutdown：空闲、没进程的会话不动；正在 start 的以 failed 结束", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "turnEnd", outcome: "done" });
    h.ev({ k: "fatal", reason: "挂了" }); // 进程没了
    const before = env.chats.items(s.key).items.length;
    const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "hi", clientMsgId: "cx", deviceId: "d" });
    env.chats.shutdown("电脑上关掉了遥控");
    const err = await p.catch((e) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect(err.code).toBe("failed");
    expect(err.message).toBe("电脑上关掉了遥控");
    expect(env.chats.items(s.key).items.length).toBe(before);
  });

  test("B1 托管会话的待批准撤销理由是 withdrawn", async () => {
    const env = setup();
    const changes: any[] = [];
    const approvals = new Approvals({ onChange: (c) => changes.push(c) });
    const claude = new FakeDriver("claude");
    const chats = new Chats({ drivers: { claude }, approvals, dir: env.dir, emit: () => {} });
    const p = chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "hi", clientMsgId: "c", deviceId: "d" });
    claude.last.ev({ k: "session", id: "w1" });
    await p;
    const o1 = claude.last.ask();
    claude.last.ev({ k: "turnEnd", outcome: "done" });
    expect(await o1).toEqual({ decision: "none", reason: "withdrawn" });
    chats.send("claude:w1", "再来", "m2");
    const o2 = claude.last.ask();
    claude.last.ev({ k: "fatal", reason: "挂了" });
    expect((await o2 as any).reason).toBe("withdrawn");
    expect(changes.filter((c) => c.op === "remove").map((c) => c.reason)).toEqual(["withdrawn", "withdrawn"]);
    // Approvals 自己的默认值不变
    const a = approvals.add({ sessionKey: "claude:z", source: "hook", tool: "Bash", kind: "shell", title: "t", detail: "d", canAllowForSession: false });
    approvals.withdrawSession("claude:z");
    expect(await a.done).toEqual({ decision: "none", reason: "elsewhere" });
  });

  test("B3 驱动给的崩溃原因、失败原因写进记录前抹掉路径", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    h.ev({ k: "turnEnd", outcome: "failed", reason: "读不了 /Users/secret/proj/a.ts" });
    h.ev({ k: "fatal", reason: "Codex 退出了：退出码 1：panic at /Users/secret/.codex/x.rs" });
    const sys = env.chats.items(s.key).items.filter((i) => i.role === "system").map((i) => i.text);
    expect(sys.join("\n")).not.toContain("/Users/secret");
    expect(sys).toContain("出错了：读不了 a.ts");
    expect(sys).toContain("Codex 退出了：退出码 1：panic at x.rs");
  });

  test("B4 has 认这个会话用过的每一个 id，重启后也认", async () => {
    const env = setup();
    const { h, s } = await startOne(env, "old");
    h.ev({ k: "session", id: "new" });
    expect(env.chats.has("claude:old")).toBe(true);
    expect(env.chats.has("claude:new")).toBe(true);
    expect(env.chats.has("codex:new")).toBe(false);
    env.chats.stop();
    const env2 = setup({ dir: env.dir });
    expect(env2.chats.has("claude:new")).toBe(true);
    expect(env2.chats.has("claude:old")).toBe(true);
    env2.chats.remove(s.key);
    expect(env2.chats.has("claude:new")).toBe(false);
  });

  test("B5 被拒绝的活动写成'拒绝了：<对象>'", () => {
    expect(activityText("shell", "rm hello.txt", "denied")).toBe("拒绝了：rm hello.txt");
    expect(activityText("edit", '{"file_path":"/a/b/c.ts"}', "denied")).toBe("拒绝了：b/c.ts");
    expect(activityText("other", "srv.tool", "denied")).toBe("拒绝了：srv.tool");
    expect(activityText("shell", "rm hello.txt", "error")).toBe("跑了 rm hello.txt");
  });

  test("B10 被丢掉的消息的 clientMsgId 不再算重复，同一个 id 重发能发出去；重启后也一样", async () => {
    const env = setup();
    const { h, s } = await startOne(env);
    env.chats.send(s.key, "二", "m2");
    h.ev({ k: "fatal", reason: "挂了" });
    env.chats.send(s.key, "二", "m2");
    expect(env.claude.last.sent).toEqual(["二"]);
    // 重启前排着的
    env.chats.send(s.key, "三", "m3");
    env.chats.stop();
    const env2 = setup({ dir: env.dir });
    env2.chats.send(s.key, "三", "m3");
    expect(env2.claude.last.sent).toEqual(["三"]);
    // 发出去了的照旧去重
    env2.chats.send(s.key, "三", "m3");
    expect(env2.claude.last.sent).toEqual(["三"]);
  });

  test("B10 startDuplicate：进行中或已成功的 clientMsgId 算命中", async () => {
    const env = setup();
    expect(env.chats.startDuplicate("c-new")).toBe(false);
    const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "hi", clientMsgId: "c-dup", deviceId: "d" });
    expect(env.chats.startDuplicate("c-dup")).toBe(true);
    env.claude.last.ev({ k: "session", id: "d1" });
    await p;
    expect(env.chats.startDuplicate("c-dup")).toBe(true);
    env.chats.remove("claude:d1");
    expect(env.chats.startDuplicate("c-dup")).toBe(false);
  });

  test("bypass 持久化重启后照常读回；中途换模式调 configure 并推 chatState", async () => {
    const env = setup();
    const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "第一句", clientMsgId: "m1", deviceId: "d" });
    const h = env.claude.last;
    h.ev({ k: "model", model: "claude-opus-5-5" });
    h.ev({ k: "session", id: "s-mode" });
    const s = await p;
    expect(s.mode).toBe("ask");
    expect(s.activeModel).toBe("claude-opus-5-5");
    expect(s.activeModelName).toBe("Opus 5.5");
    h.ev({ k: "turnEnd", outcome: "done" });

    // 中途切到 bypass
    env.chats.send(s.key, "第二句", "m2", { mode: "bypass" });
    expect(h.configured).toEqual([{ mode: "bypass" }]);
    expect(env.chats.find(s.key)?.mode).toBe("bypass");
    expect(env.events.filter((e) => e.type === "chatState").at(-1)).toMatchObject({
      type: "chatState",
      key: s.key,
      mode: "bypass",
      activeModel: "claude-opus-5-5",
      activeModelName: "Opus 5.5",
    });

    // 重启后读回来仍是 bypass 且保留 activeModel
    env.chats.stop();
    const env2 = setup({ dir: env.dir });
    const restored = env2.chats.find(s.key);
    expect(restored?.mode).toBe("bypass");
    expect(restored?.activeModel).toBe("claude-opus-5-5");
    expect(restored?.activeModelName).toBe("Opus 5.5");
  });
});

describe("模型不一致提醒（modelMismatch）", () => {
  const claudeModels: ModelList = {
    models: [
      { id: "default", name: "Default (recommended)", description: "", efforts: ["low", "medium", "high"], isDefault: true },
      { id: "opus", name: "Opus 5.5", description: "最强", efforts: ["low", "medium", "high", "max"], defaultEffort: "high" },
      { id: "sonnet", name: "Sonnet 5", description: "均衡", efforts: ["low", "medium", "high"] },
    ],
    default: { model: "default" },
  };

  test("normalizeModelId 和 findPickId 正确规范化并匹配清单 id", () => {
    expect(normalizeModelId("claude-opus-5-5")).toBe("opus-5-5");
    expect(normalizeModelId("claude-opus-5-5[1m]")).toBe("opus-5-5");
    expect(normalizeModelId("claude-sonnet-4-5-20250929")).toBe("sonnet-4-5");
    expect(normalizeModelId("claude-sonnet-4-5-20250929[1m]")).toBe("sonnet-4-5");
    expect(normalizeModelId("claude-opus-5")).not.toBe(normalizeModelId("claude-opus-5-5"));

    expect(findPickId(claudeModels.models, "claude-opus-5-5", "Opus 5.5")).toBe("opus");
    expect(findPickId(claudeModels.models, "claude-opus-5-5[1m]", "Opus 5.5 (1M)")).toBe("opus");
    expect(findPickId(claudeModels.models, "claude-haiku-5", "Haiku 5")).toBeUndefined();
    expect(findPickId([{ id: "claude-opus-5-5", name: "Custom", description: "", efforts: [] }], "claude-opus-5-5", "Opus 5.5")).toBe("claude-opus-5-5");
  });

  test("接着聊时模型不一致带上 modelMismatch（含 pickId、oldBin）并持久化；手机选模型后清掉", async () => {
    const models = new Models({ fetch: { claude: async () => claudeModels } });
    await models.get("claude"); // 预热缓存
    const env = setup({ models, oldBin: () => ({ version: "2.1.236", newer: "2.1.332" }) });

    const p = env.chats.start({
      tool: "claude",
      project: PROJECT,
      mode: "ask",
      text: "接着聊",
      clientMsgId: "mm-1",
      deviceId: "d",
      adopt: { id: "orig1", fork: false, preface: [], pcModel: "claude-opus-5-5" },
    });
    const h = env.claude.last;
    h.ev({ k: "model", model: "claude-opus-5" });
    h.ev({ k: "session", id: "orig1" });
    const s = await p;

    expect(s.activeModel).toBe("claude-opus-5");
    expect(s.activeModelName).toBe("Opus 5");
    expect(s.modelMismatch).toEqual({
      pcModel: "claude-opus-5-5",
      pcModelName: "Opus 5.5",
      pickId: "opus",
      oldBin: { version: "2.1.236", newer: "2.1.332" },
    });
    expect(env.events.filter((e) => e.type === "chatState").at(-1)).toMatchObject({
      key: s.key,
      activeModel: "claude-opus-5",
      modelMismatch: { pcModel: "claude-opus-5-5", pcModelName: "Opus 5.5", pickId: "opus", oldBin: { version: "2.1.236", newer: "2.1.332" } },
    });

    // 重启后从 control-sessions.json 读回来仍保留 modelMismatch
    env.chats.stop();
    const env2 = setup({ dir: env.dir, models });
    expect(env2.chats.find(s.key)?.modelMismatch).toEqual(s.modelMismatch);

    // 手机选了模型发消息：清掉 modelMismatch 并通过 chatState 通知手机
    env2.chats.send(s.key, "改用 opus", "mm-2", { model: "opus" });
    expect(env2.chats.find(s.key)?.modelMismatch).toBeUndefined();
    expect(env2.events.filter((e) => e.type === "chatState").at(-1)).toMatchObject({
      key: s.key,
      modelMismatch: null,
    });

    // 选完模型后驱动再报旧模型也不再触发提醒
    env2.claude.last.ev({ k: "model", model: "claude-opus-5" });
    expect(env2.chats.find(s.key)?.modelMismatch).toBeUndefined();

    // 再重启仍是清空的
    env2.chats.stop();
    const env3 = setup({ dir: env.dir });
    expect(env3.chats.find(s.key)?.modelMismatch).toBeUndefined();
  });

  test("模型规范化后一致不带 modelMismatch；实际模型切回一致也会清掉", async () => {
    const env = setup();
    const p = env.chats.start({
      tool: "claude",
      project: PROJECT,
      mode: "ask",
      text: "接着聊",
      clientMsgId: "eq-1",
      deviceId: "d",
      adopt: { id: "eq1", fork: true, preface: [], pcModel: "claude-opus-5-5-20260115[1m]" },
    });
    const h = env.claude.last;
    h.ev({ k: "model", model: "claude-opus-5-5" });
    h.ev({ k: "session", id: "eq1-fork" });
    const s = await p;
    expect(s.modelMismatch).toBeUndefined();

    // 之后模型变成不一致 → 出现提醒；再变回一致 → 清掉并发 chatState
    h.ev({ k: "model", model: "claude-opus-5" });
    expect(env.chats.find(s.key)?.modelMismatch?.pcModel).toBe("claude-opus-5-5-20260115[1m]");
    h.ev({ k: "model", model: "claude-opus-5-5[1m]" });
    expect(env.chats.find(s.key)?.modelMismatch).toBeUndefined();
    expect(env.events.filter((e) => e.type === "chatState").at(-1)).toMatchObject({
      key: s.key,
      modelMismatch: null,
    });
  });

  test("手机自己选了模型开始时不提醒；新对话按 pcModel 比较且异步补全 pickId", async () => {
    const models = new Models({ fetch: { claude: async () => claudeModels } });
    const env = setup({ models, recentPcModel: () => "claude-opus-5-5" });

    // 手机自己指定了模型：不提醒
    const p1 = env.chats.start({
      tool: "claude",
      project: PROJECT,
      mode: "ask",
      text: "用 sonnet",
      clientMsgId: "pick-1",
      deviceId: "d",
      model: "sonnet",
    });
    env.claude.last.ev({ k: "model", model: "claude-sonnet-5" });
    env.claude.last.ev({ k: "session", id: "pick1" });
    expect((await p1).modelMismatch).toBeUndefined();

    // 手机没选模型（跟电脑上一样）：缓存冷的时候先发无 pickId 的提醒，清单拉到后补上 pickId
    const p2 = env.chats.start({
      tool: "claude",
      project: PROJECT,
      mode: "ask",
      text: "新对话",
      clientMsgId: "new-1",
      deviceId: "d",
    });
    env.claude.last.ev({ k: "model", model: "claude-opus-5" });
    env.claude.last.ev({ k: "session", id: "new1" });
    const s2 = await p2;
    expect(s2.modelMismatch?.pcModel).toBe("claude-opus-5-5");
    // 等微任务跑完异步拉清单
    await new Promise((r) => setTimeout(r, 10));
    expect(env.chats.find(s2.key)?.modelMismatch?.pickId).toBe("opus");
    expect(env.events.filter((e) => e.type === "chatState").at(-1)).toMatchObject({
      key: s2.key,
      modelMismatch: { pcModel: "claude-opus-5-5", pcModelName: "Opus 5.5", pickId: "opus" },
    });
  });
});

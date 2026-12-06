// 通用 ACP 驱动：用注入的 connect 换成手写的假 AcpLink（记下 request、按脚本推 update 和权限请求）。不起真的 agy
import { describe, expect, test } from "bun:test";
import type { AcpConnect, AcpHandlers, AcpLink, AcpToolConfig } from "../src/control/acp";
import { makeAcpDriver, pickMode, recapPrefix } from "../src/control/acp-driver";
import type { AgentEvent } from "../src/control/agent";
import type { ApprovalOutcome, ChatMode } from "../src/types";

type Ask = Parameters<Parameters<ReturnType<typeof makeAcpDriver>["open"]>[0]["ask"]>[0];

const cfg: AcpToolConfig = {
  tool: "antigravity",
  bin: () => "/x/agy",
  args: ["acp"],
  env: {},
  modes: { ask: "default", edits: "accept-edits", bypass: "auto" },
  // 和登记表一致：Antigravity 的 allow_always 按长期生效算
  allowAlwaysPersistent: true,
};

class FakeLink implements AcpLink {
  closed = false;
  exit!: (r: string) => void;
  exited = new Promise<string>((r) => (this.exit = r));
  constructor(
    private fake: Fake,
    readonly h: AcpHandlers,
  ) {}
  request<T = any>(method: string, params: unknown): Promise<T> {
    this.fake.calls.push({ method, params });
    return Promise.resolve(this.fake.handle(method, params, this)) as Promise<T>;
  }
  async notify(method: string, params: unknown) {
    this.fake.notes.push({ method, params });
    this.fake.onNotify?.(method, params, this);
  }
  close() {
    this.closed = true;
  }
}

class Fake {
  connects = 0;
  calls: { method: string; params: any }[] = [];
  notes: { method: string; params: any }[] = [];
  links: FakeLink[] = [];
  connectError: unknown = null;
  newError: unknown = null;
  /** 这一轮的脚本；默认直接 end_turn */
  prompt: (params: any, link: FakeLink) => any = () => ({ stopReason: "end_turn" });
  onNotify?: (method: string, params: any, link: FakeLink) => void;
  connect: AcpConnect = async (_cfg, _cwd, h) => {
    this.connects++;
    if (this.connectError) throw this.connectError;
    const l = new FakeLink(this, h);
    this.links.push(l);
    return l;
  };
  /** agent 存下来的用户消息；session/load 时按顺序重放。forget 设 true 时这一轮不存（模拟写库失败） */
  history: string[] = [];
  forget = false;
  handle(method: string, params: any, link: FakeLink): any {
    if (method === "session/new") {
      if (this.newError) return Promise.reject(this.newError);
      return { sessionId: "s1" };
    }
    if (method === "session/prompt") {
      const text = params?.prompt?.[0]?.text;
      if (!this.forget && typeof text === "string") this.history.push(text);
      return this.prompt(params, link);
    }
    if (method === "session/load") {
      for (const text of this.history) {
        link.h.onUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
        link.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "旧回复" } });
      }
      return {};
    }
    return {};
  }
  methods() {
    return this.calls.map((c) => c.method);
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(pred: () => boolean, ms = 1000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("等太久了");
    await tick();
  }
}

function setup(
  o: {
    mode?: ChatMode;
    resumeId?: string;
    fork?: boolean;
    model?: string;
    effort?: string;
    ask?: (a: Ask) => Promise<ApprovalOutcome>;
    interruptWaitMs?: number;
    prepTimeoutMs?: number;
  } = {},
) {
  const fake = new Fake();
  const events: AgentEvent[] = [];
  const asks: Ask[] = [];
  const driver = makeAcpDriver(cfg, {
    connect: (c, cwd, h) => fake.connect(c, cwd, h),
    interruptWaitMs: o.interruptWaitMs,
    prepTimeoutMs: o.prepTimeoutMs,
  });
  const h = driver.open({
    cwd: "/work/proj",
    mode: o.mode ?? "ask",
    resumeId: o.resumeId,
    fork: o.fork,
    model: o.model,
    effort: o.effort,
    onEvent: (e) => events.push(e),
    ask: async (a) => {
      asks.push(a);
      return o.ask ? o.ask(a) : { decision: "allow", by: "phone" };
    },
  });
  const ends = () => events.filter((e) => e.k === "turnEnd");
  return { fake, events, asks, h, driver, ends };
}

test("新对话：发 session 事件，第一条消息复用 open 时的连接", async () => {
  const s = setup();
  expect(s.driver.tool).toBe("antigravity");
  await until(() => s.events.some((e) => e.k === "session"));
  expect(s.events[0]).toEqual({ k: "session", id: "s1" });
  expect(s.fake.calls[0]).toEqual({ method: "session/new", params: { cwd: "/work/proj", mcpServers: [] } });
  s.h.send("你好");
  await until(() => s.ends().length === 1);
  expect(s.fake.methods()).toEqual(["session/new", "session/set_mode", "session/prompt"]);
  expect(s.fake.connects).toBe(1);
  expect(s.fake.calls[1]!.params).toEqual({ sessionId: "s1", modeId: "default" });
  expect(s.fake.calls[2]!.params).toEqual({ sessionId: "s1", prompt: [{ type: "text", text: "你好" }] });
  expect(s.ends()[0]).toEqual({ k: "turnEnd", outcome: "done" });
  // 这一轮跑完就关掉连接
  expect(s.fake.links[0]!.closed).toBe(true);
});

test("新对话还没发消息就关掉：open 时的连接也关掉", async () => {
  const s = setup();
  await until(() => s.events.some((e) => e.k === "session"));
  s.h.close();
  expect(s.fake.links[0]!.closed).toBe(true);
});

test("接着聊：不建会话，第一条 resume，之后每条 load 一次（核对前面几轮）", async () => {
  const s = setup({ resumeId: "old-1" });
  await tick();
  expect(s.events[0]).toEqual({ k: "session", id: "old-1" });
  expect(s.fake.connects).toBe(0);
  s.h.send("一");
  await until(() => s.ends().length === 1);
  s.h.send("二");
  await until(() => s.ends().length === 2);
  expect(s.fake.connects).toBe(2);
  expect(s.fake.methods()).toEqual([
    "session/resume",
    "session/set_mode",
    "session/prompt",
    "session/load",
    "session/set_mode",
    "session/prompt",
  ]);
  expect(s.fake.calls[0]!.params).toEqual({ sessionId: "old-1", cwd: "/work/proj", mcpServers: [] });
  expect(s.fake.calls[3]!.params).toEqual({ sessionId: "old-1", cwd: "/work/proj", mcpServers: [] });
  // 都记得：原话发过去，不加前情提要；重放的旧回复不转给手机
  expect(s.fake.calls[5]!.params.prompt[0].text).toBe("二");
  expect(JSON.stringify(s.events)).not.toContain("旧回复");
  expect(s.fake.links.every((l) => l.closed)).toBe(true);
});

test("ask 模式用 default，edits 模式用 accept-edits", async () => {
  for (const [mode, id] of [
    ["ask", "default"],
    ["edits", "accept-edits"],
  ] as const) {
    const s = setup({ mode, resumeId: "r" });
    s.h.send("x");
    await until(() => s.ends().length === 1);
    expect(s.fake.calls.find((c) => c.method === "session/set_mode")!.params).toEqual({ sessionId: "r", modeId: id });
  }
});

test("换模型：下一条消息起用 set_config_option 设上", async () => {
  const s = setup({ resumeId: "r", model: "m-a" });
  s.h.send("一");
  await until(() => s.ends().length === 1);
  const opts1 = s.fake.calls.filter((c) => c.method === "session/set_config_option").map((c) => c.params);
  expect(opts1).toEqual([{ sessionId: "r", configId: "model", value: "m-a" }]);
  s.h.configure!({ model: "m-b", effort: "high" });
  s.h.send("二");
  await until(() => s.ends().length === 2);
  const opts2 = s.fake.calls.filter((c) => c.method === "session/set_config_option").map((c) => c.params);
  expect(opts2.slice(1)).toEqual([
    { sessionId: "r", configId: "model", value: "m-b" },
    { sessionId: "r", configId: "thought_level", value: "high" },
  ]);
  // 设置在 set_mode 之后、prompt 之前
  const ms = s.fake.methods().slice(4);
  expect(ms).toEqual([
    "session/load",
    "session/set_mode",
    "session/set_config_option",
    "session/set_config_option",
    "session/prompt",
  ]);
});

test("逐字回复：textDelta 之后用同 id 的 text 收尾", async () => {
  const s = setup({ resumeId: "r" });
  s.fake.prompt = (_p, l) => {
    l.h.onUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想一想" } });
    l.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你" } });
    l.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "好" } });
    l.h.onUpdate({ sessionUpdate: "tool_call", toolCallId: "c1", kind: "read", title: "读 a.txt", status: "completed" });
    l.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "读完了" } });
    l.h.onUpdate({ sessionUpdate: "usage_update", used: 1, size: 2 });
    l.h.onUpdate({ sessionUpdate: "session_info_update", title: "x" });
    l.h.onUpdate({ sessionUpdate: "available_commands_update", availableCommands: [] });
    return { stopReason: "end_turn" };
  };
  s.h.send("x");
  await until(() => s.ends().length === 1);
  const deltas = s.events.filter((e) => e.k === "textDelta") as Extract<AgentEvent, { k: "textDelta" }>[];
  expect(deltas.map((d) => d.text)).toEqual(["你", "好", "读完了"]);
  expect(deltas[0]!.id).toBe(deltas[1]!.id);
  expect(deltas[2]!.id).not.toBe(deltas[0]!.id);
  const texts = s.events.filter((e) => e.k === "text");
  expect(texts).toEqual([
    { k: "text", id: deltas[0]!.id, text: "你好" },
    { k: "text", id: deltas[2]!.id, text: "读完了" },
  ]);
  // 收尾在 turnEnd 之前；思考、用量、标题、命令列表都不转
  expect(s.events.map((e) => e.k)).toEqual(["session", "textDelta", "textDelta", "activity", "textDelta", "text", "text", "turnEnd"]);
});

test("工具调用：pending→completed 发两次同 id 的 activity", async () => {
  const s = setup({ resumeId: "r" });
  s.fake.prompt = (_p, l) => {
    l.h.onUpdate({ sessionUpdate: "tool_call", toolCallId: "c1", kind: "execute", title: "ls", status: "pending" });
    l.h.onUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "a.txt" } }],
    });
    return { stopReason: "end_turn" };
  };
  s.h.send("x");
  await until(() => s.ends().length === 1);
  const acts = s.events.filter((e) => e.k === "activity");
  expect(acts).toEqual([
    { k: "activity", kind: "shell", summary: "ls", status: "running", id: "1:c1" },
    { k: "activity", kind: "shell", summary: "ls", status: "ok", id: "1:c1", detail: "a.txt", detailKind: "output" },
  ]);
});

test("批准同意选 allow_once，拒绝选 reject_once", async () => {
  const options = [
    { optionId: "aa", kind: "allow_always", name: "总是允许" },
    { optionId: "a1", kind: "allow_once", name: "允许" },
    { optionId: "r1", kind: "reject_once", name: "拒绝" },
  ];
  const toolCall = {
    toolCallId: "c1",
    kind: "edit",
    title: "改 a.txt",
    content: [{ type: "diff", path: "/work/proj/a.txt", oldText: "a\n", newText: "b\n" }],
  };
  for (const [decision, want] of [
    ["allow", "a1"],
    ["deny", "r1"],
  ] as const) {
    let answer: any = null;
    const s = setup({ resumeId: "r", ask: async () => ({ decision, by: "phone" }) });
    s.fake.prompt = async (_p, l) => {
      l.h.onUpdate({ sessionUpdate: "tool_call", ...toolCall, status: "pending" });
      answer = await l.h.onPermission({ sessionId: "r", toolCall, options });
      l.h.onUpdate({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: decision === "allow" ? "completed" : "failed" });
      return { stopReason: "end_turn" };
    };
    s.h.send("x");
    await until(() => s.ends().length === 1);
    expect(answer).toEqual({ outcome: { outcome: "selected", optionId: want } });
    expect(s.asks[0]!.tool).toBe("antigravity");
    expect(s.asks[0]!.kind).toBe("edit");
    expect(s.asks[0]!.title).toBe("改 a.txt");
    // Antigravity 的 allow_always 是不是只管本会话没核实，按长期生效算：不给“本会话都同意”
    expect(s.asks[0]!.canAllowForSession).toBe(false);
    expect(s.asks[0]!.detail).toContain("+b");
    const last = s.events.filter((e) => e.k === "activity").at(-1) as any;
    expect(last.status).toBe(decision === "allow" ? "ok" : "denied");
  }
});

test("批准超时也选 reject_once；没有 diff 的用标题当详情", async () => {
  let answer: any = null;
  const s = setup({ resumeId: "r", ask: async () => ({ decision: "none", reason: "timeout" }) });
  s.fake.prompt = async (_p, l) => {
    answer = await l.h.onPermission({
      sessionId: "r",
      toolCall: { toolCallId: "c1", kind: "execute", title: "rm -rf build" },
      options: [
        { optionId: "a1", kind: "allow_once", name: "允许" },
        { optionId: "r1", kind: "reject_once", name: "拒绝" },
      ],
    });
    return { stopReason: "end_turn" };
  };
  s.h.send("x");
  await until(() => s.ends().length === 1);
  expect(answer).toEqual({ outcome: { outcome: "selected", optionId: "r1" } });
  expect(s.asks[0]!.detail).toBe("rm -rf build");
  expect(s.asks[0]!.kind).toBe("shell");
});

test("一轮结束：end_turn→done，cancelled→aborted", async () => {
  const s = setup({ resumeId: "r" });
  s.h.send("一");
  await until(() => s.ends().length === 1);
  s.fake.prompt = () => ({ stopReason: "cancelled" });
  s.h.send("二");
  await until(() => s.ends().length === 2);
  s.fake.prompt = () => ({ stopReason: "refusal" });
  s.h.send("三");
  await until(() => s.ends().length === 3);
  expect(s.ends()[0]).toEqual({ k: "turnEnd", outcome: "done" });
  expect(s.ends()[1]).toEqual({ k: "turnEnd", outcome: "aborted" });
  expect((s.ends()[2] as any).outcome).toBe("failed");
  expect((s.ends()[2] as any).reason).toBeTruthy();
});

test("分叉直接 fatal", async () => {
  const s = setup({ resumeId: "r", fork: true });
  s.h.send("x");
  await tick();
  expect(s.events).toEqual([{ k: "fatal", reason: "Antigravity 不支持另开一份，可以直接接着聊" }]);
  expect(s.fake.connects).toBe(0);
});

test("没登录：fatal，文案是去电脑上登录", async () => {
  const want = "电脑上的 Antigravity 还没登录，先在电脑上打开一次 agy 登录";
  // 新对话建会话时就报要认证
  const a = setup();
  a.fake.newError = { code: -32000, message: "Authentication required" };
  await until(() => a.events.length > 0);
  expect(a.events).toEqual([{ k: "fatal", reason: want }]);
  expect(a.fake.links[0]!.closed).toBe(true);
  // 接着聊，发消息时 resume 报要认证
  const b = setup({ resumeId: "r" });
  b.fake.handle = (m) => (m === "session/resume" ? Promise.reject(new Error("auth_required")) : {});
  b.h.send("x");
  await until(() => b.events.some((e) => e.k === "fatal"));
  expect(b.events.filter((e) => e.k !== "session")).toEqual([{ k: "fatal", reason: want }]);
  // 连接本身就失败（还没拿到会话 id）也是 fatal
  const c = setup();
  c.fake.connectError = new Error("电脑上没找到 agy，先装好 Antigravity 命令行");
  await until(() => c.events.length > 0);
  expect(c.events[0]!.k).toBe("fatal");
  expect((c.events[0] as any).reason).toContain("没找到 agy");
});

test("一轮中的普通报错：turnEnd failed，不是 fatal", async () => {
  const s = setup({ resumeId: "r" });
  s.fake.prompt = () => Promise.reject(new Error("boom"));
  s.h.send("x");
  await until(() => s.ends().length === 1);
  expect((s.ends()[0] as any).outcome).toBe("failed");
  expect((s.ends()[0] as any).reason).toContain("boom");
  expect(s.events.some((e) => e.k === "fatal")).toBe(false);
});

test("一轮中途进程退出：turnEnd failed，跑着的工具标 error，下一条还能接上", async () => {
  const s = setup({ resumeId: "r" });
  s.fake.prompt = (_p, l) => {
    l.h.onUpdate({ sessionUpdate: "tool_call", toolCallId: "c1", kind: "execute", title: "make", status: "in_progress" });
    l.h.onUpdate({ sessionUpdate: "tool_call", toolCallId: "c2", kind: "read", title: "读", status: "completed" });
    l.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "开始" } });
    setTimeout(() => l.exit("退出码 1"), 5);
    return new Promise(() => {}); // prompt 永远不回
  };
  s.h.send("一");
  await until(() => s.ends().length === 1);
  expect(s.ends()[0]).toEqual({ k: "turnEnd", outcome: "failed", reason: "Antigravity 中途退出了" });
  const acts = s.events.filter((e) => e.k === "activity") as any[];
  // c1 跑着的补一次 error；c2 已经完成的不动
  expect(acts.filter((a) => a.id === "1:c1").map((a) => a.status)).toEqual(["running", "error"]);
  expect(acts.filter((a) => a.id === "1:c2").map((a) => a.status)).toEqual(["ok"]);
  expect(s.events.some((e) => e.k === "text" && (e as any).text === "开始")).toBe(true);
  expect(s.events.some((e) => e.k === "fatal")).toBe(false);
  expect(s.fake.links[0]!.closed).toBe(true);
  s.fake.prompt = () => ({ stopReason: "end_turn" });
  s.h.send("二");
  await until(() => s.ends().length === 2);
  expect(s.ends()[1]).toEqual({ k: "turnEnd", outcome: "done" });
  expect(s.fake.connects).toBe(2);
});

test("停止时正在等批准：权限请求回 cancelled，turnEnd aborted", async () => {
  let answer: any = null;
  let askStarted = false;
  // 手机一直不表态
  const s = setup({
    resumeId: "r",
    ask: () => {
      askStarted = true;
      return new Promise(() => {});
    },
  });
  let release!: () => void;
  const cancelled = new Promise<void>((r) => (release = r));
  s.fake.onNotify = (m) => {
    if (m === "session/cancel") release();
  };
  s.fake.prompt = async (_p, l) => {
    answer = await l.h.onPermission({
      sessionId: "r",
      toolCall: { toolCallId: "c1", kind: "execute", title: "ls" },
      options: [
        { optionId: "a1", kind: "allow_once", name: "允许" },
        { optionId: "r1", kind: "reject_once", name: "拒绝" },
      ],
    });
    await cancelled;
    // 停止之后又来的权限请求直接回 cancelled，不再问手机
    const again = await l.h.onPermission({ sessionId: "r", toolCall: { toolCallId: "c2", title: "x" }, options: [] });
    expect(again).toEqual({ outcome: { outcome: "cancelled" } });
    return { stopReason: "cancelled" };
  };
  s.h.send("x");
  await until(() => askStarted);
  let stopped = false;
  const p = s.h.interrupt().then(() => (stopped = true));
  await p;
  expect(stopped).toBe(true);
  expect(answer).toEqual({ outcome: { outcome: "cancelled" } });
  expect(s.fake.notes).toEqual([{ method: "session/cancel", params: { sessionId: "r" } }]);
  expect(s.asks.length).toBe(1);
  expect(s.ends()).toEqual([{ k: "turnEnd", outcome: "aborted" }]);
});

test("没有在跑的一轮时停止直接返回", async () => {
  const s = setup({ resumeId: "r" });
  await s.h.interrupt();
  expect(s.fake.notes).toEqual([]);
});

test("第一轮没完时发第二条：排队，不同时起两个连接", async () => {
  const s = setup({ resumeId: "r" });
  let finish!: () => void;
  let active = 0;
  let maxActive = 0;
  s.fake.prompt = () => {
    active++;
    maxActive = Math.max(maxActive, active);
    return new Promise((r) => (finish = () => (active--, r({ stopReason: "end_turn" }))));
  };
  s.h.send("一");
  s.h.send("二");
  await until(() => s.fake.methods().includes("session/prompt"));
  await tick();
  expect(s.fake.connects).toBe(1);
  finish();
  await until(() => s.ends().length === 1);
  await until(() => s.fake.methods().filter((m) => m === "session/prompt").length === 2);
  expect(s.fake.connects).toBe(2);
  // 第一轮的连接关掉了，才起第二个
  expect(s.fake.links[0]!.closed).toBe(true);
  finish();
  await until(() => s.ends().length === 2);
  expect(maxActive).toBe(1);
  const prompts = s.fake.calls.filter((c) => c.method === "session/prompt").map((c) => c.params.prompt[0].text);
  expect(prompts).toEqual(["一", "二"]);
});

test("停止时还有排队的消息：一起丢掉，不再起进程", async () => {
  const s = setup({ resumeId: "r" });
  s.fake.onNotify = () => {};
  let finish!: (r: any) => void;
  s.fake.prompt = () => new Promise((r) => (finish = r));
  s.h.send("一");
  s.h.send("二");
  await until(() => s.fake.methods().includes("session/prompt"));
  const p = s.h.interrupt();
  await tick();
  finish({ stopReason: "cancelled" });
  await p;
  await tick();
  await tick();
  expect(s.ends()).toEqual([{ k: "turnEnd", outcome: "aborted" }]);
  expect(s.fake.connects).toBe(1);
});

test("还在接上时就停止：不发 prompt，turnEnd aborted", async () => {
  const s = setup({ resumeId: "r" });
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  const orig = s.fake.handle.bind(s.fake);
  s.fake.handle = (m, p, l) => (m === "session/resume" ? gate.then(() => ({})) : orig(m, p, l));
  s.h.send("x");
  await until(() => s.fake.methods().includes("session/resume"));
  const p = s.h.interrupt();
  go();
  await p;
  expect(s.fake.methods()).not.toContain("session/prompt");
  expect(s.ends()).toEqual([{ k: "turnEnd", outcome: "aborted" }]);
  expect(s.fake.links[0]!.closed).toBe(true);
});

test("关掉之后：连接关掉，排队的丢掉，不再发事件", async () => {
  const s = setup({ resumeId: "r" });
  s.fake.prompt = () => new Promise(() => {});
  s.h.send("一");
  s.h.send("二");
  await until(() => s.fake.methods().includes("session/prompt"));
  const before = s.events.length;
  s.h.close();
  await tick();
  expect(s.fake.links[0]!.closed).toBe(true);
  expect(s.events.length).toBe(before);
  expect(s.fake.connects).toBe(1);
  s.h.send("三");
  await tick();
  expect(s.fake.connects).toBe(1);
});

test("新对话还在建会话时就停止：排着的那条不再发，turnEnd aborted", async () => {
  const s = setup();
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  const orig = s.fake.handle.bind(s.fake);
  s.fake.handle = (m, p, l) => (m === "session/new" ? gate.then(() => orig(m, p, l)) : orig(m, p, l));
  s.h.send("x");
  await until(() => s.fake.methods().includes("session/new"));
  await s.h.interrupt();
  expect(s.ends()).toEqual([{ k: "turnEnd", outcome: "aborted" }]);
  go();
  await until(() => s.events.some((e) => e.k === "session"));
  await tick();
  expect(s.fake.methods()).toEqual(["session/new"]);
  // 之后的消息照常用这个连接
  s.h.send("y");
  await until(() => s.ends().length === 2);
  expect(s.fake.methods()).toEqual(["session/new", "session/set_mode", "session/prompt"]);
  expect(s.fake.connects).toBe(1);
});

test("session/new 一直不返回时关掉：open 时起的连接也关掉", async () => {
  const s = setup();
  s.fake.handle = (m) => (m === "session/new" ? new Promise(() => {}) : {});
  await until(() => s.fake.methods().includes("session/new"));
  s.h.close();
  expect(s.fake.links[0]!.closed).toBe(true);
});

test("同一个 toolCallId：同一轮里 activity id 相同，换一轮就不同", async () => {
  const s = setup({ resumeId: "r" });
  s.fake.prompt = (_p, l) => {
    l.h.onUpdate({ sessionUpdate: "tool_call", toolCallId: "c1", kind: "execute", title: "ls", status: "pending" });
    l.h.onUpdate({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
    return { stopReason: "end_turn" };
  };
  s.h.send("一");
  await until(() => s.ends().length === 1);
  s.h.send("二");
  await until(() => s.ends().length === 2);
  const ids = (s.events.filter((e) => e.k === "activity") as any[]).map((a) => a.id);
  expect(ids.length).toBe(4);
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).toBe(ids[3]);
  expect(ids[0]).not.toBe(ids[2]);
});

test("拒绝过的工具换了 id 之后仍标 denied", async () => {
  const s = setup({ resumeId: "r", ask: async () => ({ decision: "deny", by: "phone" }) });
  const toolCall = { toolCallId: "c1", kind: "execute", title: "rm" };
  s.fake.prompt = async (_p, l) => {
    await l.h.onPermission({ sessionId: "r", toolCall, options: [{ optionId: "r1", kind: "reject_once", name: "拒绝" }] });
    l.h.onUpdate({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" });
    return { stopReason: "end_turn" };
  };
  s.h.send("x");
  await until(() => s.ends().length === 1);
  const last = s.events.filter((e) => e.k === "activity").at(-1) as any;
  expect(last).toMatchObject({ id: "1:c1", status: "denied" });
});

test("发了 prompt 后停止、agent 不理 cancel：等满时限就关掉这一轮，按已停止收尾，下一条照常", async () => {
  const s = setup({ resumeId: "r", interruptWaitMs: 30 });
  s.fake.prompt = () => new Promise(() => {}); // 永远不回，也不理 cancel
  s.h.send("一");
  await until(() => s.fake.methods().includes("session/prompt"));
  await s.h.interrupt();
  expect(s.fake.notes.map((n) => n.method)).toEqual(["session/cancel"]);
  expect(s.ends()).toEqual([{ k: "turnEnd", outcome: "aborted" }]);
  expect(s.fake.links[0]!.closed).toBe(true);
  s.fake.prompt = () => ({ stopReason: "end_turn" });
  s.h.send("二");
  await until(() => s.ends().length === 2);
  expect(s.ends()[1]).toEqual({ k: "turnEnd", outcome: "done" });
});

test("接上时 resume 卡住又点了停：等满时限按已停止收尾", async () => {
  const s = setup({ resumeId: "r", interruptWaitMs: 30 });
  s.fake.handle = (m) => (m === "session/resume" ? new Promise(() => {}) : {});
  s.h.send("x");
  await until(() => s.fake.methods().includes("session/resume"));
  await s.h.interrupt();
  expect(s.ends()).toEqual([{ k: "turnEnd", outcome: "aborted" }]);
  expect(s.fake.links[0]!.closed).toBe(true);
  expect(s.fake.methods()).not.toContain("session/prompt");
});

test("resume 一直不回：到时限按失败收尾，原因是没有及时回应，连接关掉，下一条照常", async () => {
  const s = setup({ resumeId: "r", prepTimeoutMs: 30 });
  const orig = s.fake.handle.bind(s.fake);
  let hang = true;
  s.fake.handle = (m, p, l) => (m === "session/resume" && hang ? new Promise(() => {}) : orig(m, p, l));
  s.h.send("一");
  await until(() => s.ends().length === 1);
  expect(s.ends()[0]).toEqual({ k: "turnEnd", outcome: "failed", reason: "Antigravity 没有及时回应" });
  expect(s.fake.links[0]!.closed).toBe(true);
  expect(s.fake.methods()).not.toContain("session/prompt");
  expect(s.events.some((e) => e.k === "fatal")).toBe(false);
  hang = false;
  s.h.send("二");
  await until(() => s.ends().length === 2);
  expect(s.ends()[1]).toEqual({ k: "turnEnd", outcome: "done" });
});

test("起进程（initialize）一直不回：到时限按失败收尾，之后连上的连接也关掉", async () => {
  const s = setup({ resumeId: "r", prepTimeoutMs: 30 });
  let late!: (l: AcpLink) => void;
  const realConnect = s.fake.connect;
  let first = true;
  s.fake.connect = (c, cwd, h) => {
    if (!first) return realConnect(c, cwd, h);
    first = false;
    return new Promise<AcpLink>((r) => (late = (l) => r(l)));
  };
  s.h.send("一");
  await until(() => s.ends().length === 1);
  expect(s.ends()[0]).toEqual({ k: "turnEnd", outcome: "failed", reason: "Antigravity 没有及时回应" });
  const stray = new FakeLink(s.fake, { onUpdate: () => {}, onPermission: async () => ({}) });
  late(stray);
  await tick();
  expect(stray.closed).toBe(true);
});

test("set_mode 一直不回（新对话的第一条）：同样到时限按失败收尾", async () => {
  const s = setup({ prepTimeoutMs: 30 });
  const orig = s.fake.handle.bind(s.fake);
  s.fake.handle = (m, p, l) => (m === "session/set_mode" ? new Promise(() => {}) : orig(m, p, l));
  await until(() => s.events.some((e) => e.k === "session"));
  s.h.send("一");
  await until(() => s.ends().length === 1);
  expect(s.ends()[0]).toEqual({ k: "turnEnd", outcome: "failed", reason: "Antigravity 没有及时回应" });
  expect(s.fake.links[0]!.closed).toBe(true);
});

test("prompt 发出去之后跑得久不算超时", async () => {
  const s = setup({ resumeId: "r", prepTimeoutMs: 20 });
  s.fake.prompt = () => new Promise((r) => setTimeout(() => r({ stopReason: "end_turn" }), 80));
  s.h.send("x");
  await until(() => s.ends().length === 1);
  expect(s.ends()[0]).toEqual({ k: "turnEnd", outcome: "done" });
});

test("一轮里的普通报错：原因不重复带“出错了”前缀", async () => {
  const s = setup({ resumeId: "r" });
  s.fake.prompt = () => Promise.reject(new Error("boom"));
  s.h.send("x");
  await until(() => s.ends().length === 1);
  const reason = (s.ends()[0] as any).reason as string;
  expect(reason).not.toContain("出错了");
  expect(reason).toContain("boom");
});

test("resume 时进程退出、stderr 明确说没登录：fatal 提示去登录；只是有 auth 字样的崩溃不算", async () => {
  const want = "电脑上的 Antigravity 还没登录，先在电脑上打开一次 agy 登录";
  for (const [tail, login] of [
    ["退出码 1：Error: not logged in", true],
    ["退出码 2：refreshing oauth token\npanic", false],
  ] as const) {
    const s = setup({ resumeId: "r" });
    s.fake.handle = (m, _p, l) => {
      if (m === "session/resume") {
        setTimeout(() => l.exit(tail), 1);
        return new Promise(() => {});
      }
      return {};
    };
    s.h.send("x");
    await until(() => s.events.some((e) => e.k === "fatal" || e.k === "turnEnd"));
    if (login) expect(s.events.filter((e) => e.k !== "session")).toEqual([{ k: "fatal", reason: want }]);
    else expect(s.ends()).toEqual([{ k: "turnEnd", outcome: "failed", reason: "Antigravity 中途退出了" }]);
  }
});

test("新对话第一轮 agent 没存下来：下一条消息前面补上前情提要，之后不再重复补", async () => {
  const s = setup();
  s.fake.prompt = (p, l) => {
    l.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "记住了" } });
    return { stopReason: "end_turn" };
  };
  s.fake.forget = true;
  s.h.send("暗号是 MANGO");
  await until(() => s.ends().length === 1);
  s.fake.forget = false;
  s.h.send("暗号是什么");
  await until(() => s.ends().length === 2);
  const prompts = s.fake.calls.filter((c) => c.method === "session/prompt").map((c) => c.params.prompt[0].text as string);
  expect(prompts[0]).toBe("暗号是 MANGO");
  expect(prompts[1]).toContain("用户：暗号是 MANGO\n你：记住了");
  expect(prompts[1]!.endsWith("暗号是什么")).toBe(true);
  // 第三条：补过的那轮已经随第二条存下来了，不再补
  s.h.send("再说一遍");
  await until(() => s.ends().length === 3);
  const p3 = s.fake.calls.filter((c) => c.method === "session/prompt").map((c) => c.params.prompt[0].text as string)[2];
  expect(p3).toBe("再说一遍");
  // 重放的内容不转给手机
  expect(JSON.stringify(s.events)).not.toContain("旧回复");
});

test("load 不支持或出错：退回 resume，原话照发", async () => {
  const s = setup({ resumeId: "r" });
  const orig = s.fake.handle.bind(s.fake);
  s.fake.handle = (m, p, l) => (m === "session/load" ? Promise.reject(new Error("Method not found")) : orig(m, p, l));
  s.h.send("一");
  await until(() => s.ends().length === 1);
  s.h.send("二");
  await until(() => s.ends().length === 2);
  expect(s.fake.methods().slice(3)).toEqual(["session/load", "session/resume", "session/set_mode", "session/prompt"]);
  expect(s.fake.calls.at(-1)!.params.prompt[0].text).toBe("二");
  expect(s.ends()[1]).toEqual({ k: "turnEnd", outcome: "done" });
});

test("前情提要：太长时只留最近的几轮，单条回复截断", () => {
  expect(recapPrefix([])).toBe("");
  const long = "字".repeat(5000);
  const r = recapPrefix([
    { user: "最早", reply: long },
    { user: "第二", reply: long },
    { user: "第三", reply: long },
    { user: "第四", reply: long },
    { user: "最近", reply: long },
  ]);
  expect(r).toContain("用户：最近");
  expect(r).not.toContain("用户：最早");
  expect(r).toContain("…");
  expect(r.length).toBeLessThan(9000);
});

describe("ACP 全部放行（bypass）和中途换模式", () => {
  test("pickMode：bypass 优先登记表值，否则按 bypass|yolo|auto|full|dangerous 猜", () => {
    const opt = {
      id: "mode",
      category: "mode",
      options: [
        { value: "default", name: "Default" },
        { value: "accept-edits", name: "Accept Edits" },
        { value: "yolo-mode", name: "YOLO" },
      ],
    };
    expect(pickMode(opt, "bypass", { ask: "default", edits: "accept-edits", bypass: "auto" })).toBe("yolo-mode");
    const opt2 = {
      id: "mode",
      category: "mode",
      options: [
        { value: "default", name: "Default" },
        { value: "auto", name: "Auto" },
      ],
    };
    expect(pickMode(opt2, "bypass", { ask: "default", edits: "accept-edits", bypass: "auto" })).toBe("auto");
  });

  test("bypass 下权限请求自动选 allow_once（绝不选 allow_always），不打扰手机", async () => {
    const s = setup({ mode: "bypass" });
    let ans1: any;
    let ans2: any;
    s.fake.prompt = async (_p, l) => {
      ans1 = await l.h.onPermission({
        sessionId: "s-1",
        toolCall: { toolCallId: "c1", kind: "execute", title: "rm -rf tmp" },
        options: [
          { optionId: "always", kind: "allow_always", name: "始终允许" },
          { optionId: "once", kind: "allow_once", name: "仅此一次" },
          { optionId: "rej", kind: "reject_once", name: "拒绝" },
        ],
      });
      // 只有 allow_always 没有 allow_once 时：不自动选 allow_always，退回问手机
      ans2 = await l.h.onPermission({
        sessionId: "s-1",
        toolCall: { toolCallId: "c2", kind: "execute", title: "echo hi" },
        options: [
          { optionId: "always", kind: "allow_always", name: "始终允许" },
          { optionId: "rej", kind: "reject_once", name: "拒绝" },
        ],
      });
      return { stopReason: "end_turn" };
    };
    s.h.send("跑吧");
    await until(() => s.ends().length === 1);
    expect(s.fake.calls.find((c) => c.method === "session/set_mode")?.params).toEqual({ sessionId: "s1", modeId: "auto" });
    expect(ans1).toEqual({ outcome: { outcome: "selected", optionId: "once" } });
    expect(s.asks.length).toBe(1);
    expect(ans2).toEqual({ outcome: { outcome: "cancelled" } });
  });

  test("中途 configure({ mode: 'bypass' }) 下一轮生效（set_mode 和自动放行）", async () => {
    const s = setup({ mode: "ask", resumeId: "r" });
    let ans: any;
    let round = 0;
    s.fake.prompt = async (_p, l) => {
      round++;
      if (round === 2) {
        ans = await l.h.onPermission({
          sessionId: "r",
          toolCall: { toolCallId: "c1", kind: "execute", title: "ls" },
          options: [
            { optionId: "once", kind: "allow_once", name: "允许" },
            { optionId: "rej", kind: "reject_once", name: "拒绝" },
          ],
        });
      }
      return { stopReason: "end_turn" };
    };
    s.h.send("第一句");
    await until(() => s.ends().length === 1);
    s.h.configure?.({ mode: "bypass" });
    s.h.send("第二句");
    await until(() => s.ends().length === 2);
    const setModes = s.fake.calls.filter((c) => c.method === "session/set_mode").map((c) => c.params.modeId);
    expect(setModes).toEqual(["default", "auto"]);
    expect(ans).toEqual({ outcome: { outcome: "selected", optionId: "once" } });
    expect(s.asks.length).toBe(0);
  });
});

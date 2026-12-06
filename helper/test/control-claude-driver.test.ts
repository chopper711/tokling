// Claude 驱动：用假的 query 代替 SDK，不起真的 claude
import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "../src/control/agent";
import { makeClaudeDriver } from "../src/control/claude-driver";
import type { ApprovalOutcome, ChatMode } from "../src/types";

const tick = () => new Promise((r) => setTimeout(r, 5));

/** 假的 query：能往里推 SDK 消息、能让它抛错，能看到它收到的输入和 options */
function fakeQuery() {
  const queue: unknown[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  let error: Error | null = null;
  const st = {
    calls: 0,
    options: undefined as any,
    inputs: [] as any[],
    promptDone: false,
    interrupted: 0,
    closed: 0,
    permissionModes: [] as string[],
  };
  const poke = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  const query = ((params: { prompt: AsyncIterable<unknown>; options?: unknown }) => {
    st.calls++;
    st.options = params.options;
    (async () => {
      for await (const m of params.prompt) st.inputs.push(m);
      st.promptDone = true;
    })();
    const gen = (async function* () {
      while (true) {
        if (queue.length) {
          yield queue.shift();
          continue;
        }
        if (error) throw error;
        if (ended) return;
        await new Promise<void>((r) => (wake = r));
      }
    })();
    return Object.assign(gen, {
      setPermissionMode: async (mode: string) => {
        st.permissionModes.push(mode);
      },
      interrupt: async () => {
        st.interrupted++;
      },
      close: () => {
        st.closed++;
        ended = true;
        poke();
      },
    });
  }) as any;
  return {
    query,
    st,
    push(m: unknown) {
      queue.push(m);
      poke();
    },
    fail(e: Error) {
      error = e;
      poke();
    },
    /** 进程自己退出了：迭代正常结束，但驱动没调 close */
    end() {
      ended = true;
      poke();
    },
  };
}

function setup(o: { mode?: ChatMode; resumeId?: string; bin?: string | null; env?: Record<string, string | undefined>; ask?: (a: any) => Promise<ApprovalOutcome> } = {}) {
  const f = fakeQuery();
  const events: AgentEvent[] = [];
  const asked: any[] = [];
  const driver = makeClaudeDriver({
    bin: () => (o.bin === undefined ? "/usr/local/bin/claude" : o.bin),
    query: f.query,
    env: o.env ?? { PATH: "/usr/bin", HOME: "/tmp/x" },
  });
  const h = driver.open({
    cwd: "/Users/x/proj",
    mode: o.mode ?? "ask",
    ...(o.resumeId ? { resumeId: o.resumeId } : {}),
    onEvent: (e) => events.push(e),
    ask: async (a) => {
      asked.push(a);
      return o.ask ? o.ask(a) : { decision: "allow", by: "dev1" };
    },
  });
  return { f, events, asked, h, driver };
}

function canUse(s: ReturnType<typeof setup>, tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return s.f.st.options.canUseTool(tool, input, { signal: new AbortController().signal, toolUseID: "tu_1", requestId: "r1", ...extra });
}

describe("open 传给 query 的 options", () => {
  test("每一步都问我 → default；没有 resumeId 不带 resume", () => {
    const s = setup({ mode: "ask" });
    const o = s.f.st.options;
    expect(s.driver.tool).toBe("claude");
    expect(o.permissionMode).toBe("default");
    expect(o.cwd).toBe("/Users/x/proj");
    expect(o.pathToClaudeCodeExecutable).toBe("/usr/local/bin/claude");
    expect(o.settingSources).toEqual(["user", "project", "local"]);
    expect(o.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
    expect("resume" in o).toBe(false);
    expect(typeof o.canUseTool).toBe("function");
  });

  test("改文件不用问 → acceptEdits；有 resumeId 带 resume", () => {
    const s = setup({ mode: "edits", resumeId: "sess-9" });
    expect(s.f.st.options.permissionMode).toBe("acceptEdits");
    expect(s.f.st.options.resume).toBe("sess-9");
  });

  test("env 加 TOKENPET_MANAGED=1、删 CLAUDE_CODE_CHILD_SESSION，其余照传，不改传入的对象", () => {
    const env = { PATH: "/usr/bin", CLAUDE_CODE_CHILD_SESSION: "1", FOO: "bar" };
    const s = setup({ env });
    const e = s.f.st.options.env;
    expect(e.TOKENPET_MANAGED).toBe("1");
    expect("CLAUDE_CODE_CHILD_SESSION" in e).toBe(false);
    expect(e.FOO).toBe("bar");
    expect(e.PATH).toBe("/usr/bin");
    expect(env.CLAUDE_CODE_CHILD_SESSION).toBe("1");
  });
});

test("bin 返回 null → fatal，query 没被调", async () => {
  const s = setup({ bin: null });
  await tick();
  expect(s.f.st.calls).toBe(0);
  expect(s.events).toEqual([{ k: "fatal", reason: "电脑上没找到 Claude Code" }]);
  // 这个句柄上的操作都不抛
  s.h.send("hi");
  await s.h.interrupt();
  s.h.close();
});

describe("输出翻译", () => {
  test("init → session 事件带 id", async () => {
    const s = setup();
    s.f.push({ type: "system", subtype: "init", session_id: "abc-123", cwd: "/Users/x/proj" });
    await tick();
    expect(s.events).toEqual([{ k: "session", id: "abc-123" }]);
  });

  test("assistant 文本 → text；tool_use → activity running；tool_result → 同 id 的 ok / error", async () => {
    const s = setup();
    s.f.push({
      type: "assistant",
      parent_tool_use_id: null,
      session_id: "s",
      message: {
        content: [
          { type: "text", text: "我先看看目录" },
          { type: "tool_use", id: "tu_a", name: "Bash", input: { command: "ls -la\npwd" } },
          { type: "tool_use", id: "tu_b", name: "Read", input: { file_path: "/a/b.ts" } },
        ],
      },
    });
    s.f.push({
      type: "user",
      parent_tool_use_id: null,
      session_id: "s",
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tu_a", content: "ok" },
          { type: "tool_result", tool_use_id: "tu_b", content: "没有这个文件", is_error: true },
        ],
      },
    });
    await tick();
    expect(s.events).toEqual([
      { k: "text", text: "我先看看目录" },
      { k: "activity", kind: "shell", summary: "ls -la pwd", status: "running", id: "tu_a" },
      { k: "activity", kind: "read", summary: '{"file_path":"/a/b.ts"}', status: "running", id: "tu_b" },
      { k: "activity", kind: "shell", summary: "ls -la pwd", status: "ok", id: "tu_a", detail: "ok", detailKind: "output", detailMax: 16000, exitCode: 0 },
      { k: "activity", kind: "read", summary: '{"file_path":"/a/b.ts"}', status: "error", id: "tu_b", detail: "没有这个文件", detailKind: "output", detailMax: 16000 },
    ]);
  });

  test("activity 的 summary 截到 200 字，密钥被遮", async () => {
    const s = setup();
    s.f.push({
      type: "assistant",
      parent_tool_use_id: null,
      message: { content: [{ type: "tool_use", id: "tu_c", name: "Bash", input: { command: "API_KEY=sk-abcdefgh12345678 " + "x".repeat(1000) } }] },
    });
    await tick();
    const a = s.events[0] as Extract<AgentEvent, { k: "activity" }>;
    expect(a.summary.length).toBeLessThanOrEqual(200);
    expect(a.summary).not.toContain("sk-abcdefgh12345678");
  });

  test("result success → turnEnd done；interrupt 之后的 result → aborted；error 子类型 → failed 带 reason", async () => {
    const s = setup();
    s.h.send("一");
    s.f.push({ type: "result", subtype: "success", is_error: false, result: "好了" });
    await tick();
    s.h.send("二");
    s.h.send("三");
    await s.h.interrupt();
    expect(s.f.st.interrupted).toBe(1);
    s.f.push({ type: "result", subtype: "error_during_execution", is_error: true, errors: [] });
    s.f.push({ type: "result", subtype: "error_max_turns", is_error: true, errors: ["轮数用完了"] });
    await tick();
    expect(s.events).toEqual([
      { k: "turnEnd", outcome: "done" },
      { k: "turnEnd", outcome: "aborted" },
      { k: "turnEnd", outcome: "failed", reason: "轮数用完了" },
    ]);
  });
});

describe("输入", () => {
  test("send 两次 → 假 query 的输入里按顺序有两条", async () => {
    const s = setup();
    s.h.send("第一句");
    s.h.send("第二句");
    await tick();
    expect(s.f.st.inputs).toEqual([
      { type: "user", message: { role: "user", content: "第一句" }, parent_tool_use_id: null, session_id: "", origin: { kind: "human" } },
      { type: "user", message: { role: "user", content: "第二句" }, parent_tool_use_id: null, session_id: "", origin: { kind: "human" } },
    ]);
  });

  test("close 结束输入并调 q.close；之后再 send 不抛", async () => {
    const s = setup();
    s.h.send("一");
    s.h.close();
    await tick();
    expect(s.f.st.closed).toBe(1);
    expect(s.f.st.promptDone).toBe(true);
    s.h.send("二");
    await tick();
    expect(s.f.st.inputs.length).toBe(1);
    // 关掉之后迭代正常结束，不算出错
    expect(s.events.some((e) => e.k === "fatal")).toBe(false);
  });
});

describe("canUseTool", () => {
  const SUG = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls:*" }], behavior: "allow", destination: "session" }];

  test("allow → allow + 原样的 updatedInput；ask 拿到的待批准", async () => {
    const s = setup({ ask: async () => ({ decision: "allow", by: "d" }) });
    const input = { command: "ls" };
    const r = await canUse(s, "Bash", input, { suggestions: SUG });
    expect(r).toEqual({ behavior: "allow", updatedInput: input });
    expect(s.asked).toEqual([{ tool: "Bash", kind: "shell", title: "要运行命令", detail: "ls", canAllowForSession: true, project: "proj" }]);
    expect(s.events).toEqual([]);
  });

  test("allowSession → 带上 suggestions；没有 suggestions 就不加", async () => {
    const s = setup({ ask: async () => ({ decision: "allowSession", by: "d" }) });
    expect(await canUse(s, "Bash", { command: "ls" }, { suggestions: SUG })).toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
      updatedPermissions: SUG,
    });
    expect(await canUse(s, "Bash", { command: "ls" })).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
  });

  test("deny → 拒绝，并发同 id 的 denied", async () => {
    const s = setup({ ask: async () => ({ decision: "deny", by: "d" }) });
    expect(await canUse(s, "Bash", { command: "rm -rf x" })).toEqual({ behavior: "deny", message: "用户在手机上拒绝了" });
    expect(s.events).toEqual([{ k: "activity", kind: "shell", summary: "rm -rf x", status: "denied", id: "tu_1" }]);
  });

  test("none → 拒绝（没有人处理）", async () => {
    const s = setup({ ask: async () => ({ decision: "none", reason: "offline" }) });
    expect(await canUse(s, "Write", { file_path: "/a" })).toEqual({ behavior: "deny", message: "没有人处理这次请求" });
    expect(s.events).toEqual([{ k: "activity", kind: "edit", summary: "/a", status: "denied", id: "tu_1" }]);
  });

  test("ask 抛错 → 按 none 拒绝", async () => {
    const s = setup({
      ask: async () => {
        throw new Error("炸了");
      },
    });
    expect(await canUse(s, "Bash", { command: "ls" })).toEqual({ behavior: "deny", message: "没有人处理这次请求" });
    expect(s.events.map((e) => (e as any).status)).toEqual(["denied"]);
  });

  test("被拒绝之后 SDK 回的 tool_result 不把 denied 改成 error", async () => {
    const s = setup({ ask: async () => ({ decision: "deny", by: "d" }) });
    await canUse(s, "Bash", { command: "rm x" });
    s.f.push({
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: "用户在手机上拒绝了", is_error: true }] },
    });
    await tick();
    expect(s.events.map((e) => (e as any).status)).toEqual(["denied"]);
  });

  test("AskUserQuestion 和 ExitPlanMode 直接拒绝，不调 ask", async () => {
    const s = setup();
    const msg = "用户在手机上，看不到选项。请直接用文字把问题和选项写出来，等用户回复。";
    expect(await canUse(s, "AskUserQuestion", { questions: [] })).toEqual({ behavior: "deny", message: msg });
    expect(await canUse(s, "ExitPlanMode", { plan: "x" })).toEqual({ behavior: "deny", message: msg });
    expect(s.asked).toEqual([]);
  });

  test("给 ask 的 detail：5 万字截到 2000，密钥被遮，多行保留换行", async () => {
    const s = setup();
    await canUse(s, "Bash", { command: "echo " + "a".repeat(50_000) });
    await canUse(s, "Bash", { command: "API_KEY=sk-abcdefgh12345678 curl x" });
    await canUse(s, "Bash", { command: "cd /tmp\nls" });
    expect(s.asked[0].detail.length).toBeLessThanOrEqual(2000);
    expect(s.asked[1].detail).not.toContain("sk-abcdefgh12345678");
    expect(s.asked[2].detail).toBe("cd /tmp\nls");
  });
});

describe("出错", () => {
  test("B7 Write 的活动摘要只有路径，批准内容才带文件内容", async () => {
    const s = setup();
    s.f.push({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "tu_w", name: "Write", input: { file_path: "/a/b.ts", content: "机密内容\n第二行" } }] },
    });
    await tick();
    const act = s.events.find((e) => e.k === "activity") as any;
    expect(act.summary).toBe("/a/b.ts");
    await canUse(s, "Write", { file_path: "/a/b.ts", content: "机密内容" });
    expect(s.asked.at(-1)!.detail).toBe("/a/b.ts\n机密内容");
  });

  test('query 迭代抛 "401 Unauthorized" → fatal，文案是没登录那句', async () => {
    const s = setup();
    s.f.fail(new Error("401 Unauthorized"));
    await tick();
    expect(s.events).toEqual([{ k: "fatal", reason: "Claude Code 没登录，在电脑的终端里运行 claude 登录" }]);
  });

  test("其他错误 → 出错了 + 原文前 200 字", async () => {
    const s = setup();
    s.f.fail(new Error("进程崩了" + "z".repeat(500)));
    await tick();
    const e = s.events[0] as Extract<AgentEvent, { k: "fatal" }>;
    expect(e.k).toBe("fatal");
    expect(e.reason).toBe("Claude Code 出错了：" + ("进程崩了" + "z".repeat(500)).slice(0, 200));
  });

  test("没调 close 迭代就结束了 → fatal", async () => {
    const s = setup();
    s.f.push({ type: "result", subtype: "success" });
    s.f.end();
    await tick();
    expect(s.events).toEqual([{ k: "turnEnd", outcome: "done" }, { k: "fatal", reason: "Claude Code 意外退出了" }]);
  });

  test("close 之后迭代抛错不发 fatal", async () => {
    const s = setup();
    s.h.close();
    s.f.fail(new Error("aborted"));
    await tick();
    expect(s.events).toEqual([]);
  });
});

describe("审阅后的修复", () => {
  test("1. 不支持的权限模式 → fatal，不调 query（constructor）", async () => {
    const s = setup({ mode: "constructor" as any });
    await tick();
    expect(s.f.st.calls).toBe(0);
    expect(s.events).toEqual([{ k: "fatal", reason: "不支持的权限模式" }]);
  });

  test("1. 不支持的权限模式 → fatal，不调 query（bypassPermissions）", async () => {
    const s = setup({ mode: "bypassPermissions" as any });
    await tick();
    expect(s.f.st.calls).toBe(0);
    expect(s.events).toEqual([{ k: "fatal", reason: "不支持的权限模式" }]);
  });

  test("2. allowSession 只留 addRules + allow，destination 一律改成 session", async () => {
    const s = setup({ ask: async () => ({ decision: "allowSession", by: "d" }) });
    const sug = [
      { type: "setMode", mode: "bypassPermissions", destination: "session" },
      { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls:*" }], behavior: "allow", destination: "userSettings" },
      { type: "addRules", rules: [{ toolName: "Bash" }], behavior: "deny", destination: "session" },
      { type: "replaceRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" },
      { type: "removeRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "session" },
      { type: "addDirectories", directories: ["/"], destination: "session" },
    ];
    expect(await canUse(s, "Bash", { command: "ls" }, { suggestions: sug })).toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
      updatedPermissions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls:*" }], behavior: "allow", destination: "session" }],
    });
    // 原来的建议对象没被改
    expect(sug[1]!.destination).toBe("userSettings");
  });

  test("2. 建议全被丢掉 → 不带 updatedPermissions", async () => {
    const s = setup({ ask: async () => ({ decision: "allowSession", by: "d" }) });
    const r = await canUse(s, "Bash", { command: "ls" }, {
      suggestions: [{ type: "setMode", mode: "bypassPermissions", destination: "session" }, { type: "addDirectories", directories: ["/"], destination: "userSettings" }],
    });
    expect(r).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
    expect("updatedPermissions" in r).toBe(false);
  });

  test("3. success 但 is_error → failed，reason 翻成人话", async () => {
    const s = setup();
    s.h.send("hi");
    s.f.push({ type: "result", subtype: "success", is_error: true, result: "Invalid API key · Please run /login" });
    s.f.push({ type: "result", subtype: "success", is_error: true, result: "API Error: 500 overloaded" });
    await tick();
    expect(s.events).toEqual([
      { k: "turnEnd", outcome: "failed", reason: "Claude Code 没登录，在电脑的终端里运行 claude 登录" },
      { k: "turnEnd", outcome: "failed", reason: "Claude Code 出错了：API Error: 500 overloaded" },
    ]);
  });

  test("4. 用户消息带 origin: human", async () => {
    const s = setup();
    s.h.send("你好");
    await tick();
    expect(s.f.st.inputs[0].origin).toEqual({ kind: "human" });
  });

  test("5. 空闲时 interrupt 不影响下一轮的结局", async () => {
    const s = setup();
    await s.h.interrupt();
    s.h.send("hi");
    s.f.push({ type: "result", subtype: "error_max_turns", is_error: true, errors: ["轮数用完了"] });
    await tick();
    expect(s.events).toEqual([{ k: "turnEnd", outcome: "failed", reason: "轮数用完了" }]);
  });

  test("5. 一轮结束后再 interrupt 也不影响下一轮", async () => {
    const s = setup();
    s.h.send("一");
    s.f.push({ type: "result", subtype: "success", is_error: false });
    await tick();
    await s.h.interrupt();
    s.h.send("二");
    s.f.push({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["炸了"] });
    await tick();
    expect(s.events).toEqual([
      { k: "turnEnd", outcome: "done" },
      { k: "turnEnd", outcome: "failed", reason: "炸了" },
    ]);
  });

  test("6. 子代理里的工具被拒绝 → 不发 denied，之后同 id 的 tool_result 也不受影响", async () => {
    const s = setup({ ask: async () => ({ decision: "deny", by: "d" }) });
    expect(await canUse(s, "Bash", { command: "rm x" }, { agentID: "agent-1" })).toEqual({ behavior: "deny", message: "用户在手机上拒绝了" });
    expect(s.events).toEqual([]);
    // 主线程恰好有同 id 的调用（假设）：结果照常发，说明 denied 集合里没留这个 id
    s.f.push({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "tu_1", name: "Bash", input: { command: "ls" } }] } });
    s.f.push({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", is_error: true }] } });
    await tick();
    expect(s.events.map((e) => (e as any).status)).toEqual(["running", "error"]);
  });

  test("7. AskUserQuestion 被直接拒绝 → 那条活动是 denied，不落成 error", async () => {
    const s = setup();
    s.f.push({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "tu_1", name: "AskUserQuestion", input: { questions: [] } }] } });
    await tick();
    await canUse(s, "AskUserQuestion", { questions: [] });
    s.f.push({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", is_error: true }] } });
    await tick();
    expect(s.events.map((e) => [(e as any).id, (e as any).status])).toEqual([
      ["tu_1", "running"],
      ["tu_1", "denied"],
    ]);
    expect(s.asked).toEqual([]);
  });
});

describe("全部放行（bypass）、中途换模式和实际模型", () => {
  test("bypass 传 permissionMode: bypassPermissions 且 allowDangerouslySkipPermissions: true", () => {
    const s = setup({ mode: "bypass" });
    expect(s.f.st.options.permissionMode).toBe("bypassPermissions");
    expect(s.f.st.options.allowDangerouslySkipPermissions).toBe(true);
  });

  test("bypass 下 canUseTool 直接放行普通工具、不问手机，提问工具照旧拒绝", async () => {
    const s = setup({ mode: "bypass" });
    const allow = await canUse(s, "Bash", { command: "rm -rf /tmp/x" });
    expect(allow).toEqual({ behavior: "allow", updatedInput: { command: "rm -rf /tmp/x" } });
    expect(s.asked).toEqual([]);

    const deny = await canUse(s, "AskUserQuestion", { questions: [] });
    expect(deny.behavior).toBe("deny");
    expect(s.asked).toEqual([]);
  });

  test("中途 configure({ mode }) 调 setPermissionMode 并同步 canUseTool 行为", async () => {
    const s = setup({ mode: "ask" });
    expect(s.f.st.options.allowDangerouslySkipPermissions).toBe(true);
    s.h.configure?.({ mode: "bypass" });
    expect(s.f.st.permissionModes).toEqual(["bypassPermissions"]);
    // 切到 bypass 后不再问手机
    expect(await canUse(s, "Bash", { command: "ls" })).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
    expect(s.asked).toEqual([]);

    // 切回 ask 后恢复问手机
    s.h.configure?.({ mode: "ask" });
    expect(s.f.st.permissionModes).toEqual(["bypassPermissions", "default"]);
    await canUse(s, "Bash", { command: "ls" });
    expect(s.asked.length).toBe(1);
  });

  test("system/init 带 model 时在 session 之前发出 model 事件", async () => {
    const s = setup({ mode: "ask" });
    const orig = console.log;
    console.log = () => {};
    try {
      s.f.push({ type: "system", subtype: "init", session_id: "sess-1", model: "claude-opus-5-5" });
      await tick();
      expect(s.events).toEqual([
        { k: "model", model: "claude-opus-5-5" },
        { k: "session", id: "sess-1" },
      ]);
    } finally {
      console.log = orig;
    }
  });
});

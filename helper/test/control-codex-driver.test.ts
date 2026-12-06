// Codex 驱动：用假的 JSON-RPC 通道验证握手、排队、通知翻译、批准、退出。不起真的 codex
import { describe, expect, test } from "bun:test";
import type { AgentEvent } from "../src/control/agent";
import { makeCodexDriver, type RpcPipe } from "../src/control/codex-driver";
import type { ApprovalOutcome, ChatMode } from "../src/types";
import { VERSION } from "../src/version";

type Ask = Parameters<Parameters<ReturnType<typeof makeCodexDriver>["open"]>[0]["ask"]>[0];

function fakePipe() {
  const written: any[] = [];
  let lineFn: (l: string) => void = () => {};
  let exitFn: (r: string) => void = () => {};
  let killed = 0;
  const pipe: RpcPipe = {
    write: (l) => written.push(JSON.parse(l)),
    onLine: (fn) => (lineFn = fn),
    onExit: (fn) => (exitFn = fn),
    kill: () => {
      killed++;
    },
  };
  return {
    pipe,
    written,
    push: (o: unknown) => lineFn(typeof o === "string" ? o : JSON.stringify(o)),
    exit: (r: string) => exitFn(r),
    killed: () => killed,
    methods: () => written.map((m) => m.method ?? `reply:${m.id}`),
    last: (method: string) => [...written].reverse().find((m) => m.method === method),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(o: { mode?: ChatMode; resumeId?: string; ask?: (a: Ask) => Promise<ApprovalOutcome>; bin?: string | null } = {}) {
  const p = fakePipe();
  const events: AgentEvent[] = [];
  const asks: Ask[] = [];
  let spawned: { bin: string; env: Record<string, string | undefined> } | null = null;
  const env = { HOME: "/tmp/x", CODEX_HOME: "/tmp/x/.codex" };
  const driver = makeCodexDriver({
    bin: () => (o.bin === undefined ? "/opt/bin/codex" : o.bin),
    spawn: (bin, e) => {
      spawned = { bin, env: e };
      return p.pipe;
    },
    env,
  });
  const h = driver.open({
    cwd: "/work/proj",
    mode: o.mode ?? "ask",
    resumeId: o.resumeId,
    onEvent: (e) => events.push(e),
    ask: async (a) => {
      asks.push(a);
      return o.ask ? o.ask(a) : { decision: "allow", by: "phone" };
    },
  });
  return { ...p, events, asks, h, driver, spawned: () => spawned, env };
}

/** 回复握手：initialize → thread/start（或 resume） */
async function handshake(s: ReturnType<typeof setup>, threadId = "th-1") {
  await tick();
  s.push({ jsonrpc: "2.0", id: s.last("initialize").id, result: { userAgent: "codex" } });
  await tick();
  const t = s.last("thread/start") ?? s.last("thread/resume");
  s.push({ jsonrpc: "2.0", id: t.id, result: { thread: { id: threadId } } });
  await tick();
}

/** 回复最近一次 turn/start */
async function startTurn(s: ReturnType<typeof setup>, turnId: string) {
  s.push({ jsonrpc: "2.0", id: s.last("turn/start").id, result: { turn: { id: turnId, status: "inProgress" } } });
  await tick();
}

const completeTurn = async (s: ReturnType<typeof setup>, turnId: string, status = "completed", error: unknown = null) => {
  s.push({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "th-1", turn: { id: turnId, status, error } } });
  await tick();
};

describe("握手", () => {
  test("依次写出 initialize、initialized（没有 id）、thread/start；ask 模式是 untrusted", async () => {
    const s = setup();
    expect(s.spawned()).toEqual({ bin: "/opt/bin/codex", env: s.env });
    const init = s.last("initialize");
    expect(init.jsonrpc).toBe("2.0");
    expect(init.params).toEqual({ clientInfo: { name: "tokenpet", title: "Tokling", version: VERSION }, capabilities: null });
    expect(s.methods()).toEqual(["initialize"]);
    await handshake(s);
    expect(s.methods()).toEqual(["initialize", "initialized", "thread/start"]);
    expect(s.written[1].id).toBeUndefined();
    expect(s.last("thread/start").params).toEqual({ cwd: "/work/proj", approvalPolicy: "untrusted", sandbox: "workspace-write" });
  });

  test("edits 模式是 on-request，沙箱仍是 workspace-write", async () => {
    const s = setup({ mode: "edits" });
    await handshake(s);
    expect(s.last("thread/start").params).toEqual({ cwd: "/work/proj", approvalPolicy: "on-request", sandbox: "workspace-write" });
  });

  test("有 resumeId → thread/resume 带 threadId", async () => {
    const s = setup({ resumeId: "th-old" });
    await handshake(s, "th-old");
    expect(s.last("thread/start")).toBeUndefined();
    expect(s.last("thread/resume").params).toEqual({ threadId: "th-old", cwd: "/work/proj", approvalPolicy: "untrusted", sandbox: "workspace-write" });
    expect(s.events).toEqual([{ k: "session", id: "th-old" }]);
  });

  test("thread/start 的回复 → session 事件", async () => {
    const s = setup();
    await handshake(s, "th-9");
    expect(s.events).toEqual([{ k: "session", id: "th-9" }]);
  });

  test("thread/start 回了错误 → fatal，杀掉子进程", async () => {
    const s = setup();
    await tick();
    s.push({ jsonrpc: "2.0", id: s.last("initialize").id, result: {} });
    await tick();
    s.push({ jsonrpc: "2.0", id: s.last("thread/start").id, error: { code: -1, message: "bad cwd" } });
    await tick();
    expect(s.events).toEqual([{ k: "fatal", reason: "Codex 没能开始会话：bad cwd" }]);
    expect(s.killed()).toBe(1);
    s.exit("退出码 1");
    await tick();
    expect(s.events.length).toBe(1);
  });

  test("不认识的 mode → fatal，不起子进程", async () => {
    const s = setup({ mode: "bypassPermissions" as ChatMode });
    await tick();
    expect(s.spawned()).toBeNull();
    expect(s.events).toEqual([{ k: "fatal", reason: "不支持的权限模式" }]);
  });

  test("bin 返回 null → fatal，没有 spawn", async () => {
    const s = setup({ bin: null });
    await tick();
    expect(s.spawned()).toBeNull();
    expect(s.events).toEqual([{ k: "fatal", reason: "电脑上没找到 codex，先装好 Codex 命令行" }]);
    s.h.send("你好");
    s.h.close();
    await s.h.interrupt();
  });
});

describe("发消息排队", () => {
  test("线程建好前 send → 建好后才写出 turn/start；一轮没结束再 send → turn/completed 之后才写出第二个", async () => {
    const s = setup();
    s.h.send("第一句");
    await tick();
    expect(s.last("turn/start")).toBeUndefined();
    await handshake(s);
    expect(s.last("turn/start").params).toEqual({ threadId: "th-1", input: [{ type: "text", text: "第一句", text_elements: [] }] });
    await startTurn(s, "tu-1");
    s.h.send("第二句");
    await tick();
    expect(s.written.filter((m) => m.method === "turn/start").length).toBe(1);
    await completeTurn(s, "tu-1");
    const starts = s.written.filter((m) => m.method === "turn/start");
    expect(starts.length).toBe(2);
    expect(starts[1].params.input[0].text).toBe("第二句");
    expect(s.events).toContainEqual({ k: "turnEnd", outcome: "done" });
  });

  test("turn/start 回了错误 → turnEnd failed，排队的下一句接着发", async () => {
    const s = setup();
    await handshake(s);
    s.h.send("一");
    s.h.send("二");
    await tick();
    s.push({ jsonrpc: "2.0", id: s.last("turn/start").id, error: { code: -32600, message: "turn busy" } });
    await tick();
    expect(s.events).toContainEqual({ k: "turnEnd", outcome: "failed", reason: "turn busy" });
    expect(s.last("turn/start").params.input[0].text).toBe("二");
  });
});

describe("通知翻译", () => {
  const item = async (s: ReturnType<typeof setup>, phase: "started" | "completed", it: object) => {
    s.push({ jsonrpc: "2.0", method: `item/${phase}`, params: { threadId: "th-1", turnId: "tu-1", item: it } });
    await tick();
  };

  test("agentMessage 完成 → text", async () => {
    const s = setup();
    await handshake(s);
    await item(s, "completed", { type: "agentMessage", id: "m1", text: "好了" });
    expect(s.events.at(-1)).toEqual({ k: "text", text: "好了", id: "m1" });
  });

  test("commandExecution：开始 running，完成 ok；退出码非 0 → error；declined → denied", async () => {
    const s = setup();
    await handshake(s);
    await item(s, "started", { type: "commandExecution", id: "c1", command: "ls -la", status: "inProgress", exitCode: null });
    expect(s.events.at(-1)).toEqual({ k: "activity", kind: "shell", summary: "ls -la", status: "running", id: "c1" });
    await item(s, "completed", { type: "commandExecution", id: "c1", command: "ls -la", status: "completed", exitCode: 0 });
    expect(s.events.at(-1)).toEqual({ k: "activity", kind: "shell", summary: "ls -la", status: "ok", id: "c1", exitCode: 0 });
    await item(s, "completed", { type: "commandExecution", id: "c2", command: "false", status: "completed", exitCode: 1 });
    expect(s.events.at(-1)).toMatchObject({ status: "error", id: "c2" });
    await item(s, "completed", { type: "commandExecution", id: "c3", command: "rm x", status: "declined", exitCode: null });
    expect(s.events.at(-1)).toMatchObject({ status: "denied", id: "c3" });
    await item(s, "completed", { type: "commandExecution", id: "c4", command: "oops", status: "failed", exitCode: null });
    expect(s.events.at(-1)).toMatchObject({ status: "error", id: "c4" });
  });

  test("命令摘要遮掉密钥", async () => {
    const s = setup();
    await handshake(s);
    await item(s, "started", { type: "commandExecution", id: "c1", command: "curl -H 'Authorization: Bearer abcdefgh12345678' x", status: "inProgress" });
    expect((s.events.at(-1) as any).summary).not.toContain("abcdefgh12345678");
  });

  test("fileChange / webSearch / mcpToolCall", async () => {
    const s = setup();
    await handshake(s);
    await item(s, "started", { type: "fileChange", id: "f1", changes: [{ path: "/work/proj/a.ts", kind: "update", diff: "" }], status: "inProgress" });
    expect(s.events.at(-1)).toEqual({ k: "activity", kind: "edit", summary: "/work/proj/a.ts", status: "running", id: "f1" });
    await item(s, "completed", { type: "fileChange", id: "f1", changes: [], status: "declined" });
    expect(s.events.at(-1)).toMatchObject({ kind: "edit", status: "denied", id: "f1" });
    await item(s, "started", { type: "webSearch", id: "w1", query: "bun spawn" });
    expect(s.events.at(-1)).toEqual({ k: "activity", kind: "web", summary: "bun spawn", status: "running", id: "w1" });
    await item(s, "completed", { type: "webSearch", id: "w1", query: "bun spawn" });
    expect(s.events.at(-1)).toMatchObject({ kind: "web", status: "ok", id: "w1" });
    await item(s, "started", { type: "mcpToolCall", id: "p1", server: "gh", tool: "search", status: "inProgress" });
    expect(s.events.at(-1)).toEqual({ k: "activity", kind: "other", summary: "gh.search", status: "running", id: "p1" });
    await item(s, "completed", { type: "mcpToolCall", id: "p1", server: "gh", tool: "search", status: "failed" });
    expect(s.events.at(-1)).toMatchObject({ status: "error", id: "p1" });
  });

  test("其他条目和通知忽略", async () => {
    const s = setup();
    await handshake(s);
    const n = s.events.length;
    await item(s, "started", { type: "agentMessage", id: "m1", text: "" });
    await item(s, "completed", { type: "reasoning", id: "r1", summary: [], content: [] });
    s.push({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: "x" } });
    s.push({ jsonrpc: "2.0", method: "thread/tokenUsage/updated", params: {} });
    await tick();
    expect(s.events.length).toBe(n);
  });

  test("turn/completed：interrupted → aborted；failed 带 turn.error 的说明", async () => {
    const s = setup();
    await handshake(s);
    s.h.send("一");
    await tick();
    await startTurn(s, "tu-1");
    await completeTurn(s, "tu-1", "interrupted");
    expect(s.events.at(-1)).toEqual({ k: "turnEnd", outcome: "aborted" });
    s.h.send("二");
    await tick();
    await startTurn(s, "tu-2");
    await completeTurn(s, "tu-2", "failed", { message: "额度用完了" });
    expect(s.events.at(-1)).toEqual({ k: "turnEnd", outcome: "failed", reason: "额度用完了" });
  });

  test("error 通知记下来，turn.error 没写说明时当失败原因；下一轮清掉", async () => {
    const s = setup();
    await handshake(s);
    s.h.send("一");
    await tick();
    await startTurn(s, "tu-1");
    s.push({ jsonrpc: "2.0", method: "error", params: { error: { message: "网络断了" }, willRetry: false, threadId: "th-1", turnId: "tu-1" } });
    await tick();
    await completeTurn(s, "tu-1", "failed", null);
    expect(s.events.at(-1)).toEqual({ k: "turnEnd", outcome: "failed", reason: "网络断了" });
    s.h.send("二");
    await tick();
    await startTurn(s, "tu-2");
    await completeTurn(s, "tu-2", "failed", null);
    expect(s.events.at(-1)).toEqual({ k: "turnEnd", outcome: "failed" });
  });
});

describe("批准", () => {
  const req = (s: ReturnType<typeof setup>, id: number | string, method: string, params: object) =>
    s.push({ jsonrpc: "2.0", id, method, params: { threadId: "th-1", turnId: "tu-1", itemId: "i1", startedAtMs: 0, ...params } });

  const cases: [string, () => Promise<ApprovalOutcome>, string][] = [
    ["allow", async () => ({ decision: "allow", by: "p" }), "accept"],
    ["allowSession", async () => ({ decision: "allowSession", by: "p" }), "acceptForSession"],
    ["deny", async () => ({ decision: "deny", by: "p" }), "decline"],
    ["none", async () => ({ decision: "none", reason: "timeout" }), "decline"],
    ["ask 抛错", async () => { throw new Error("坏了"); }, "decline"],
  ];

  for (const [name, outcome, decision] of cases) {
    test(`命令批准：${name} → ${decision}`, async () => {
      const s = setup({ ask: outcome });
      await handshake(s);
      req(s, 77, "item/commandExecution/requestApproval", { command: "npm test", reason: "跑测试", environmentId: null });
      await tick();
      await tick();
      expect(s.asks).toEqual([{ tool: "exec_command", kind: "shell", title: "要运行命令", detail: "npm test", canAllowForSession: true }]);
      expect(s.written.at(-1)).toEqual({ jsonrpc: "2.0", id: 77, result: { decision } });
    });

    test(`改文件批准：${name} → ${decision}`, async () => {
      const s = setup({ ask: outcome });
      await handshake(s);
      req(s, "r-5", "item/fileChange/requestApproval", { reason: "要写配置", grantRoot: "/work/proj/conf" });
      await tick();
      await tick();
      expect(s.asks).toEqual([{ tool: "apply_patch", kind: "edit", title: "要改文件", detail: "要写配置\n允许写入：/work/proj/conf", canAllowForSession: true }]);
      expect(s.written.at(-1)).toEqual({ jsonrpc: "2.0", id: "r-5", result: { decision } });
    });
  }

  test("命令没写 command 时用 reason；改文件都没写时用默认说明", async () => {
    const s = setup();
    await handshake(s);
    req(s, 1, "item/commandExecution/requestApproval", { reason: "要联网", environmentId: null });
    req(s, 2, "item/fileChange/requestApproval", {});
    await tick();
    await tick();
    expect(s.asks.map((a) => a.detail)).toEqual(["要联网", "修改项目里的文件"]);
  });

  test("命令批准 command 和 reason 都没有 → 固定说明，不是空的", async () => {
    const s = setup();
    await handshake(s);
    req(s, 1, "item/commandExecution/requestApproval", { kind: "command", environmentId: null });
    await tick();
    expect(s.asks).toEqual([
      { tool: "exec_command", kind: "shell", title: "要运行命令", detail: "Codex 没有说明要做什么，建议到电脑上看一眼再决定", canAllowForSession: true },
    ]);
  });

  test("只有网络上下文 → 要访问网络，kind 是 web", async () => {
    const s = setup();
    await handshake(s);
    req(s, 1, "item/commandExecution/requestApproval", { kind: "command", environmentId: null, networkApprovalContext: { host: "registry.npmjs.org", protocol: "https" } });
    req(s, 2, "item/commandExecution/requestApproval", { environmentId: null, networkApprovalContext: { host: "proxy.local", protocol: "socks5Tcp" } });
    await tick();
    expect(s.asks).toEqual([
      { tool: "exec_command", kind: "web", title: "要访问网络", detail: "访问网络：https://registry.npmjs.org", canAllowForSession: true },
      { tool: "exec_command", kind: "web", title: "要访问网络", detail: "访问网络：socks5://proxy.local", canAllowForSession: true },
    ]);
  });

  test("writeStdin → 标题是给正在运行的命令输入内容", async () => {
    const s = setup();
    await handshake(s);
    req(s, 1, "item/commandExecution/requestApproval", { kind: "writeStdin", command: "yes\n", environmentId: null });
    req(s, 2, "item/commandExecution/requestApproval", { kind: "writeStdin", environmentId: null });
    await tick();
    expect(s.asks.map((a) => [a.title, a.kind, a.detail])).toEqual([
      ["要给正在运行的命令输入内容", "shell", "yes"],
      ["要给正在运行的命令输入内容", "shell", "Codex 没有说明要做什么，建议到电脑上看一眼再决定"],
    ]);
  });

  test("B6 改文件批准：按 itemId 找到 fileChange 条目，每行一个'新建/修改/删除 相对路径'", async () => {
    const s = setup();
    await handshake(s);
    const cwd = "/work/proj";
    const changes = [
      { path: `${cwd}/src/a.ts`, kind: { type: "update", move_path: null }, diff: "" },
      { path: `${cwd}/src/new.ts`, kind: { type: "add" }, diff: "" },
      { path: `${cwd}/old.txt`, kind: { type: "delete" }, diff: "" },
      { path: "/elsewhere/x.ts", kind: "update", diff: "" },
    ];
    s.push({ jsonrpc: "2.0", method: "item/started", params: { threadId: "th-1", turnId: "tu-1", item: { type: "fileChange", id: "fc-1", changes, status: "inProgress" } } });
    req(s, 1, "item/fileChange/requestApproval", { itemId: "fc-1" });
    // 对不上的 itemId 用原来的兜底
    req(s, 2, "item/fileChange/requestApproval", { itemId: "fc-x" });
    await tick();
    await tick();
    expect(s.asks[0]).toMatchObject({ tool: "apply_patch", kind: "edit", title: "要改文件" });
    expect(s.asks[0].detail).toBe("修改 src/a.ts\n新建 src/new.ts\n删除 old.txt\n修改 /elsewhere/x.ts");
    expect(s.asks[1].detail).toBe("修改项目里的文件");
  });

  test("B6 改文件批准：超过 20 个文件只列 20 行，再写还有 N 个文件；reason 跟在后面", async () => {
    const s = setup();
    await handshake(s);
    const cwd = "/work/proj";
    const changes = Array.from({ length: 23 }, (_, i) => ({ path: `${cwd}/f${i}.ts`, kind: { type: "add" }, diff: "" }));
    s.push({ jsonrpc: "2.0", method: "item/started", params: { threadId: "th-1", turnId: "tu-1", item: { type: "fileChange", id: "fc-2", changes, status: "inProgress" } } });
    req(s, 1, "item/fileChange/requestApproval", { itemId: "fc-2", reason: "要写配置" });
    await tick();
    await tick();
    const lines = s.asks[0].detail.split("\n");
    expect(lines.slice(0, 2)).toEqual(["新建 f0.ts", "新建 f1.ts"]);
    expect(lines[19]).toBe("新建 f19.ts");
    expect(lines[20]).toBe("…还有 3 个文件");
    expect(lines[21]).toBe("要写配置");
    expect(lines.length).toBe(22);
  });

  test("复审 3 改文件批准：带 move_path 的写成'移动 a → b'", async () => {
    const s = setup();
    await handshake(s);
    const changes = [
      { path: "/work/proj/old/a.ts", kind: { type: "update", move_path: "/work/proj/new/a.ts" }, diff: "" },
      { path: "/work/proj/b.ts", kind: { type: "update", move_path: null }, diff: "" },
    ];
    s.push({ jsonrpc: "2.0", method: "item/started", params: { threadId: "th-1", turnId: "tu-1", item: { type: "fileChange", id: "fc-m", changes, status: "inProgress" } } });
    req(s, 1, "item/fileChange/requestApproval", { itemId: "fc-m" });
    await tick();
    await tick();
    expect(s.asks[0].detail).toBe("移动 old/a.ts → new/a.ts\n修改 b.ts");
  });

  test("B6 命令批准同时有命令和网络上下文 → 两者都写", async () => {
    const s = setup();
    await handshake(s);
    req(s, 1, "item/commandExecution/requestApproval", { command: "npm install", environmentId: null, networkApprovalContext: { host: "registry.npmjs.org", protocol: "https" } });
    await tick();
    expect(s.asks[0]).toMatchObject({ kind: "web", title: "要访问网络", detail: "npm install\n访问网络：https://registry.npmjs.org" });
  });

  test("批准内容遮掉密钥", async () => {
    const s = setup();
    await handshake(s);
    req(s, 1, "item/commandExecution/requestApproval", { command: "export API_KEY=abc123secretvalue && run", environmentId: null });
    await tick();
    expect(s.asks[0].detail).not.toContain("abc123secretvalue");
  });

  test("不认识的请求（item/tool/requestUserInput）→ 回了带同一个 id 的 error", async () => {
    const s = setup();
    await handshake(s);
    s.push({ jsonrpc: "2.0", id: 42, method: "item/tool/requestUserInput", params: {} });
    await tick();
    expect(s.written.at(-1)).toEqual({ jsonrpc: "2.0", id: 42, error: { code: -32601, message: "Tokling 不支持这个请求" } });
    expect(s.asks.length).toBe(0);
  });

  test("子进程已经退出后批准才回来 → 不再往通道里写", async () => {
    let release: (o: ApprovalOutcome) => void = () => {};
    const s = setup({ ask: () => new Promise((r) => (release = r)) });
    await handshake(s);
    req(s, 9, "item/commandExecution/requestApproval", { command: "ls", environmentId: null });
    await tick();
    s.exit("退出码 0");
    const n = s.written.length;
    release({ decision: "allow", by: "p" });
    await tick();
    expect(s.written.length).toBe(n);
  });
});

describe("停下和关闭", () => {
  test("interrupt → 写出 turn/interrupt 带对的 turnId；没有正在跑的一轮时不写", async () => {
    const s = setup();
    await handshake(s);
    await s.h.interrupt();
    expect(s.last("turn/interrupt")).toBeUndefined();
    s.h.send("一");
    await tick();
    await startTurn(s, "tu-1");
    const p = s.h.interrupt();
    await tick();
    const w = s.last("turn/interrupt");
    expect(w.params).toEqual({ threadId: "th-1", turnId: "tu-1" });
    s.push({ jsonrpc: "2.0", id: w.id, result: {} });
    await p;
    await completeTurn(s, "tu-1", "interrupted");
    await s.h.interrupt();
    expect(s.written.filter((m) => m.method === "turn/interrupt").length).toBe(1);
  });

  test("子进程意外退出 → fatal 带原因", async () => {
    const s = setup();
    await handshake(s);
    s.exit("退出码 137");
    await tick();
    expect(s.events.at(-1)).toEqual({ k: "fatal", reason: "Codex 退出了：退出码 137" });
  });

  test("退出前见过登录相关的错误 → 提示去登录", async () => {
    const s = setup();
    await handshake(s);
    s.push({ jsonrpc: "2.0", method: "error", params: { error: { message: "unexpected status 401 Unauthorized" }, willRetry: false } });
    s.exit("退出码 1");
    await tick();
    expect(s.events.at(-1)).toEqual({ k: "fatal", reason: "Codex 没登录，在电脑的终端里运行 codex login" });
  });

  test("退出原因里（stderr 尾巴）带 login → 提示去登录", async () => {
    const s = setup();
    s.exit("退出码 1：Not logged in. Run codex login");
    await tick();
    expect(s.events).toEqual([{ k: "fatal", reason: "Codex 没登录，在电脑的终端里运行 codex login" }]);
  });

  test("close 之后的退出不发 fatal，之后的 send 不再写", async () => {
    const s = setup();
    await handshake(s);
    s.h.close();
    expect(s.killed()).toBe(1);
    s.exit("被杀掉了");
    await tick();
    expect(s.events.some((e) => e.k === "fatal")).toBe(false);
    const n = s.written.length;
    s.h.send("还在吗");
    await tick();
    expect(s.written.length).toBe(n);
  });

  test("close 之后塞进来的批准请求 → 不问、不回、不发事件", async () => {
    const s = setup();
    await handshake(s);
    s.h.close();
    const n = s.written.length;
    const e = s.events.length;
    s.push({ jsonrpc: "2.0", id: 5, method: "item/commandExecution/requestApproval", params: { command: "ls" } });
    s.push({ jsonrpc: "2.0", id: 6, method: "item/tool/requestUserInput", params: {} });
    s.push({ jsonrpc: "2.0", method: "item/completed", params: { item: { type: "agentMessage", id: "m", text: "迟到" } } });
    await tick();
    await tick();
    expect(s.asks.length).toBe(0);
    expect(s.written.length).toBe(n);
    expect(s.events.length).toBe(e);
  });

  test("fatal 之后塞进来的 item/completed → 没有新事件", async () => {
    const s = setup();
    await handshake(s);
    s.exit("退出码 1");
    await tick();
    const e = s.events.length;
    s.push({ jsonrpc: "2.0", method: "item/completed", params: { item: { type: "agentMessage", id: "m", text: "迟到" } } });
    s.push({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { id: "x", status: "completed" } } });
    await tick();
    expect(s.events.length).toBe(e);
  });

  test("turn/completed 比 turn/start 的回复先到 → 迟到的旧回复不改当前一轮的 turnId", async () => {
    const s = setup();
    await handshake(s);
    s.h.send("一");
    await tick();
    const first = s.last("turn/start").id;
    s.h.send("二");
    await completeTurn(s, "tu-1"); // 第一轮的回复还没到就结束了，第二句已经发出
    const second = s.last("turn/start").id;
    expect(second).not.toBe(first);
    s.push({ jsonrpc: "2.0", id: second, result: { turn: { id: "tu-2" } } });
    s.push({ jsonrpc: "2.0", id: first, result: { turn: { id: "tu-1" } } }); // 迟到的旧回复
    await tick();
    const p = s.h.interrupt();
    const w = s.last("turn/interrupt");
    expect(w.params).toEqual({ threadId: "th-1", turnId: "tu-2" });
    s.push({ jsonrpc: "2.0", id: w.id, result: {} });
    await p;
  });

  test("已发 turn/start 还没拿到 turnId 就 interrupt → 拿到后立刻补发 turn/interrupt", async () => {
    const s = setup();
    await handshake(s);
    s.h.send("一");
    await tick();
    const p = s.h.interrupt();
    await tick();
    expect(s.last("turn/interrupt")).toBeUndefined();
    await startTurn(s, "tu-1");
    const w = s.last("turn/interrupt");
    expect(w.params).toEqual({ threadId: "th-1", turnId: "tu-1" });
    s.push({ jsonrpc: "2.0", id: w.id, result: {} });
    await p;
    // 这一轮结束后的下一轮不会被误停
    await completeTurn(s, "tu-1", "interrupted");
    s.h.send("二");
    await tick();
    await startTurn(s, "tu-2");
    expect(s.written.filter((m) => m.method === "turn/interrupt").length).toBe(1);
  });

  test("还没拿到 turnId 就 interrupt、这一轮却先结束了 → 不补发，interrupt 也会结束", async () => {
    const s = setup();
    await handshake(s);
    s.h.send("一");
    await tick();
    const p = s.h.interrupt();
    await completeTurn(s, "tu-1");
    await p;
    await startTurn(s, "tu-1");
    expect(s.last("turn/interrupt")).toBeUndefined();
  });

  test("willRetry 的 error 不当失败原因，也不算没登录", async () => {
    const s = setup();
    await handshake(s);
    s.h.send("一");
    await tick();
    await startTurn(s, "tu-1");
    s.push({ jsonrpc: "2.0", method: "error", params: { error: { message: "401 Unauthorized，重试中" }, willRetry: true } });
    await tick();
    await completeTurn(s, "tu-1", "failed", null);
    expect(s.events.at(-1)).toEqual({ k: "turnEnd", outcome: "failed" });
    s.exit("退出码 1");
    await tick();
    expect(s.events.at(-1)).toEqual({ k: "fatal", reason: "Codex 退出了：退出码 1" });
  });

  test("判断没登录只看最近 5 条错误", async () => {
    const s = setup();
    await handshake(s);
    s.push({ jsonrpc: "2.0", method: "error", params: { error: { message: "401 Unauthorized" }, willRetry: false } });
    for (let i = 0; i < 5; i++) s.push({ jsonrpc: "2.0", method: "error", params: { error: { message: `网络断了 ${i}` }, willRetry: false } });
    s.exit("退出码 1");
    await tick();
    expect(s.events.at(-1)).toEqual({ k: "fatal", reason: "Codex 退出了：退出码 1" });
  });

  test("退出时正在等回复的 interrupt 也会结束", async () => {
    const s = setup();
    await handshake(s);
    s.h.send("一");
    await tick();
    await startTurn(s, "tu-1");
    const p = s.h.interrupt();
    s.exit("退出码 1");
    await p;
  });
});

test("塞一行乱码 → 不抛，后面的正常行照常处理", async () => {
  const s = setup();
  await tick();
  expect(() => s.push("这不是 JSON {")).not.toThrow();
  expect(() => s.push("")).not.toThrow();
  expect(() => s.push("123")).not.toThrow();
  expect(() => s.push("null")).not.toThrow();
  await handshake(s);
  expect(s.events).toEqual([{ k: "session", id: "th-1" }]);
});

describe("全部放行（bypass）和中途换模式", () => {
  test("bypass 启动时传 approvalPolicy: never、sandbox: danger-full-access", async () => {
    const s = setup({ mode: "bypass" });
    await handshake(s);
    expect(s.last("thread/start").params).toEqual({
      cwd: "/work/proj",
      approvalPolicy: "never",
      sandbox: "danger-full-access",
    });
  });

  test("中途 configure({ mode }) 在下一轮 turn/start 带上新的 approvalPolicy 和 sandboxPolicy", async () => {
    const s = setup({ mode: "ask" });
    await handshake(s);
    s.h.send("第一句");
    await tick();
    expect(s.last("turn/start").params).toEqual({
      threadId: "th-1",
      input: [{ type: "text", text: "第一句", text_elements: [] }],
    });
    await startTurn(s, "tu-1");
    await completeTurn(s, "tu-1");

    s.h.configure?.({ mode: "bypass" });
    s.h.send("第二句");
    await tick();
    expect(s.last("turn/start").params).toEqual({
      threadId: "th-1",
      input: [{ type: "text", text: "第二句", text_elements: [] }],
      approvalPolicy: "never",
      sandboxPolicy: { type: "dangerFullAccess" },
    });
    await startTurn(s, "tu-2");
    await completeTurn(s, "tu-2");

    s.h.configure?.({ mode: "edits" });
    s.h.send("第三句");
    await tick();
    expect(s.last("turn/start").params).toEqual({
      threadId: "th-1",
      input: [{ type: "text", text: "第三句", text_elements: [] }],
      approvalPolicy: "on-request",
      sandboxPolicy: {
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    });
  });
});

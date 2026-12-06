// ACP 协议层：事件翻译的对照表，和 connectAcp 跟进程内假 agent（SDK 的 agent() 应用）握手。不起真的 agy
import { agent, ndJsonStream } from "@agentclientprotocol/sdk";
import { expect, test } from "bun:test";
import {
  acpDetail,
  acpErrorText,
  AcpExitError,
  acpHistItems,
  acpKind,
  acpStatus,
  antigravityConfig,
  connectAcp,
  makeConnectAcp,
  stopOutcome,
} from "../src/control/acp";
import { VERSION } from "../src/version";

test("工具类别对照", () => {
  expect(acpKind("edit")).toBe("edit");
  expect(acpKind("delete")).toBe("edit");
  expect(acpKind("move")).toBe("edit");
  expect(acpKind("execute")).toBe("shell");
  expect(acpKind("read")).toBe("read");
  expect(acpKind("search")).toBe("search");
  expect(acpKind("fetch")).toBe("web");
  expect(acpKind("think")).toBe("other");
  expect(acpKind(undefined)).toBe("other");
});

test("工具状态对照", () => {
  expect(acpStatus("pending")).toBe("running");
  expect(acpStatus("in_progress")).toBe("running");
  expect(acpStatus("completed")).toBe("ok");
  expect(acpStatus("failed")).toBe("error");
});

test("一轮结束的原因", () => {
  expect(stopOutcome("end_turn")).toEqual({ outcome: "done" });
  expect(stopOutcome("cancelled")).toEqual({ outcome: "aborted" });
  expect(stopOutcome("max_tokens").outcome).toBe("failed");
  expect(stopOutcome("max_tokens").reason).toBeTruthy();
  expect(stopOutcome("refusal").outcome).toBe("failed");
});

test("改文件的内容转成 diff", () => {
  const d = acpDetail({ content: [{ type: "diff", path: "/p/a.txt", oldText: "a\n", newText: "b\n" }] });
  expect(d.detailKind).toBe("diff");
  expect(d.detail).toContain("-a");
  expect(d.detail).toContain("+b");
});

test("新建文件的 diff 旧文字为空", () => {
  const d = acpDetail({ content: [{ type: "diff", path: "/p/new.txt", oldText: null, newText: "x\n" }] });
  expect(d.detailKind).toBe("diff");
  expect(d.detail).toContain("/dev/null");
  expect(d.detail).toContain("+x");
});

test("命令的文字输出转成 output", () => {
  const d = acpDetail({ kind: "execute", content: [{ type: "content", content: { type: "text", text: "a.txt\nb.txt" } }] });
  expect(d).toEqual({ detail: "a.txt\nb.txt", detailKind: "output" });
  expect(acpDetail({ content: [] })).toEqual({});
  expect(acpDetail({})).toEqual({});
});

test("没登录的错误认得出来", () => {
  expect(acpErrorText("antigravity", new Error("Authentication required")).login).toBe(true);
  expect(acpErrorText("antigravity", new Error("Authentication required")).text).toBe("电脑上的 Antigravity 还没登录，先在电脑上打开一次 agy 登录");
  expect(acpErrorText("antigravity", { code: -32000, message: "auth_required" }).login).toBe(true);
  const other = acpErrorText("antigravity", new Error("boom"));
  expect(other.login).toBe(false);
  expect(other.text).toContain("boom");
});

test("Antigravity 的配置", () => {
  const cfg = antigravityConfig(() => "/x/agy", { PATH: "/bin" });
  expect(cfg.tool).toBe("antigravity");
  expect(cfg.bin()).toBe("/x/agy");
  expect(cfg.args).toEqual(["acp"]);
  expect(cfg.modes).toEqual({ ask: "default", edits: "accept-edits", bypass: "auto" });
  expect(cfg.env.AGY_ACP_FORCE_FILE_STORAGE).toBe("1");
  expect(cfg.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("1");
  expect(cfg.env.PATH).toBe("/bin");
  expect(cfg.env.GEMINI_HOME).toBeUndefined();
});

test("重放的历史转成条目", () => {
  const items = acpHistItems([
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "列一下文件" } },
    { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想一想" } },
    { sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", title: "ls -la", status: "pending" },
    { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "有 3 个" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "文件" } },
  ]);
  expect(items.map((i) => [i.role, i.kind, i.status])).toEqual([
    ["user", undefined, undefined],
    ["activity", "shell", "ok"],
    ["assistant", undefined, undefined],
  ]);
  expect(items[0].text).toBe("列一下文件");
  expect(items[1].text).toContain("ls -la");
  expect(items[2].text).toBe("有 3 个文件");
});

test("历史：两轮分开、工具详情只在 withDetail 时带", () => {
  const ups = [
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "改一下" } },
    { sessionUpdate: "tool_call", toolCallId: "e1", kind: "edit", title: "a.txt", status: "pending", content: [{ type: "diff", path: "/p/a.txt", oldText: "a\n", newText: "b\n" }] },
    { sessionUpdate: "tool_call_update", toolCallId: "e1", status: "failed" },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "改不了" } },
    { sessionUpdate: "usage_update", used: 1, size: 2 },
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "再试" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "好了" } },
  ];
  const plain = acpHistItems(ups);
  expect(plain.map((i) => i.role)).toEqual(["user", "activity", "assistant", "user", "assistant"]);
  expect(plain[1].status).toBe("error");
  expect(plain[1].detail).toBeUndefined();
  const full = acpHistItems(ups, { withDetail: true });
  expect(full[1].detailKind).toBe("diff");
});

/** 一对 TransformStream 接成双向的字节流：一头给假 agent，一头当子进程的 stdin / stdout */
function pipePair() {
  const toAgent = new TransformStream<Uint8Array, Uint8Array>();
  const toClient = new TransformStream<Uint8Array, Uint8Array>();
  return {
    agentSide: ndJsonStream(toClient.writable, toAgent.readable),
    proc: { stdin: toAgent.writable, stdout: toClient.readable },
  };
}

/** 假 Antigravity：initialize 回协议版本 1；session/new 回固定 id；session/prompt 先发一条更新、再要批准，把批准结果带回 */
function fakeAgent(seen: { init?: any; perm?: any }) {
  return agent()
    .onRequest("initialize", (cx) => {
      seen.init = cx.params;
      return { protocolVersion: 1 };
    })
    .onRequest("session/new", (cx) => ({ sessionId: "s-" + cx.params.cwd }))
    .onRequest("session/prompt", async (cx) => {
      await cx.client.notify("session/update", {
        sessionId: cx.params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } },
      });
      seen.perm = await cx.client.request("session/request_permission", {
        sessionId: cx.params.sessionId,
        toolCall: { toolCallId: "t1", kind: "execute", title: "ls -la", status: "pending" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      return { stopReason: "end_turn" };
    });
}

test("connectAcp 经子进程的字节流和假 agent 握手、收发", async () => {
  const seen: { init?: any; perm?: any } = {};
  const { agentSide, proc } = pipePair();
  fakeAgent(seen).connect(agentSide);
  let spawnArgs: any = null;
  let killed = 0;
  let exit!: (s: string) => void;
  const connect = makeConnectAcp({
    spawn: (bin, args, env, cwd) => {
      spawnArgs = { bin, args, env, cwd };
      return { ...proc, exited: new Promise<string>((r) => (exit = r)), kill: () => void killed++ };
    },
  });
  const updates: any[] = [];
  const perms: any[] = [];
  const cfg = antigravityConfig(() => "/x/agy", { PATH: "/bin" });
  const link = await connect(cfg, "/proj", {
    onUpdate: (u) => updates.push(u),
    onPermission: async (p) => {
      perms.push(p);
      return { outcome: { outcome: "selected", optionId: "allow" } };
    },
  });
  expect(spawnArgs).toEqual({ bin: "/x/agy", args: ["acp"], env: cfg.env, cwd: "/proj" });
  expect(seen.init.protocolVersion).toBe(1);
  expect(seen.init.clientCapabilities).toMatchObject({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  expect(seen.init.clientInfo).toEqual({ name: "tokenpet", version: VERSION });

  const s = await link.request<{ sessionId: string }>("session/new", { cwd: "/proj", mcpServers: [] });
  expect(s.sessionId).toBe("s-/proj");
  const r = await link.request<{ stopReason: string }>("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "hi" }] });
  expect(r.stopReason).toBe("end_turn");
  expect(updates).toEqual([{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "你好" } }]);
  expect(perms[0].toolCall.title).toBe("ls -la");
  expect(seen.perm).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });

  // 子进程退出时 exited 带出原因
  exit("退出码 1");
  expect(await link.exited).toBe("退出码 1");
  link.close();
  expect(killed).toBe(1);
});

test("connectAcp 直接接进程内的 agent 应用（target）", async () => {
  const seen: { init?: any; perm?: any } = {};
  const connect = makeConnectAcp({ target: fakeAgent(seen) });
  const link = await connect(antigravityConfig(() => null, {}), "/p", {
    onUpdate: () => {},
    onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
  });
  const s = await link.request<{ sessionId: string }>("session/new", { cwd: "/p", mcpServers: [] });
  expect(s.sessionId).toBe("s-/p");
  await link.request("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: "hi" }] });
  expect(seen.perm).toEqual({ outcome: { outcome: "cancelled" } });
  link.close();
});

test("没装 agy 时 connectAcp 报错", async () => {
  const connect = makeConnectAcp({ spawn: () => { throw new Error("不该起进程"); } });
  await expect(connect(antigravityConfig(() => null, {}), "/p", { onUpdate: () => {}, onPermission: async () => ({}) })).rejects.toThrow("没找到");
});

test("initialize 时进程就退出了：报错带出 stderr", async () => {
  const never = new TransformStream<Uint8Array, Uint8Array>();
  const out = new TransformStream<Uint8Array, Uint8Array>();
  const connect = makeConnectAcp({
    spawn: () => ({ stdin: never.writable, stdout: out.readable, exited: Promise.resolve("退出码 1：Authentication required"), kill: () => {} }),
  });
  const err = await connect(antigravityConfig(() => "/x/agy", {}), "/p", { onUpdate: () => {}, onPermission: async () => ({}) }).catch((e) => e);
  expect(String(err?.message ?? err)).toContain("Authentication required");
  expect(acpErrorText("antigravity", err).login).toBe(true);
});

test("initialize 时进程崩了、stderr 里只是有 auth 字样：不算没登录", async () => {
  const never = new TransformStream<Uint8Array, Uint8Array>();
  const out = new TransformStream<Uint8Array, Uint8Array>();
  const connect = makeConnectAcp({
    spawn: () => ({
      stdin: never.writable,
      stdout: out.readable,
      exited: Promise.resolve("退出码 2：refreshing OAuth token for user\nauth ok\npanic: nil pointer"),
      kill: () => {},
    }),
  });
  const err = await connect(antigravityConfig(() => "/x/agy", {}), "/p", { onUpdate: () => {}, onPermission: async () => ({}) }).catch((e) => e);
  const r = acpErrorText("antigravity", err);
  expect(r.login).toBe(false);
  expect(r.text).toContain("panic");
});

test("登录判断只看 JSON-RPC 错误本身，不看 data", () => {
  expect(acpErrorText("antigravity", { code: -32000, message: "Something" }).login).toBe(true);
  expect(acpErrorText("antigravity", { code: -32603, message: "Internal error", data: "oauth refresh log" }).login).toBe(false);
  // message 里只是带 auth 字样的崩溃不算没登录；明确说没授权的算
  expect(acpErrorText("antigravity", { code: -32603, message: "panic while refreshing OAuth token" }).login).toBe(false);
  expect(acpErrorText("antigravity", "Antigravity 退出了：oauth cache corrupted").login).toBe(false);
  expect(acpErrorText("antigravity", { code: -32603, message: "401 Unauthorized" }).login).toBe(true);
  // 明确说没登录的进程退出也认
  expect(acpErrorText("antigravity", new AcpExitError("Antigravity 没能启动", "退出码 1：Error: not logged in")).login).toBe(true);
  expect(acpErrorText("antigravity", new AcpExitError("Antigravity 没能启动", "退出码 1：Please log in first")).login).toBe(true);
});

test("报错的给手机看的原因不带工具名前缀，fatal 的文案带", () => {
  const r = acpErrorText("antigravity", new Error("boom"));
  expect(r.text).toBe("Antigravity 出错了：boom");
  expect(r.detail).toBe("boom");
});

test("真起子进程（bun 跑的假 agent）：握手、读文件被拒、退出带 stderr", async () => {
  const script = new URL("./fixtures/fake-acp-agent.ts", import.meta.url).pathname;
  const cfg = { ...antigravityConfig(() => process.execPath, { PATH: process.env.PATH }), args: [script] };
  const link = await connectAcp(cfg, import.meta.dir, { onUpdate: () => {}, onPermission: async () => ({}) });
  const s = await link.request<{ sessionId: string }>("session/new", { cwd: "/p", mcpServers: [] });
  expect(s.sessionId).toBe("rejected:-32601");
  const prompt = link.request("session/prompt", { sessionId: "x", prompt: [{ type: "text", text: "hi" }] });
  expect(await link.exited).toBe("退出码 3：Authentication required");
  const err = await prompt.catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  link.close();
});

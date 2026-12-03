// Cursor 对话：cursor-agent / agent 两个命令名，Grok Build 也装一个叫 agent 的命令，要认出来跳过
import { afterEach, expect, test } from "bun:test";
import { _resetBinCache, binInfo } from "../src/control/bins";
import { toolDef } from "../src/control/registry";
import type { AcpConnect, AcpHandlers, AcpLink } from "../src/control/acp";
import { makeAcpDriver } from "../src/control/acp-driver";
import type { AgentEvent } from "../src/control/agent";

afterEach(() => _resetBinCache());

test("登记表里有 Cursor：agent acp，不能另开一份，没装不列", () => {
  const d = toolDef("cursor")!;
  expect(d).toMatchObject({ name: "Cursor", kind: "acp", canFork: false, listWhenMissing: false });
  expect(d.commands).toEqual(["cursor-agent", "agent"]);
  expect(d.acp!.args).toEqual(["acp"]);
  expect(d.loginHint()).toContain("agent login");
});

test("只有 agent、而且是 Grok 的：算没装", () => {
  const info = binInfo("cursor", { find: (c) => (c === "agent" ? "/opt/homebrew/bin/agent" : null), run: () => "grok 1.0.98 (11c359439e88)" });
  expect(info.installed).toBe(false);
});

test("agent 是 Cursor 的：装了，版本取输出里的", () => {
  const info = binInfo("cursor", { find: (c) => (c === "agent" ? "/Users/a/.local/bin/agent" : null), run: () => "2026.11.20-1a2b3c4" });
  expect(info).toMatchObject({ installed: true, path: "/Users/a/.local/bin/agent" });
});

test("cursor-agent 优先", () => {
  const info = binInfo("cursor", { find: (c) => `/bin/${c}`, run: () => "2026.11.20-1a2b3c4" });
  expect(info.path).toBe("/bin/cursor-agent");
});

test("没登录时用 cursor_login 登录再重试", async () => {
  const calls: { method: string; params: any }[] = [];
  let authed = false;
  const connect: AcpConnect = async (_c, _cwd, h: AcpHandlers) =>
    ({
      init: { agentCapabilities: { loadSession: true }, authMethods: [{ id: "cursor_login", name: "Cursor Login", description: "" }] },
      exited: new Promise<string>(() => {}),
      async request(method: string, params: any) {
        calls.push({ method, params });
        if (method === "authenticate") return (authed = true), {};
        if (method === "session/new") {
          if (!authed) throw Object.assign(new Error("Authentication required"), { code: -32000 });
          return { sessionId: "c1" };
        }
        if (method === "session/prompt") return { stopReason: "end_turn" };
        return {};
      },
      async notify() {},
      close() {},
      h,
    }) as unknown as AcpLink;
  const events: AgentEvent[] = [];
  const d = makeAcpDriver({ tool: "cursor", bin: () => "/x/agent", args: ["acp"], env: {}, modes: { ask: "default", edits: "default" } }, { connect });
  d.open({ cwd: "/w", mode: "ask", onEvent: (e) => events.push(e), ask: async () => ({ decision: "allow", by: "phone" }) });
  const end = Date.now() + 2000;
  while (!events.some((e) => e.k === "session") && Date.now() < end) await new Promise((r) => setTimeout(r, 0));
  expect(calls.map((c) => c.method).slice(0, 3)).toEqual(["session/new", "authenticate", "session/new"]);
  expect(calls[1]!.params).toEqual({ methodId: "cursor_login" });
});

test("真 Cursor（2026-12-02）：没登录时 authenticate 一直不回，到时间按没登录报，提示 agent login", async () => {
  let authCalled = 0;
  const connect: AcpConnect = async (_c, _cwd, h: AcpHandlers) =>
    ({
      init: { agentCapabilities: { loadSession: true }, authMethods: [{ id: "cursor_login", name: "Cursor Login" }] },
      exited: new Promise<string>(() => {}),
      async request(method: string) {
        if (method === "authenticate") return (authCalled++, new Promise(() => {}));
        if (method === "session/new") throw Object.assign(new Error("Authentication required"), { code: -32000 });
        return {};
      },
      async notify() {},
      close() {},
      h,
    }) as unknown as AcpLink;
  const events: AgentEvent[] = [];
  const d = makeAcpDriver({ tool: "cursor", bin: () => "/x/agent", args: ["acp"], env: {}, modes: { ask: "agent", edits: "agent" } }, { connect, authTimeoutMs: 30 });
  d.open({ cwd: "/w", mode: "ask", onEvent: (e) => events.push(e), ask: async () => ({ decision: "allow", by: "phone" }) });
  const end = Date.now() + 2000;
  while (!events.some((e) => e.k === "fatal") && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  const f = events.find((e) => e.k === "fatal") as any;
  expect(authCalled).toBe(1);
  expect(f?.text ?? f?.message ?? JSON.stringify(f)).toContain("agent login");
});

test("真 Cursor（2026-12-02）：改文件从不先问（名单里 asksBeforeEdits 为 false）；Always allow 写进永久白名单，不给“本会话都允许”", async () => {
  const { buildToolList } = await import("../src/control/tool-list");
  const { acpConfig } = await import("../src/control/acp");
  const list = buildToolList({ cursor: { installed: true }, grok: { installed: true }, claude: { installed: true } }, () => null);
  expect(list.find((t) => t.id === "cursor")!.asksBeforeEdits).toBe(false);
  expect(list.find((t) => t.id === "grok")!.asksBeforeEdits).toBeUndefined();
  expect(acpConfig(toolDef("cursor")!, () => null, {}).allowAlwaysPersistent).toBe(true);
});

test("被拒绝的命令：Cursor 之后报 completed，活动也要显示成拒绝", async () => {
  const connect: AcpConnect = async (_c, _cwd, h: AcpHandlers) =>
    ({
      init: { agentCapabilities: { loadSession: true } },
      exited: new Promise<string>(() => {}),
      async request(method: string) {
        if (method === "session/new") return { sessionId: "c1" };
        if (method === "session/prompt") {
          h.onUpdate({ sessionUpdate: "tool_call", toolCallId: "x", kind: "execute", title: "touch c.txt", status: "pending" });
          await h.onPermission({ toolCall: { toolCallId: "x", kind: "execute", title: "touch c.txt" }, options: [{ optionId: "a", kind: "allow_once" }, { optionId: "r", kind: "reject_once" }] });
          h.onUpdate({ sessionUpdate: "tool_call_update", toolCallId: "x", status: "completed", rawOutput: "Not in allowlist: touch" });
          return { stopReason: "end_turn" };
        }
        return {};
      },
      async notify() {},
      close() {},
    }) as unknown as AcpLink;
  const events: AgentEvent[] = [];
  const d = makeAcpDriver({ tool: "cursor", bin: () => "/x/agent", args: ["acp"], env: {}, modes: { ask: "agent", edits: "agent" } }, { connect });
  const h = d.open({ cwd: "/w", mode: "ask", onEvent: (e) => events.push(e), ask: async () => ({ decision: "deny", by: "phone" }) });
  h.send("x");
  const end = Date.now() + 2000;
  while (!events.some((e) => e.k === "turnEnd") && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  const last = events.filter((e) => e.k === "activity").at(-1) as any;
  expect(last.status).toBe("denied");
});

test("真 Cursor（2026-12-02）：建会话要 19 秒左右，读模型清单和准备对话的时限按登记表的 startupMs 放宽", async () => {
  const { acpConfig } = await import("../src/control/acp");
  const { modelsTimeout, MODELS_TIMEOUT_MS } = await import("../src/control/models");
  const c = acpConfig(toolDef("cursor")!, () => null, {});
  expect(c.startupMs).toBeGreaterThanOrEqual(40_000);
  expect(modelsTimeout(c)).toBe(c.startupMs);
  expect(modelsTimeout(acpConfig(toolDef("grok")!, () => null, {}))).toBe(MODELS_TIMEOUT_MS);
});

test("真 Cursor（2026-12-02）：批准卡片显示 rawInput 里的命令，权限请求里的理由（Not in allowlist）不当命令也不当输出", async () => {
  const asked: any[] = [];
  const connect: AcpConnect = async (_c, _cwd, h: AcpHandlers) =>
    ({
      init: { agentCapabilities: { loadSession: true } },
      exited: new Promise<string>(() => {}),
      async request(method: string) {
        if (method === "session/new") return { sessionId: "c1" };
        if (method === "session/prompt") {
          h.onUpdate({ sessionUpdate: "tool_call", toolCallId: "x", kind: "execute", title: "`touch c.txt`", status: "pending", rawInput: { command: "touch c.txt" } });
          await h.onPermission({
            toolCall: { toolCallId: "x", kind: "execute", status: "pending", title: "`touch c.txt`", content: [{ type: "content", content: { type: "text", text: "Not in allowlist: touch" } }] },
            options: [{ optionId: "a", kind: "allow_once" }, { optionId: "r", kind: "reject_once" }],
          });
          h.onUpdate({ sessionUpdate: "tool_call_update", toolCallId: "x", status: "completed" });
          return { stopReason: "end_turn" };
        }
        return {};
      },
      async notify() {},
      close() {},
    }) as unknown as AcpLink;
  const events: AgentEvent[] = [];
  const d = makeAcpDriver({ tool: "cursor", bin: () => "/x/agent", args: ["acp"], env: {}, modes: { ask: "agent", edits: "agent" } }, { connect });
  const h = d.open({ cwd: "/w", mode: "ask", onEvent: (e) => events.push(e), ask: async (q) => (asked.push(q), { decision: "allow", by: "phone" }) });
  h.send("x");
  const end = Date.now() + 2000;
  while (!events.some((e) => e.k === "turnEnd") && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  expect(asked[0].detail).toBe("touch c.txt");
  const acts = events.filter((e) => e.k === "activity") as any[];
  expect(acts.some((a) => String(a.detail ?? "").includes("Not in allowlist"))).toBe(false);
});

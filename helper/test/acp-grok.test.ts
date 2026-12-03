// 通用 ACP 驱动照 T3 Code 补上的处理，用一个模拟 Grok 的假 agent 测：
// 认证（-32000 → authenticate 再重试）、按 category 认配置项、按能力选 load/resume、回放标记、本会话都同意、收尾等一会儿
import { expect, test } from "bun:test";
import type { AcpConnect, AcpHandlers, AcpLink, AcpToolConfig } from "../src/control/acp";
import { makeAcpDriver } from "../src/control/acp-driver";
import { acpModelList } from "../src/control/models";
import { toolDef } from "../src/control/registry";
import type { AgentEvent } from "../src/control/agent";
import type { ApprovalOutcome } from "../src/types";

const cfg: AcpToolConfig = { tool: "grok", bin: () => "/x/grok", args: ["agent", "stdio"], env: {}, modes: { ask: "default", edits: "default" } };

const GROK_INIT = {
  agentCapabilities: { loadSession: false, sessionCapabilities: { resume: {}, list: {} } },
  authMethods: [{ id: "api-key", type: "env_var" }, { id: "grok-login", name: "Log in with Grok", type: "agent" }],
};
const CONFIG = [
  { id: "agent_mode", category: "mode", currentValue: "ask-every-time", options: [{ value: "ask-every-time", name: "Ask" }, { value: "auto-edit", name: "Auto edit" }] },
  { id: "llm", category: "model", currentValue: "grok-4.6", options: [{ value: "grok-4.6", name: "Grok 4.6" }, { value: "grok-4.7", name: "Grok 4.7" }] },
  { id: "effort", category: "thought_level", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
];

class Link implements AcpLink {
  exited = new Promise<string>(() => {});
  constructor(readonly f: Fake, readonly h: AcpHandlers, readonly init: any) {}
  request<T = any>(method: string, params: unknown): Promise<T> {
    this.f.calls.push({ method, params });
    return Promise.resolve().then(() => this.f.handle(method, params, this)) as Promise<T>;
  }
  async notify(method: string, params: unknown) {
    this.f.calls.push({ method, params });
  }
  close() {}
}

class Fake {
  calls: { method: string; params: any }[] = [];
  authed = false;
  init: any = GROK_INIT;
  prompt: (l: Link) => any = () => ({ stopReason: "end_turn" });
  connect: AcpConnect = async (_c, _cwd, h) => new Link(this, h, this.init);
  handle(method: string, params: any, l: Link): any {
    if ((method === "session/new" || method === "session/resume") && !this.authed) {
      const e: any = new Error("Authentication required");
      e.code = -32000;
      throw e;
    }
    if (method === "authenticate") {
      this.authed = params?.methodId === "grok-login";
      return {};
    }
    if (method === "session/new") return { sessionId: "g1", configOptions: CONFIG };
    if (method === "session/resume") return { configOptions: CONFIG };
    if (method === "session/prompt") return this.prompt(l);
    return {};
  }
  methods() {
    return this.calls.map((c) => c.method);
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(pred: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("等太久了");
    await tick();
  }
}

function setup(o: { resumeId?: string; mode?: "ask" | "edits"; model?: string; effort?: string; ask?: () => ApprovalOutcome; c?: Partial<AcpToolConfig> } = {}) {
  const fake = new Fake();
  const events: AgentEvent[] = [];
  const asks: any[] = [];
  const d = makeAcpDriver({ ...cfg, ...o.c }, { connect: (c, cwd, h) => fake.connect(c, cwd, h) });
  const h = d.open({
    cwd: "/w",
    mode: o.mode ?? "ask",
    resumeId: o.resumeId,
    model: o.model,
    effort: o.effort,
    onEvent: (e) => events.push(e),
    ask: async (a) => {
      asks.push(a);
      return o.ask ? o.ask() : { decision: "allow", by: "phone" };
    },
  });
  return { fake, events, asks, h };
}

test("没登录（-32000）：先 authenticate 用 agent 类型的登录方式，再重试建会话", async () => {
  const s = setup();
  await until(() => s.events.some((e) => e.k === "session"));
  expect(s.fake.methods().slice(0, 3)).toEqual(["session/new", "authenticate", "session/new"]);
  expect(s.fake.calls[1]!.params).toEqual({ methodId: "grok-login" });
});

test("配置项按 category 认：模式用 set_config_option，不调 set_mode；模型、强度用它们自己的 id", async () => {
  const s = setup({ mode: "edits", model: "grok-4.7", effort: "low" });
  await until(() => s.events.some((e) => e.k === "session"));
  s.h.send("hi");
  await until(() => s.events.some((e) => e.k === "turnEnd"));
  const sets = s.fake.calls.filter((c) => c.method.startsWith("session/set_"));
  expect(sets.map((c) => c.method)).toEqual(["session/set_config_option", "session/set_config_option", "session/set_config_option"]);
  expect(sets.map((c) => [c.params.configId, c.params.value])).toEqual([["agent_mode", "auto-edit"], ["llm", "grok-4.7"], ["effort", "low"]]);
});

test("“每一步都问我”对上 ask 那个模式", async () => {
  const s = setup({ mode: "ask" });
  await until(() => s.events.some((e) => e.k === "session"));
  s.h.send("hi");
  await until(() => s.events.some((e) => e.k === "turnEnd"));
  const m = s.fake.calls.find((c) => c.method === "session/set_config_option")!;
  expect(m.params).toMatchObject({ configId: "agent_mode", value: "ask-every-time" });
});

test("没有 loadSession 能力：接着聊直接 session/resume，不先试 load", async () => {
  const s = setup({ resumeId: "old" });
  s.h.send("接着");
  await until(() => s.events.some((e) => e.k === "turnEnd"));
  expect(s.fake.methods()).not.toContain("session/load");
  expect(s.fake.methods()).toContain("session/resume");
});

test("带回放标记的更新不当成新回复；正常的照收", async () => {
  const s = setup();
  s.fake.prompt = (l) => {
    l.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "旧的" }, _meta: { isReplay: true } });
    l.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "新的" } });
    return { stopReason: "end_turn" };
  };
  await until(() => s.events.some((e) => e.k === "session"));
  s.h.send("hi");
  await until(() => s.events.some((e) => e.k === "turnEnd"));
  const texts = s.events.filter((e) => e.k === "text").map((e: any) => e.text);
  expect(texts).toEqual(["新的"]);
});

test("本会话都同意：选 allow_always；只给 allow_once 时退回它", async () => {
  for (const [opts, want] of [
    [[{ optionId: "a1", kind: "allow_once" }, { optionId: "aa", kind: "allow_always" }, { optionId: "r1", kind: "reject_once" }], "aa"],
    [[{ optionId: "a1", kind: "allow_once" }, { optionId: "r1", kind: "reject_once" }], "a1"],
  ] as const) {
    let picked: any = null;
    const s = setup({ ask: () => ({ decision: "allowSession", by: "phone" }) });
    s.fake.prompt = async (l) => {
      picked = await l.h.onPermission({ toolCall: { toolCallId: "c1", title: "rm x", kind: "execute" }, options: opts });
      return { stopReason: "end_turn" };
    };
    await until(() => s.events.some((e) => e.k === "session"));
    s.h.send("hi");
    await until(() => s.events.some((e) => e.k === "turnEnd"));
    expect(picked?.outcome?.optionId).toBe(want);
    expect(s.asks[0].canAllowForSession).toBe(opts.length === 3);
  }
});

test("收尾等一会儿：prompt 返回后晚到的总结也算进这一轮", async () => {
  const s = setup({ c: { finalizeDelayMs: 50 } });
  s.fake.prompt = (l) => {
    setTimeout(() => l.h.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "晚到的总结" } }), 20);
    return { stopReason: "end_turn" };
  };
  await until(() => s.events.some((e) => e.k === "session"));
  s.h.send("hi");
  await until(() => s.events.some((e) => e.k === "turnEnd"));
  expect(s.events.filter((e) => e.k === "text").map((e: any) => e.text)).toEqual(["晚到的总结"]);
});

test("模型清单按 category 认", () => {
  const l = acpModelList({ configOptions: CONFIG });
  expect(l.models.map((m) => m.id)).toEqual(["grok-4.6", "grok-4.7"]);
  expect(l.models[0]!.efforts).toEqual(["low", "high"]);
  expect(l.default).toEqual({ model: "grok-4.6", effort: "high" });
});

test("登记表里有 Grok：grok agent stdio，不能另开一份，没装不列", () => {
  const d = toolDef("grok")!;
  expect(d).toMatchObject({ name: "Grok", kind: "acp", canFork: false, listWhenMissing: false });
  expect(d.acp!.args).toEqual(["agent", "stdio"]);
  expect(d.acp!.finalizeDelayMs).toBe(3000);
  expect(d.loginHint()).toContain("grok login");
});

test("真 Grok（2026-12-02）：没有“改文件不用问”的模式，edits 时改文件的批准由小助手自己同意，跑命令照样问手机", async () => {
  const opts = [{ optionId: "a1", kind: "allow_once" }, { optionId: "r1", kind: "reject_once" }];
  const picked: any[] = [];
  const s = setup({ mode: "edits", c: { modes: { ask: "default", edits: "default" }, autoApproveEdits: true } });
  s.fake.prompt = async (l) => {
    picked.push(await l.h.onPermission({ toolCall: { toolCallId: "e1", title: "Write a.txt", kind: "edit" }, options: opts }));
    picked.push(await l.h.onPermission({ toolCall: { toolCallId: "x1", title: "rm -rf x", kind: "execute" }, options: opts }));
    return { stopReason: "end_turn" };
  };
  await until(() => s.events.some((e) => e.k === "session"));
  s.h.send("hi");
  await until(() => s.events.some((e) => e.k === "turnEnd"));
  expect(picked.map((p) => p.outcome.optionId)).toEqual(["a1", "a1"]);
  expect(s.asks.map((a) => a.kind)).toEqual(["shell"]);
});

test("设模式失败（工具不认这个模式）：这一轮照常跑，不算失败", async () => {
  const s = setup({ mode: "edits", c: { modes: { ask: "default", edits: "nope" } } });
  const orig = s.fake.handle.bind(s.fake);
  s.fake.init = { ...s.fake.init };
  s.fake.handle = (m: string, p: any, l: any) => {
    if (m === "session/new") return { sessionId: "g1" };
    if (m === "session/set_mode") throw Object.assign(new Error("Invalid params unknown mode id: nope"), { code: -32602 });
    return orig(m, p, l);
  };
  s.fake.authed = true;
  await until(() => s.events.some((e) => e.k === "session"));
  s.h.send("hi");
  await until(() => s.events.some((e) => e.k === "turnEnd"));
  expect((s.events.find((e) => e.k === "turnEnd") as any).outcome).toBe("done");
});

test("登记表里 Grok 两档都用 default，edits 靠自动同意改文件", () => {
  expect(toolDef("grok")!.acp).toMatchObject({ modes: { ask: "default", edits: "default" }, autoApproveEdits: true });
});

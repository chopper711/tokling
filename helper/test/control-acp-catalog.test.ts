// Antigravity 的模型列表和电脑上的会话：全部注入假 connect，不起真的 agy
import { expect, test } from "bun:test";
import type { AcpConnect, AcpHandlers, AcpLink, AcpToolConfig } from "../src/control/acp";
import { acpLister, History, acpReader, acpTranscriber, acpVersioner } from "../src/control/history";
import { acpFetcher, acpModelList } from "../src/control/models";

const cfg: AcpToolConfig = { tool: "antigravity", bin: () => "/x/agy", args: ["acp"], env: {}, modes: { ask: "default", edits: "accept-edits" } };
const noBin: AcpToolConfig = { ...cfg, bin: () => null };

const newSession = {
  sessionId: "s1",
  configOptions: [
    { id: "mode", name: "Mode", type: "select", currentValue: "default", options: [{ value: "default", name: "Default" }] },
    { id: "model", name: "Model", type: "select", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini 4 Neon" }, { value: "claude-opus-5-5", name: "Claude Opus 5.5" }] },
    { id: "thought_level", name: "Thought", type: "select", currentValue: "medium", options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
  ],
};

type Handler = (method: string, params: any, h: AcpHandlers) => any;
function fake(handle: Handler) {
  const st = { connects: 0, closed: 0, calls: [] as { method: string; params: any }[], cwds: [] as string[] };
  const connect: AcpConnect = async (_c, cwd, h) => {
    st.connects++;
    st.cwds.push(cwd);
    const link: AcpLink = {
      request: async (method: string, params: unknown) => {
        st.calls.push({ method, params });
        return handle(method, params, h);
      },
      notify: async () => {},
      exited: new Promise<string>(() => {}),
      close: () => void st.closed++,
    };
    return link as AcpLink;
  };
  return { st, connect };
}

test("模型列表从 configOptions 来，默认值用 currentValue", () => {
  const l = acpModelList(newSession);
  expect(l.models.map((m) => m.id)).toEqual(["gemini-4-neon", "claude-opus-5-5"]);
  expect(l.models[0]).toMatchObject({ name: "Gemini 4 Neon", description: "", efforts: ["low", "medium", "high"] });
  expect(l.default).toEqual({ model: "gemini-4-neon", effort: "medium" });
  expect(acpModelList({ configOptions: [] })).toEqual({ models: [], default: null });
  expect(acpModelList(null)).toEqual({ models: [], default: null });
});

test("fetcher：session/new → session/close → 关连接；没装 agy 抛错且不起进程", async () => {
  const f = fake((m) => (m === "session/new" ? newSession : {}));
  const list = await acpFetcher(cfg, { connect: f.connect })();
  expect(list.models.length).toBe(2);
  expect(f.st.calls.map((c) => c.method)).toEqual(["session/new", "session/close"]);
  expect(f.st.closed).toBe(1);
  const g = fake(() => ({}));
  await expect(acpFetcher(noBin, { connect: g.connect })()).rejects.toThrow("没找到 Antigravity");
  expect(g.st.connects).toBe(0);
});

test("fetcher：超时抛错并关掉连接", async () => {
  const f = fake(() => new Promise(() => {}));
  await expect(acpFetcher(cfg, { connect: f.connect, timeoutMs: 30 })()).rejects.toThrow();
  expect(f.st.closed).toBe(1);
});

test("没装 agy：列表回空，不起进程", async () => {
  const f = fake(() => ({}));
  expect(await acpLister(noBin, new Map(), { connect: f.connect })()).toEqual([]);
  expect(await acpReader(noBin, { connect: f.connect })("a", "/tmp")).toEqual([]);
  expect(await acpTranscriber(noBin, { connect: f.connect })("a", "/tmp")).toEqual([]);
  expect(f.st.connects).toBe(0);
});

test("session/list 超过时限：抛错（让 History 留着上次的），关掉连接", async () => {
  const f = fake(() => new Promise(() => {}));
  await expect(acpLister(cfg, new Map(), { connect: f.connect, timeoutMs: 30 })()).rejects.toThrow();
  expect(f.st.closed).toBe(1);
});

test("History 先扫到一批会话，下一次 lister 超时，仍是上一批", async () => {
  let slow = false;
  const f = fake((m) => {
    if (m !== "session/list") return {};
    return slow ? new Promise(() => {}) : { sessions: [{ sessionId: "a", cwd: "/p/a", title: "x", updatedAt: "2026-11-27T01:00:00.000Z" }] };
  });
  const h = new History({ list: { antigravity: acpLister(cfg, new Map(), { connect: f.connect, timeoutMs: 30 }) }, ttlMs: 0 });
  await h.refresh("antigravity");
  expect(h.sessions("antigravity").map((s) => s.id)).toEqual(["a"]);
  slow = true;
  const err = console.error;
  console.error = () => {};
  try {
    await h.refresh("antigravity");
  } finally {
    console.error = err;
  }
  expect(h.sessions("antigravity").map((s) => s.id)).toEqual(["a"]);
});

test("列表转成 HistSession，seen 里记下 updatedAt", async () => {
  const f = fake((m) =>
    m === "session/list"
      ? { sessions: [{ sessionId: "a", cwd: "/p/a", title: "做点事", updatedAt: "2026-11-27T01:00:00.000Z" }, { sessionId: "", cwd: "/x" }, { sessionId: "b", cwd: "/p/b", updatedAt: "2026-11-27T02:00:00.000Z" }] }
      : {},
  );
  const seen = new Map<string, number>();
  const out = await acpLister(cfg, seen, { connect: f.connect })();
  expect(out).toEqual([
    { tool: "antigravity", id: "a", cwd: "/p/a", title: "做点事", updatedAt: Date.parse("2026-11-27T01:00:00.000Z") },
    { tool: "antigravity", id: "b", cwd: "/p/b", title: "", updatedAt: Date.parse("2026-11-27T02:00:00.000Z") },
  ]);
  expect(seen.get("a")).toBe(Date.parse("2026-11-27T01:00:00.000Z"));
  expect(f.st.closed).toBe(1);
});

const replay = (h: AcpHandlers) => {
  const c = (t: string) => ({ type: "text", text: t });
  h.onUpdate({ sessionUpdate: "user_message_chunk", content: c("你好") });
  h.onUpdate({ sessionUpdate: "agent_message_chunk", content: c("在的") });
  h.onUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", title: "ls", status: "completed" });
};

test("读会话：load 重放的 update 转成条目，用完关掉连接", async () => {
  const f = fake((m, p, h) => {
    if (m === "session/load") {
      replay(h);
      return {};
    }
  });
  const items = await acpReader(cfg, { connect: f.connect })("s1", "/");
  expect(items.map((i) => i.role)).toEqual(["user", "assistant", "activity"]);
  expect(items[0].text).toBe("你好");
  expect(f.st.calls[0]).toEqual({ method: "session/load", params: { sessionId: "s1", cwd: "/", mcpServers: [] } });
  expect(f.st.closed).toBe(1);
  const all = await acpTranscriber(cfg, { connect: f.connect })("s1", "/");
  expect(all.length).toBe(3);
  expect(f.st.closed).toBe(2);
});

test("读会话：cwd 不存在时在临时目录起进程，load 仍带原 cwd；失败也关连接", async () => {
  const f = fake((m) => {
    if (m === "session/load") throw new Error("boom");
  });
  await expect(acpReader(cfg, { connect: f.connect })("s1", "/不存在/的/目录")).rejects.toThrow("boom");
  expect(f.st.cwds[0]).not.toBe("/不存在/的/目录");
  expect(f.st.calls[0].params.cwd).toBe("/不存在/的/目录");
  expect(f.st.closed).toBe(1);
});

test("版本号用 seen 里的 updatedAt，没有就是 null", async () => {
  const seen = new Map([["a", 123]]);
  const v = acpVersioner(seen);
  expect(await v("a", "/")).toBe("123");
  expect(await v("zzz", "/")).toBeNull();
});

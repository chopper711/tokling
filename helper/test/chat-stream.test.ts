// 对话第二版：逐字增量、工具详情、diff、截断、路径替换、节流合并、落盘时机、重启收尾、旧字段兼容。
// 驱动的夹具是从本机真实的 claude / codex 录下来的消息（路径换成了 /work/proj），不起真进程
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDriver, AgentEvent, AgentHandle } from "../src/control/agent";
import { Approvals } from "../src/control/approvals";
import { Chats, OUTPUT_PUSH_MS, TEXT_PUSH_MS } from "../src/control/chats";
import { editDiff, toolDetail } from "../src/control/claude-driver";
import { makeClaudeDriver } from "../src/control/claude-driver";
import { changesDiff, makeCodexDriver, type RpcPipe } from "../src/control/codex-driver";
import { clipDetail, DETAIL_MAX, diffHunks, relPaths, unifiedDiff } from "../src/control/detail";
import type { Project } from "../src/control/projects";
import type { ChatItem, Tool } from "../src/types";

const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, "fixtures", name), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

const tick = () => new Promise((r) => setTimeout(r, 5));

// ───────── 驱动 ─────────

describe("Claude 驱动：增量翻译（真实录下的消息）", () => {
  function run(msgs: unknown[]) {
    const events: AgentEvent[] = [];
    let options: any;
    const query = ((p: { options: unknown }) => {
      options = p.options;
      return Object.assign(
        (async function* () {
          for (const m of msgs) yield m;
          await new Promise(() => {}); // 进程没退，一直挂着
        })(),
        { interrupt: async () => {}, close: () => {} },
      );
    }) as any;
    const d = makeClaudeDriver({ bin: () => "/usr/bin/claude", query, env: {} });
    const h = d.open({ cwd: "/work/proj", mode: "edits", onEvent: (e) => events.push(e), ask: async () => ({ decision: "allow", by: "x" }) });
    return { events, h, options: () => options };
  }

  test("开了 includePartialMessages；文字增量和整段对齐不重复；Write / Edit 出 diff；Bash 出输出和退出码", async () => {
    const r = run(fixture("chat-v2-claude.jsonl"));
    await tick();
    expect(r.options().includePartialMessages).toBe(true);
    const ev = r.events;
    expect(ev[0]).toEqual({ k: "session", id: expect.any(String) });
    // 第一段："开始"：一个增量，然后同 id 的整段
    const firstDelta = ev.find((e) => e.k === "textDelta") as Extract<AgentEvent, { k: "textDelta" }>;
    expect(firstDelta.text).toBe("开始");
    const firstText = ev.find((e) => e.k === "text") as Extract<AgentEvent, { k: "text" }>;
    expect(firstText).toEqual({ k: "text", text: "开始", id: firstDelta.id });
    // 每段的增量拼起来就是整段文字，每段只有一个 text
    const texts = ev.filter((e) => e.k === "text") as Extract<AgentEvent, { k: "text" }>[];
    expect(texts.length).toBe(2);
    for (const t of texts) {
      const joined = ev
        .filter((e): e is Extract<AgentEvent, { k: "textDelta" }> => e.k === "textDelta" && e.id === t.id)
        .map((e) => e.text)
        .join("");
      expect(joined).toBe(t.text);
    }
    const acts = ev.filter((e) => e.k === "activity") as Extract<AgentEvent, { k: "activity" }>[];
    expect(acts.map((a) => [a.kind, a.status])).toEqual([
      ["edit", "running"],
      ["edit", "ok"],
      ["edit", "running"],
      ["edit", "ok"],
      ["shell", "running"],
      ["shell", "error"],
    ]);
    expect(acts[1]).toMatchObject({ detailKind: "diff", detail: "--- /dev/null\n+++ b/c.txt\n@@ -0,0 +1,1 @@\n+one" });
    expect(acts[3]).toMatchObject({ detailKind: "diff", detail: "--- a/c.txt\n+++ b/c.txt\n@@ -1,1 +1,1 @@\n-one\n+two" });
    expect(acts[5]).toMatchObject({ detailKind: "output", detail: "done", exitCode: 3, detailMax: DETAIL_MAX.output });
    // 运行中的没有 detail
    expect(acts[0]!.detail).toBeUndefined();
    expect(ev.at(-1)).toEqual({ k: "turnEnd", outcome: "done" });
  });

  test("子代理的流式事件、思考增量不算；没开流式时整段照旧", async () => {
    const r = run([
      { type: "system", subtype: "init", session_id: "s1" },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: "m1" } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } } },
      { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "想想" } } },
      { type: "stream_event", parent_tool_use_id: "tu_x", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "子代理" } } },
      { type: "stream_event", parent_tool_use_id: "tu_x", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "说话" } } },
      { type: "assistant", parent_tool_use_id: null, message: { id: "m9", content: [{ type: "text", text: "一整段" }] } },
    ]);
    await tick();
    expect(r.events.slice(1)).toEqual([{ k: "text", text: "一整段" }]);
  });

  test("tool_result 的 content 是块数组；Read / Grep / WebFetch / 其它的上限；出错的给报错原文", () => {
    const blocks = [{ type: "text", text: "第一段" }, { type: "image", source: {} }, { type: "text", text: "第二段" }];
    expect(toolDetail("Read", {}, blocks, false, "/w")).toEqual({ detail: "第一段\n[图片]\n第二段", detailKind: "text", detailMax: 4000 });
    expect(toolDetail("Grep", {}, "a.ts:1", false, "/w").detailMax).toBe(4000);
    expect(toolDetail("WebFetch", {}, "摘要", false, "/w").detailMax).toBe(2000);
    expect(toolDetail("Task", {}, "子代理结果", false, "/w").detailMax).toBe(2000);
    expect(toolDetail("Edit", { file_path: "/w/a", old_string: "x", new_string: "y" }, "<tool_use_error>没找到要换的文字</tool_use_error>", true, "/w")).toEqual({
      detail: "没找到要换的文字",
      detailKind: "output",
      detailMax: 16000,
    });
    expect(toolDetail("Bash", { command: "true" }, "", false, "/w")).toEqual({ detail: "", detailKind: "output", detailMax: 16000, exitCode: 0 });
    expect(toolDetail("Read", {}, "", false, "/w")).toEqual({});
  });

  test("MultiEdit 一个文件头、多个块；没有路径不算 diff", () => {
    const d = editDiff("MultiEdit", { file_path: "/w/src/a.ts", edits: [{ old_string: "a", new_string: "b" }, { old_string: "c\nd", new_string: "c\ne" }] }, "/w");
    expect(d).toBe("--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n@@ -1,2 +1,2 @@\n c\n-d\n+e");
    expect(editDiff("Edit", {}, "/w")).toBeNull();
    expect(editDiff("Read", { file_path: "/w/a" }, "/w")).toBeNull();
  });
});

describe("Codex 驱动：增量翻译（真实录下的通知）", () => {
  function run() {
    const events: AgentEvent[] = [];
    const written: any[] = [];
    let lineFn: (l: string) => void = () => {};
    const pipe: RpcPipe = { write: (l) => written.push(JSON.parse(l)), onLine: (fn) => (lineFn = fn), onExit: () => {}, kill: () => {} };
    const d = makeCodexDriver({ bin: () => "/usr/bin/codex", spawn: () => pipe, env: {} });
    const h = d.open({ cwd: "/work/proj", mode: "edits", onEvent: (e) => events.push(e), ask: async () => ({ decision: "allow", by: "x" }) });
    const push = (o: unknown) => lineFn(JSON.stringify(o));
    const last = (m: string) => [...written].reverse().find((x) => x.method === m);
    return { events, h, push, last };
  }

  test("agentMessage 增量 → textDelta，完成 → 同 id 的 text；命令输出增量 → toolOutput，完成带全量、退出码、耗时；fileChange 出 diff", async () => {
    const r = run();
    await tick();
    r.push({ jsonrpc: "2.0", id: r.last("initialize").id, result: {} });
    await tick();
    r.push({ jsonrpc: "2.0", id: r.last("thread/start").id, result: { thread: { id: "th" } } });
    await tick();
    r.h.send("hi");
    r.push({ jsonrpc: "2.0", id: r.last("turn/start").id, result: { turn: { id: "t1" } } });
    for (const m of fixture("chat-v2-codex.jsonl")) r.push(m);
    await tick();
    const ev = r.events.slice(1);
    const deltas = ev.filter((e) => e.k === "textDelta") as Extract<AgentEvent, { k: "textDelta" }>[];
    const texts = ev.filter((e) => e.k === "text") as Extract<AgentEvent, { k: "text" }>[];
    expect(texts.map((t) => t.text)).toEqual(["开始执行。", "已完成。"]);
    for (const t of texts) expect(deltas.filter((d) => d.id === t.id).map((d) => d.text).join("")).toBe(t.text);
    expect(ev.find((e) => e.k === "toolOutput")).toEqual({ k: "toolOutput", id: "exec-f1a3462f-1623-4b97-b783-b5b04876ae66", text: "y\n" });
    const acts = ev.filter((e) => e.k === "activity") as Extract<AgentEvent, { k: "activity" }>[];
    expect(acts[1]).toMatchObject({ kind: "shell", status: "ok", detail: "x\ny\n", detailKind: "output", exitCode: 0, durationMs: 904 });
    expect(acts[2]).toMatchObject({ kind: "edit", status: "running", detailKind: "diff", detail: "--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1,1 @@\n+hello" });
    expect(acts[5]).toMatchObject({ kind: "edit", status: "ok", detail: "--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-hello\n+world" });
    expect(ev.at(-1)).toEqual({ k: "turnEnd", outcome: "done" });
  });

  test("patchUpdated 更新 diff；删除全是 -；改名写新路径；没有内容的修改不出头", () => {
    expect(changesDiff([{ path: "/work/proj/x", kind: { type: "delete" }, diff: "a\nb\n" }], "/work/proj")).toBe("--- a/x\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b");
    expect(changesDiff([{ path: "/work/proj/x", kind: { type: "update", move_path: "/work/proj/y" }, diff: "" }], "/work/proj")).toBe("--- a/x\n+++ b/y");
    expect(changesDiff([{ path: "/work/proj/x", kind: { type: "update", move_path: null }, diff: "" }], "/work/proj")).toBe("");
  });

  test("没有 itemId 的增量丢掉；patchUpdated 发 running 的新 diff", async () => {
    const r = run();
    await tick();
    r.push({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { delta: "x" } });
    r.push({ jsonrpc: "2.0", method: "item/commandExecution/outputDelta", params: { delta: "x" } });
    r.push({ jsonrpc: "2.0", method: "item/fileChange/patchUpdated", params: { itemId: "f1", changes: [{ path: "/work/proj/a", kind: { type: "update", move_path: null }, diff: "@@ -1 +1 @@\n-a\n+b\n" }] } });
    expect(r.events).toEqual([
      { k: "activity", kind: "edit", summary: "/work/proj/a", status: "running", id: "f1", detail: "--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b", detailKind: "diff", detailMax: 16000 },
    ]);
  });
});

// ───────── diff、截断、路径 ─────────

describe("diff", () => {
  test("相同的头尾当上下文，最多 3 行；隔得远的改动分成两块", () => {
    const a = Array.from({ length: 20 }, (_, i) => `L${i + 1}`);
    const b = [...a];
    b[1] = "改2";
    b[15] = "改16";
    expect(diffHunks(a.join("\n"), b.join("\n"))).toBe(
      ["@@ -1,5 +1,5 @@", " L1", "-L2", "+改2", " L3", " L4", " L5", "@@ -13,7 +13,7 @@", " L13", " L14", " L15", "-L16", "+改16", " L17", " L18", " L19"].join("\n"),
    );
  });

  test("一样的文字没有块；新建是全加；\\r\\n 当换行", () => {
    expect(diffHunks("a\nb", "a\nb")).toBe("");
    expect(unifiedDiff("n.txt", "", "x\r\ny\n", "add")).toBe("--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+x\n+y");
  });

  test("插入在中间", () => {
    expect(diffHunks("a\nc", "a\nb\nc")).toBe("@@ -1,2 +1,3 @@\n a\n+b\n c");
  });

  test("太大算不动时整段删、整段加，不卡住", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`).join("\n");
    const t = Date.now();
    const d = diffHunks(a, b);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(d.split("\n").filter((l) => l.startsWith("-")).length).toBe(3000);
    expect(d.split("\n").filter((l) => l.startsWith("+")).length).toBe(3000);
  });
});

describe("截断和路径替换", () => {
  test("命令输出留末尾，diff / 文字留开头；按字算，不劈开汉字", () => {
    expect(clipDetail("一二三四五", "output", 3)).toEqual({ detail: "三四五", truncated: true });
    expect(clipDetail("一二三四五", "diff", 3)).toEqual({ detail: "一二三", truncated: true });
    expect(clipDetail("😀😀", "text", 1)).toEqual({ detail: "😀", truncated: true });
    expect(clipDetail("短", "text", 3)).toEqual({ detail: "短", truncated: false });
  });

  test("项目根 → 相对路径，用户目录 → ~；/Users/me2 不算 /Users/me", () => {
    const home = "/Users/me";
    const root = "/Users/me/work/proj";
    expect(relPaths("cat /Users/me/work/proj/src/a.ts", root, home)).toBe("cat src/a.ts");
    expect(relPaths("cd /Users/me/work/proj && ls", root, home)).toBe("cd . && ls");
    expect(relPaths("/Users/me/.zshrc 和 /Users/me", root, home)).toBe("~/.zshrc 和 ~");
    expect(relPaths("/Users/me2/x /Users/me/work/project2/y", root, home)).toBe("/Users/me2/x ~/work/project2/y");
    // 项目就是用户目录：只换成 ~，不把整个用户目录当项目根
    expect(relPaths("/Users/me/a", home, home)).toBe("~/a");
    // Windows
    expect(relPaths("C:\\Users\\me\\p\\a.ts", "C:\\Users\\me\\p", "C:\\Users\\me")).toBe("a.ts");
  });
});

// ───────── chats.ts ─────────

type OpenOpts = Parameters<AgentDriver["open"]>[0];

class FakeHandle implements AgentHandle {
  constructor(public opts: OpenOpts) {}
  send() {}
  async interrupt() {}
  close() {}
  ev(e: AgentEvent) {
    this.opts.onEvent(e);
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
}

interface FakeTimer {
  fn: () => void;
  ms: number;
  cleared: boolean;
}

const PROJECT: Project = { id: "p1", name: "demo", path: "/home/me/demo", tools: ["claude"] };
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(dir?: string) {
  const d = dir ?? mkdtempSync(join(tmpdir(), "tp-stream-"));
  if (!dir) dirs.push(d);
  const claude = new FakeDriver("claude");
  const events: any[] = [];
  const timers: FakeTimer[] = [];
  let clock = Date.parse("2026-11-26T10:00:00Z");
  const chats = new Chats({
    drivers: { claude },
    approvals: new Approvals(),
    dir: d,
    home: "/home/me",
    now: () => clock,
    emit: (e) => events.push(structuredClone(e)),
    setTimer: ((fn: () => void, ms: number) => {
      const t: FakeTimer = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    }) as unknown as typeof setTimeout,
    clearTimer: ((t: FakeTimer | undefined) => {
      if (t) t.cleared = true;
    }) as unknown as typeof clearTimeout,
  });
  const live = () => timers.filter((t) => !t.cleared);
  const fire = (ms: number) => {
    for (const t of timers.filter((x) => x.ms === ms && !x.cleared)) {
      t.cleared = true;
      t.fn();
    }
  };
  const tick = (ms: number) => (clock += ms);
  const file = () => join(d, "control-chats", "claude_s1.jsonl");
  const lines = (): ChatItem[] => readFileSync(file(), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const chatEmits = (n: number): ChatItem[] => events.filter((e) => e.type === "chat" && e.item.n === n).map((e) => e.item);
  return { dir: d, chats, claude, events, timers, live, fire, tick, file, lines, chatEmits };
}

async function start(env: ReturnType<typeof setup>) {
  const p = env.chats.start({ tool: "claude", project: PROJECT, mode: "ask", text: "你好", clientMsgId: "c1", deviceId: "dev" });
  const h = env.claude.opens.at(-1)!;
  h.ev({ k: "session", id: "s1" });
  const s = await p;
  return { h, key: s.key };
}

describe("chats：逐字回复", () => {
  test("第一次增量马上建条（streaming，不落盘）；150 毫秒内的合并成一次；结束推最终版并落盘", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "textDelta", id: "m#0", text: "你" });
    expect(env.chatEmits(2)).toEqual([expect.objectContaining({ role: "assistant", text: "你", streaming: true })]);
    // 还没落盘
    expect(env.lines().map((i) => i.n)).toEqual([1]);
    h.ev({ k: "textDelta", id: "m#0", text: "好" });
    h.ev({ k: "textDelta", id: "m#0", text: "呀" });
    // 时间没走：攒着，约了一个 150 毫秒的定时器
    expect(env.chatEmits(2).length).toBe(1);
    expect(env.live().filter((t) => t.ms === TEXT_PUSH_MS).length).toBe(1);
    env.tick(TEXT_PUSH_MS);
    env.fire(TEXT_PUSH_MS);
    expect(env.chatEmits(2).at(-1)).toMatchObject({ text: "你好呀", streaming: true });
    // 离上次已经过了 200 毫秒：下一个增量直接推
    env.tick(200);
    h.ev({ k: "textDelta", id: "m#0", text: "！" });
    expect(env.chatEmits(2).at(-1)).toMatchObject({ text: "你好呀！", streaming: true });
    // 分页拿到的是当前版本
    expect(env.chats.items(key).items[1]).toMatchObject({ n: 2, text: "你好呀！", streaming: true });
    // 整段到了：以整段为准，不带 streaming，落盘，攒着的定时器作废
    h.ev({ k: "textDelta", id: "m#0", text: "x" });
    h.ev({ k: "text", id: "m#0", text: "你好呀！x" });
    const fin = env.chatEmits(2).at(-1)!;
    expect(fin.text).toBe("你好呀！x");
    expect("streaming" in fin).toBe(false);
    expect(env.live().filter((t) => t.ms <= TEXT_PUSH_MS).length).toBe(0);
    const saved = env.lines().filter((i) => i.n === 2);
    expect(saved).toEqual([expect.objectContaining({ text: "你好呀！x" })]);
    expect("streaming" in saved[0]!).toBe(false);
  });

  test("不带 id 的 text 照旧一整条；两段交替各算各的", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "text", text: "整段" });
    h.ev({ k: "textDelta", id: "a", text: "A" });
    h.ev({ k: "textDelta", id: "b", text: "B" });
    h.ev({ k: "text", id: "b", text: "B完" });
    h.ev({ k: "text", id: "a", text: "" }); // 整段是空的：留攒到的
    expect(env.chats.items(key).items.map((i) => [i.n, i.text, i.streaming])).toEqual([
      [1, "你好", undefined],
      [2, "整段", undefined],
      [3, "A", undefined],
      [4, "B完", undefined],
    ]);
  });

  test("一轮停了还没等到整段：按已有文字收尾再记已停止", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "textDelta", id: "m#0", text: "写到一半" });
    h.ev({ k: "turnEnd", outcome: "aborted" });
    const items = env.chats.items(key).items;
    expect(items.map((i) => [i.role, i.text, i.streaming])).toEqual([
      ["user", "你好", undefined],
      ["assistant", "写到一半", undefined],
      ["system", "已停止", undefined],
    ]);
    expect(env.chatEmits(2).at(-1)!.streaming).toBeUndefined();
    expect(env.lines().find((i) => i.n === 2)).toMatchObject({ text: "写到一半" });
  });

  test("进程没了（fatal）也收尾", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "textDelta", id: "m#0", text: "半截" });
    h.ev({ k: "fatal", reason: "挂了" });
    expect(env.chats.items(key).items.find((i) => i.role === "assistant")!.streaming).toBeUndefined();
  });
});

describe("chats：工具详情", () => {
  test("运行中的输出 300 毫秒合并一次、不落盘；结束时带全量、退出码、耗时并落盘一次", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "activity", kind: "shell", summary: "make", status: "running", id: "c1" });
    const before = readFileSync(env.file(), "utf8");
    h.ev({ k: "toolOutput", id: "c1", text: "building /home/me/demo/src\n" });
    h.ev({ k: "toolOutput", id: "c1", text: "ok\n" });
    expect(env.chatEmits(2).length).toBe(1); // 只有建条那次
    env.tick(OUTPUT_PUSH_MS);
    env.fire(OUTPUT_PUSH_MS);
    expect(env.chatEmits(2).at(-1)).toMatchObject({ status: "running", detail: "building src\nok\n", detailKind: "output" });
    // 输出更新不碰文件
    expect(readFileSync(env.file(), "utf8")).toBe(before);
    env.tick(1200);
    h.ev({ k: "activity", kind: "shell", summary: "make", status: "ok", id: "c1", detail: "building /home/me/demo/src\nok\ndone\n", detailKind: "output", detailMax: 16000, exitCode: 0 });
    const fin = env.chatEmits(2).at(-1)!;
    expect(fin).toMatchObject({ status: "ok", detail: "building src\nok\ndone\n", exitCode: 0, durationMs: 1500 });
    expect(fin.detailTruncated).toBeUndefined();
    const saved = env.lines().filter((i) => i.n === 2);
    expect(saved.length).toBe(2); // 建条一次、定下来一次
    expect(saved[1]).toMatchObject({ status: "ok", exitCode: 0, durationMs: 1500 });
    expect(env.chats.items(key).items[1]).toMatchObject({ detail: "building src\nok\ndone\n" });
    // 结束后再来的输出不管
    h.ev({ k: "toolOutput", id: "c1", text: "迟到" });
    expect(env.chats.items(key).items[1]!.detail).toBe("building src\nok\ndone\n");
  });

  test("输出超过 16000 只留末尾并标 detailTruncated；驱动结束时没给全量就留攒到的", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "activity", kind: "shell", summary: "yes", status: "running", id: "c1" });
    for (let i = 0; i < 30; i++) h.ev({ k: "toolOutput", id: "c1", text: `${String(i).padStart(2, "0")}${"y".repeat(998)}` });
    h.ev({ k: "activity", kind: "shell", summary: "yes", status: "error", id: "c1", exitCode: 130 });
    const it = env.chats.items(key).items[1]!;
    expect([...it.detail!].length).toBe(16000);
    expect(it.detail!.endsWith("y")).toBe(true);
    expect(it.detail!.startsWith("14yyy")).toBe(true);
    expect(it.detail).toContain("29yyy");
    expect(it).toMatchObject({ detailTruncated: true, exitCode: 130, status: "error" });
  });

  test("diff 超上限截开头；Read 4000；路径替换在截断之前；被拒绝的没有 detail 和耗时", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "activity", kind: "edit", summary: "a", status: "running", id: "e1" });
    h.ev({ k: "activity", kind: "edit", summary: "a", status: "ok", id: "e1", detail: "--- a/x\n" + "+".repeat(20000), detailKind: "diff", detailMax: 16000 });
    h.ev({ k: "activity", kind: "read", summary: "r", status: "ok", id: "r1", detail: "/home/me/demo/" + "z".repeat(5000), detailKind: "text", detailMax: 4000 });
    h.ev({ k: "activity", kind: "shell", summary: "rm", status: "running", id: "d1" });
    h.ev({ k: "activity", kind: "shell", summary: "rm", status: "denied", id: "d1" });
    const items = env.chats.items(key).items;
    expect(items[1]!.detail!.startsWith("--- a/x\n+++")).toBe(true);
    expect([...items[1]!.detail!].length).toBe(16000);
    expect(items[1]!.detailTruncated).toBe(true);
    expect(items[2]!.detail).toBe("z".repeat(4000));
    expect(items[3]!.detail).toBeUndefined();
    expect(items[3]!.durationMs).toBeUndefined();
  });

  test("一轮失败时还在跑的命令改成 error，攒到的输出留着、定时器作废", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "activity", kind: "shell", summary: "make", status: "running", id: "c1" });
    h.ev({ k: "toolOutput", id: "c1", text: "半截输出" });
    h.ev({ k: "turnEnd", outcome: "failed", reason: "额度没了" });
    const it = env.chats.items(key).items[1]!;
    expect(it).toMatchObject({ status: "error", detail: "半截输出" });
    expect(env.live().filter((t) => t.ms === OUTPUT_PUSH_MS).length).toBe(0);
  });
});

describe("chats：重启收尾和旧记录兼容", () => {
  test("小助手退出时还在吐的回复按已有文字落盘；下次启动读出来不带 streaming", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "textDelta", id: "m#0", text: "说到一半" });
    h.ev({ k: "activity", kind: "shell", summary: "make", status: "running", id: "c1" });
    h.ev({ k: "toolOutput", id: "c1", text: "编译中" });
    env.chats.stop();
    const env2 = setup(env.dir);
    const items = env2.chats.items(key).items;
    expect(items.map((i) => [i.role, i.text, i.streaming, i.status])).toEqual([
      ["user", "你好", undefined, undefined],
      ["assistant", "说到一半", undefined, undefined],
      ["activity", "跑了 make", undefined, "error"],
      ["system", "小助手重启了，这一轮没跑完", undefined, undefined],
    ]);
    expect(items[2]!.detail).toBe("编译中");
    // 文件整理过：每个 n 只剩一行
    const ns = env2.lines().map((i) => i.n);
    expect(ns).toEqual([...new Set(ns)]);
  });

  test("记录里同一个 n 有好几行、还有标着 streaming 的（比如被强杀）：后写的为准，收尾并整理文件", () => {
    const dir = mkdtempSync(join(tmpdir(), "tp-stream-"));
    dirs.push(dir);
    const at = "2026-11-26T09:00:00.000Z";
    writeFileSync(
      join(dir, "control-sessions.json"),
      JSON.stringify([{ key: "claude:s1", tool: "claude", resumeId: "s1", ids: ["s1"], cwd: "/home/me/demo", project: "demo", mode: "ask", deviceId: "d", title: "t", createdAt: at, updatedAt: at, running: false, queued: 0 }]),
    );
    mkdirSync(join(dir, "control-chats"));
    const rows = [
      { n: 1, at, role: "user", text: "旧版的一条" },
      { n: 2, at, role: "activity", text: "正在跑 ls", kind: "shell", status: "running" },
      { n: 2, at, role: "activity", text: "跑了 ls", kind: "shell", status: "ok", detail: "a\nb", detailKind: "output", exitCode: 0 },
      { n: 3, at, role: "assistant", text: "半截", streaming: true },
    ];
    writeFileSync(join(dir, "control-chats", "claude_s1.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const env = setup(dir);
    const items = env.chats.items("claude:s1").items;
    expect(items).toEqual([
      { n: 1, at, role: "user", text: "旧版的一条" },
      { n: 2, at, role: "activity", text: "跑了 ls", kind: "shell", status: "ok", detail: "a\nb", detailKind: "output", exitCode: 0 },
      { n: 3, at, role: "assistant", text: "半截" },
    ]);
    expect(env.lines().length).toBe(3);
  });

  test("旧驱动的事件（不带 detail）出来的条目没有新字段", async () => {
    const env = await setup();
    const { h, key } = await start(env);
    h.ev({ k: "text", text: "好" });
    h.ev({ k: "activity", kind: "read", summary: "/home/me/demo/a.ts", status: "running", id: "r" });
    h.ev({ k: "activity", kind: "read", summary: "/home/me/demo/a.ts", status: "ok", id: "r" });
    for (const it of env.chats.items(key).items) {
      for (const f of ["streaming", "detail", "detailKind", "detailTruncated", "exitCode"]) expect(f in it).toBe(false);
    }
  });
});

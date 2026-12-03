// 会话解析器和状态机的单元测试。夹具是本机真实日志里抽的行（用户提问、命令输出已去掉）
import { describe, expect, test } from "bun:test";
import claudeFx from "./fixtures/claude.json";
import codexFx from "./fixtures/codex.json";
import { parseClaudeLine } from "../src/sessions/claude";
import { describeExec, parseCodexLine } from "../src/sessions/codex";
import type { Ev } from "../src/sessions/events";
import { newStats, RULES, Sess, type Cx } from "../src/sessions/machine";
import { redact } from "../src/sessions/privacy";
import type { SessionEventType } from "../src/types";

const C = claudeFx as Record<string, any>;
const X = codexFx as Record<string, any>;
const line = (o: any) => JSON.stringify(o);
const kinds = (evs: Ev[]) => evs.map((e) => e.k);

describe("Claude 解析器", () => {
  test("用户提问 → prompt，带 cwd / 权限模式，不带原文", () => {
    const p = parseClaudeLine(line(C.prompt))!;
    expect(p.sid).toBe(C.prompt.sessionId);
    expect(kinds(p.evs)).toEqual(["meta", "prompt"]);
    const meta = p.evs[0] as any;
    expect(meta.permissionMode).toBe(C.prompt.permissionMode);
    expect(meta.entry).toBe("desktop");
    expect(JSON.stringify(p.evs)).not.toContain("用户提问");
  });

  test("assistant 的 thinking / tool_use / end_turn 文本", () => {
    expect(kinds(parseClaudeLine(line(C.thinking))!.evs)).toEqual(["meta", "meta", "usage", "thinking"]);
    const tool = parseClaudeLine(line(C.tool_bash))!.evs.find((e) => e.k === "toolUse") as any;
    expect(tool.name).toBe("Bash");
    expect(tool.kind).toBe("shell");
    expect(tool.permKey).toBe("Bash:which");
    expect(tool.summary).toContain("which mysql");
    const end = parseClaudeLine(line(C.end_turn))!.evs.find((e) => e.k === "endTurn") as any;
    expect(end.question).toBe(true);
  });

  test("工具结果带事后的 permissionDecision", () => {
    const r1 = parseClaudeLine(line(C.result_config))!.evs.find((e) => e.k === "toolResult") as any;
    expect(r1.decision.source).toBe("config");
    const r2 = parseClaudeLine(line(C.result_user))!.evs.find((e) => e.k === "toolResult") as any;
    expect(r2.decision.source.startsWith("user")).toBe(true);
  });

  test("中断、报错、压缩、排队、标题、额度用完", () => {
    expect(kinds(parseClaudeLine(line(C.interrupt))!.evs)).toContain("aborted");
    const err = parseClaudeLine(line(C.api_error))!.evs.find((e) => e.k === "apiError") as any;
    expect(err.attempt).toBe(1);
    expect(err.max).toBe(10);
    expect(kinds(parseClaudeLine(line(C.compact))!.evs)).toContain("compact");
    expect(kinds(parseClaudeLine(line(C.turn_duration))!.evs)).toContain("turnEndConfirm");
    const q = parseClaudeLine(line(C.queue_enq))!.evs[0] as any;
    expect(q).toMatchObject({ k: "queue", op: "enqueue" });
    expect(JSON.stringify(q)).not.toContain("用户提问");
    expect(parseClaudeLine(line(C.custom_title))!.evs[0]).toMatchObject({ k: "meta", title: "示例会话标题", titleRank: 2 });
    expect(parseClaudeLine(line(C.rate_limit))!.evs.find((e) => e.k === "fatal")).toMatchObject({ reason: "quota" });
  });

  test("AskUserQuestion 是等你选择的工具", () => {
    const ev = parseClaudeLine(line(C.ask))!.evs.find((e) => e.k === "toolUse") as any;
    expect(ev.name).toBe("AskUserQuestion");
  });

  test("坏行不抛错", () => {
    expect(parseClaudeLine("{not json")).toBeNull();
    expect(parseClaudeLine("")).toBeNull();
  });
});

describe("Codex 解析器", () => {
  test("session_meta 记下会话 id，后面的行沿用", () => {
    const st: any = {};
    const meta = parseCodexLine(line(X.session_meta), st)!;
    expect(meta.sid).toBe(X.session_meta.payload.session_id);
    expect(meta.evs[0]).toMatchObject({ k: "meta", entry: "desktop" });
    const ctx = parseCodexLine(line(X.turn_context), st)!;
    expect(ctx.sid).toBe(meta.sid);
    expect(ctx.evs[0]).toMatchObject({ k: "meta", approvalNever: true });
  });

  test("一轮：开始 → 思考 → 跑命令 → 结果 → 写回复 → 完成 / 中断", () => {
    const st: any = {};
    expect(kinds(parseCodexLine(line(X.task_started), st)!.evs)).toEqual(["prompt"]);
    expect(kinds(parseCodexLine(line(X.reasoning), st)!.evs)).toEqual(["thinking"]);
    const call = parseCodexLine(line(X.custom_tool_call), st)!.evs;
    expect(call[0]).toMatchObject({ k: "meta", title: "了解知识库入口与问答接口，制作小程序前端" });
    expect(call[1]).toMatchObject({ k: "toolUse", name: "exec_command", kind: "shell", id: X.custom_tool_call.payload.call_id });
    expect(parseCodexLine(line(X.custom_tool_call_output), st)!.evs[0]).toMatchObject({ k: "toolResult" });
    expect(kinds(parseCodexLine(line(X.agent_message), st)!.evs)).toEqual(["writing", "reply"]);
    expect(kinds(parseCodexLine(line(X.task_complete), st)!.evs)).toEqual(["reply", "complete"]);
    expect(parseCodexLine(line(X.turn_aborted), st)!.evs[0]).toMatchObject({ k: "aborted", reason: "interrupted" });
  });

  test("token_count → 用量和上下文占用，同一累计值不重复记", () => {
    const st: any = {};
    const u = parseCodexLine(line(X.token_count), st)!.evs[0] as any;
    expect(u.k).toBe("usage");
    expect(u.tokens).toBeGreaterThan(0);
    expect(u.contextPercent).toBeGreaterThan(0);
    expect(parseCodexLine(line(X.token_count), st)!.evs[0].k).toBe("activity");
  });

  test("子代理的 rollout 文件（thread_source=subagent）归到父会话", () => {
    const st: any = {};
    const meta = { ...X.session_meta, payload: { ...X.session_meta.payload, id: "child-thread", thread_source: "subagent", source: { subagent: { thread_spawn: { parent_thread_id: X.session_meta.payload.session_id, depth: 1 } } } } };
    const p1 = parseCodexLine(line(meta), st)!;
    expect(p1).toMatchObject({ sid: X.session_meta.payload.session_id, side: true, agentId: "child-thread" });
    // 开头抄来的父会话 session_meta 不改认定
    expect(parseCodexLine(line(X.session_meta), st)!.side).toBe(true);
    const done = parseCodexLine(line(X.task_complete), st)!;
    expect(done.side).toBe(true);
    expect(kinds(done.evs)).toContain("complete");
  });

  test("exec 里的 apply_patch 认成改文件", () => {
    expect(describeExec('tools.apply_patch(`*** Begin Patch\n*** Update File: src/a.ts\n@@`)')).toMatchObject({ name: "apply_patch", summary: "a.ts" });
  });
});

// ───────── 状态机 ─────────

function harness(tool: "claude" | "codex" = "claude") {
  const events: { type: SessionEventType; quiet?: boolean; state: string; need?: string }[] = [];
  const s = new Sess(`${tool}:test`, tool);
  const cx = (now: number): Cx => ({
    now,
    stats: newStats(),
    emit: (type, ss, o) => void (type !== "progress" && events.push({ type, quiet: o.quiet, state: ss.state, need: ss.need })),
  });
  return { s, events, cx };
}

const T0 = Date.parse("2026-11-25T10:00:00Z");

describe("状态机", () => {
  test("开始 → 用工具 → 完成（end_turn 后 3 秒才发，短任务标 quiet）", () => {
    const { s, events, cx } = harness();
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "toolUse", t: T0 + 1000, id: "a", name: "Read", kind: "read", permKey: "Read" }, cx(T0 + 1000));
    expect(s.phase).toBe("tool");
    s.apply({ k: "toolResult", t: T0 + 2000, id: "a" }, cx(T0 + 2000));
    s.apply({ k: "endTurn", t: T0 + 5000, msgId: "m", question: false }, cx(T0 + 5000));
    s.tick(cx(T0 + 6000));
    expect(s.state).toBe("working");
    s.tick(cx(T0 + 8100));
    expect(s.state).toBe("idle");
    expect(events.map((e) => e.type)).toEqual(["started", "done"]);
    expect(events[1].quiet).toBe(true);
    expect(s.last).toMatchObject({ outcome: "done", durationSec: 5 });
  });

  test("end_turn 之后 3 秒内又有新回复：撤销完成", () => {
    const { s, events, cx } = harness();
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "endTurn", t: T0 + 30_000, msgId: "m1", question: false }, cx(T0 + 30_000));
    s.apply({ k: "thinking", t: T0 + 31_000, msgId: "m2" }, cx(T0 + 31_000));
    s.tick(cx(T0 + 40_000));
    expect(s.state).toBe("working");
    expect(events.map((e) => e.type)).toEqual(["started"]);
  });

  test("AskUserQuestion 没结果 → 需要操作·选择（可靠）；结果回来 → resolved", () => {
    const { s, events, cx } = harness();
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "toolUse", t: T0 + 1000, id: "q", name: "AskUserQuestion", kind: "other", permKey: "AskUserQuestion" }, cx(T0 + 1000));
    expect(s.state).toBe("needsAction");
    expect(s.need).toBe("choice");
    expect(s.confidence).toBe("high");
    s.apply({ k: "toolResult", t: T0 + 60_000, id: "q" }, cx(T0 + 60_000));
    expect(s.state).toBe("working");
    expect(events.map((e) => e.type)).toEqual(["started", "needsAction", "resolved"]);
  });

  test("权限推断：默认模式下 Edit 8 秒没结果 → 可能在等批准；跳过权限模式下不推断", () => {
    const { s, events, cx } = harness();
    s.apply({ k: "meta", permissionMode: "default" }, cx(T0));
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "toolUse", t: T0 + 1000, id: "e", name: "Edit", kind: "edit", permKey: "Edit" }, cx(T0 + 1000));
    s.tick(cx(T0 + 5000));
    expect(s.state).toBe("working");
    s.tick(cx(T0 + 9500));
    expect(s.state).toBe("needsAction");
    expect(s.need).toBe("permission");
    expect(s.confidence).toBe("guess");
    expect(s.source).toBe("infer");
    // 事后发现是配置放行的 → 记误报
    const c = cx(T0 + 12_000);
    s.apply({ k: "toolResult", t: T0 + 12_000, id: "e", decision: { decision: "accept", source: "config" } }, c);
    expect(c.stats.perm.falsePositives).toBe(1);
    expect(events.map((e) => e.type)).toEqual(["started", "needsAction", "resolved"]);

    const b = harness();
    b.s.apply({ k: "meta", permissionMode: "bypassPermissions" }, b.cx(T0));
    b.s.apply({ k: "prompt", t: T0 }, b.cx(T0));
    b.s.apply({ k: "toolUse", t: T0 + 1000, id: "e", name: "Edit", kind: "edit", permKey: "Edit" }, b.cx(T0 + 1000));
    b.s.tick(b.cx(T0 + 20_000));
    expect(b.s.state).toBe("working");
  });

  test("之前同类工具是配置放行的 → 这次不推断", () => {
    const { s, cx } = harness();
    s.apply({ k: "meta", permissionMode: "default" }, cx(T0));
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "toolUse", t: T0 + 100, id: "1", name: "Bash", kind: "shell", permKey: "Bash:git" }, cx(T0 + 100));
    s.apply({ k: "toolResult", t: T0 + 200, id: "1", decision: { decision: "accept", source: "config" } }, cx(T0 + 200));
    s.apply({ k: "toolUse", t: T0 + 300, id: "2", name: "Bash", kind: "shell", permKey: "Bash:git" }, cx(T0 + 300));
    s.tick(cx(T0 + 30_000));
    expect(s.state).toBe("working");
  });

  test("中断 → aborted；以问句结尾的完成 → 推测等你回复", () => {
    const a = harness();
    a.s.apply({ k: "prompt", t: T0 }, a.cx(T0));
    a.s.apply({ k: "aborted", t: T0 + 4000, reason: "interrupted" }, a.cx(T0 + 4000));
    expect(a.s.state).toBe("idle");
    expect(a.s.last).toMatchObject({ outcome: "aborted", reason: "interrupted" });

    const q = harness();
    q.s.apply({ k: "prompt", t: T0 }, q.cx(T0));
    q.s.apply({ k: "endTurn", t: T0 + 60_000, msgId: "m", question: true }, q.cx(T0 + 60_000));
    q.s.tick(q.cx(T0 + 64_000));
    expect(q.events.map((e) => e.type)).toEqual(["started", "done"]);
    expect(q.events[1].quiet).toBeFalsy();
    expect(q.s.state).toBe("needsAction");
    expect(q.s.need).toBe("reply");
    expect(q.s.confidence).toBe("guess");
  });

  test("额度用完 → failed；10 分钟没动静 → 可能卡住；30 分钟 → 退场", () => {
    const f = harness();
    f.s.apply({ k: "prompt", t: T0 }, f.cx(T0));
    f.s.apply({ k: "fatal", t: T0 + 1000, reason: "quota" }, f.cx(T0 + 1000));
    expect(f.s.state).toBe("failed");
    expect(f.s.last?.reason).toBe("quota");

    const st = harness();
    st.s.apply({ k: "prompt", t: T0 }, st.cx(T0));
    st.s.tick(st.cx(T0 + RULES.stallMs + 1000));
    expect(st.s.state).toBe("stalled");
    st.s.apply({ k: "thinking", t: T0 + RULES.stallMs + 2000 }, st.cx(T0 + RULES.stallMs + 2000));
    expect(st.s.state).toBe("working");
    expect(st.s.tick(st.cx(T0 + RULES.stallMs + 2000 + RULES.goneMs))).toBe(false);
    expect(st.events.map((e) => e.type)).toEqual(["started", "stalled", "resumed", "ended"]);
  });

  test("Codex：task_complete 直接完成；approval_policy=never 不推断等批准", () => {
    const { s, events, cx } = harness("codex");
    s.apply({ k: "meta", approvalNever: true }, cx(T0));
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "toolUse", t: T0 + 1000, id: "c", name: "exec_command", kind: "shell", permKey: "exec_command" }, cx(T0 + 1000));
    s.tick(cx(T0 + 60_000));
    expect(s.state).toBe("working");
    s.apply({ k: "complete", t: T0 + 61_000 }, cx(T0 + 61_000));
    expect(events.map((e) => e.type)).toEqual(["started", "done"]);
  });

  test("子代理在跑时 end_turn 不算完成", () => {
    const { s, events, cx } = harness();
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.applySubagent("a1", [{ k: "prompt", t: T0 + 1000 }], cx(T0 + 1000));
    s.apply({ k: "endTurn", t: T0 + 2000, msgId: "m", question: false }, cx(T0 + 2000));
    s.tick(cx(T0 + 10_000));
    expect(s.state).toBe("working");
    expect(s.phase).toBe("subagent");
    s.applySubagent("a1", [{ k: "endTurn", t: T0 + 20_000, question: false }], cx(T0 + 20_000));
    s.tick(cx(T0 + 21_000));
    s.tick(cx(T0 + 24_500));
    expect(events.map((e) => e.type)).toEqual(["started", "done"]);
  });
});

describe("隐私", () => {
  test("档位：tool 不发项目和标题，project 发标题不发命令，detail 全发且遮密钥", () => {
    const { s, cx } = harness();
    s.apply({ k: "meta", cwd: "/Users/x/work/token-pet", title: "标题", titleRank: 2 }, cx(T0));
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "toolUse", t: T0, id: "b", name: "Bash", kind: "shell", permKey: "Bash:curl", summary: "curl -H 'Authorization: Bearer abcdefg123' https://x" }, cx(T0));
    const tool = s.toPublic("tool", T0);
    expect(tool.project).toBeUndefined();
    expect(tool.action).toBeUndefined();
    expect(tool.title).toBeUndefined();
    const proj = s.toPublic("project", T0);
    expect(proj.project).toBe("token-pet");
    expect(proj.title).toBe("标题"); // 会话名称在 project 档就发，首页要用
    expect(proj.action).toMatchObject({ kind: "shell", name: "Bash" });
    expect(proj.action?.summary).toBeUndefined();
    const det = s.toPublic("detail", T0);
    expect(det.title).toBe("标题");
    expect(det.action?.summary).toContain("Bearer ***");
    expect(det.action?.summary).not.toContain("abcdefg123");
  });

  test("redact：sk- 密钥、KEY= 值、长 hex 都遮掉，普通路径不动，截断到 80 字", () => {
    expect(redact("export OPENAI_API_KEY=sk-proj-abcdef123456 && run")).not.toContain("abcdef123456");
    expect(redact("TOKEN=hunter2 npm test")).toBe("TOKEN=*** npm test");
    expect(redact("git checkout 3f2a9c1e5b7d8a0f1e2d3c4b5a6978877665544")).toContain("***");
    expect(redact("cat /Users/dev/workspace/token-pet/helper/src/sessions/tracker.ts")).toContain("tracker.ts");
    expect([...redact("x".repeat(200))].length).toBe(80);
  });
});

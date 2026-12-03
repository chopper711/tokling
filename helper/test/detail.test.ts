// 第三期补齐：会话详情、上下文占用、Codex 出错、Windows 路径和进程表、误报统计落盘
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import claudeFx from "./fixtures/claude.json";
import codexFx from "./fixtures/codex.json";
import winProcs from "./fixtures/win-procs.json";
import { readLines } from "../src/logscan";
import { claudeConfigDirs, claudeProjectRoots, codexHome, codexSessionRoots } from "../src/paths";
import { contextPercentOf, contextWindowOf, parseClaudeLine } from "../src/sessions/claude";
import { codexToolStatus, fatalOf, parseCodexLine } from "../src/sessions/codex";
import type { Ev } from "../src/sessions/events";
import { newStats, Sess, type Cx } from "../src/sessions/machine";
import { loadPermTotals, mergePerm, savePermTotals } from "../src/sessions/permstats";
import { newChildSince, parseTasklist, parseWinProcs, toolOf } from "../src/sessions/procs";

const C = claudeFx as Record<string, any>;
const X = codexFx as Record<string, any>;
const line = (o: any) => JSON.stringify(o);
const T0 = Date.parse("2026-11-25T10:00:00Z");
const cx = (now: number): Cx => ({ now, stats: newStats(), emit: () => {} });

describe("会话详情：工具流水和最后一条回复", () => {
  function run() {
    const s = new Sess("claude:x", "claude");
    s.apply({ k: "meta", cwd: "/Users/x/work/token-pet", permissionMode: "bypassPermissions" }, cx(T0));
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "toolUse", t: T0 + 1000, id: "a", name: "Read", kind: "read", permKey: "Read", summary: "server.ts" }, cx(T0 + 1000));
    s.apply({ k: "toolResult", t: T0 + 1500, id: "a", status: "ok" }, cx(T0 + 1500));
    s.apply({ k: "toolUse", t: T0 + 2000, id: "b", name: "Bash", kind: "shell", permKey: "Bash:curl", summary: "curl -H 'Authorization: Bearer abcdefg123' https://x" }, cx(T0 + 2000));
    s.apply({ k: "toolResult", t: T0 + 6200, id: "b", status: "error" }, cx(T0 + 6200));
    s.apply({ k: "toolUse", t: T0 + 7000, id: "c", name: "Bash", kind: "shell", permKey: "Bash:rm", summary: "rm -rf build" }, cx(T0 + 7000));
    s.apply({ k: "toolResult", t: T0 + 7100, id: "c", decision: { decision: "reject", source: "config" } }, cx(T0 + 7100));
    s.apply({ k: "toolUse", t: T0 + 8000, id: "d", name: "Edit", kind: "edit", permKey: "Edit", summary: "machine.ts" }, cx(T0 + 8000));
    s.apply({ k: "reply", t: T0 + 8000, text: "我先改状态机，OPENAI_API_KEY=sk-proj-abcdef1234567890 这个不能露。" + "后面很长".repeat(50) }, cx(T0 + 8000));
    return s;
  }

  test("detail 档：每条工具调用带摘要（遮密钥）、耗时、状态；最后一条回复开头 80 字", () => {
    const d = run().toDetail("detail", T0 + 9000);
    expect(d.session.key).toBe("claude:x");
    expect(d.timeline.map((x) => [x.name, x.status])).toEqual([
      ["Read", "ok"],
      ["Bash", "error"],
      ["Bash", "denied"],
      ["Edit", "running"],
    ]);
    expect(d.timeline[0]).toEqual({ at: new Date(T0 + 1000).toISOString(), kind: "read", name: "Read", summary: "server.ts", durationSec: 0.5, status: "ok" });
    expect(d.timeline[1].durationSec).toBe(4.2);
    expect(d.timeline[1].summary).toContain("Bearer ***");
    expect(d.timeline[1].summary).not.toContain("abcdefg123");
    expect(d.timeline[3].durationSec).toBeUndefined();
    expect([...d.lastReply!].length).toBe(80);
    expect(d.lastReply).not.toContain("abcdef1234567890");
  });

  test("project 档：有流水但不给摘要、不给回复；tool 档连流水也不给", () => {
    const d = run().toDetail("project", T0 + 9000);
    expect(d.timeline).toHaveLength(4);
    expect(d.timeline.every((x) => x.summary === undefined)).toBe(true);
    expect(d.lastReply).toBeUndefined();
    const t = run().toDetail("tool", T0 + 9000);
    expect(t.timeline).toHaveLength(0);
    expect(t.lastReply).toBeUndefined();
    expect(run().toDetail("tool", T0).session.project).toBeUndefined();
  });

  test("一轮结束后流水留着；中断时没结果的算出错；新一轮清空；最多 50 条", () => {
    const s = run();
    s.apply({ k: "aborted", t: T0 + 10_000, reason: "interrupted" }, cx(T0 + 10_000));
    const after = s.toDetail("detail", T0 + 11_000);
    expect(after.timeline.at(-1)).toMatchObject({ name: "Edit", status: "error", durationSec: 2 });
    s.apply({ k: "prompt", t: T0 + 20_000 }, cx(T0 + 20_000));
    for (let i = 0; i < 60; i++) s.apply({ k: "toolUse", t: T0 + 21_000 + i, id: `t${i}`, name: "Read", kind: "read", permKey: "Read" }, cx(T0 + 21_000 + i));
    const d = s.toDetail("project", T0 + 30_000);
    expect(d.timeline).toHaveLength(50);
    expect(d.timeline[0].at).toBe(new Date(T0 + 21_010).toISOString());
  });

  test("Claude 解析：tool_result 的 is_error / 拒绝文本，回复正文", () => {
    const base = C.result_config;
    const mk = (r: any, extra: any = {}) => ({ ...base, ...extra, message: { role: "user", content: [{ tool_use_id: "x", type: "tool_result", ...r }] } });
    const st = (o: any) => (parseClaudeLine(line(o))!.evs.find((e) => e.k === "toolResult") as any).status;
    expect(st(mk({ content: "ok" }))).toBe("ok");
    expect(st(mk({ content: "<tool_use_error>boom</tool_use_error>", is_error: true }))).toBe("error");
    expect(st(mk({ content: "The user doesn't want to proceed with this tool use. The tool use was rejected", is_error: true }))).toBe("denied");
    const end = parseClaudeLine(line(C.end_turn))!.evs.find((e) => e.k === "reply") as any;
    expect(end.text.length).toBeGreaterThan(0);
  });

  test("Codex 解析：工具输出的结局、回复正文", () => {
    expect(codexToolStatus([{ type: "input_text", text: "Script completed\nOutput:\n" }, { type: "input_text", text: '{"status":"fulfilled","value":{"exit_code":0}}' }])).toBe("ok");
    expect(codexToolStatus([{ type: "input_text", text: "Script completed\nOutput:\n" }, { type: "input_text", text: '{"value":{"exit_code":1,"output":"x"}}' }])).toBe("error");
    expect(codexToolStatus([{ type: "input_text", text: "Script failed\nError: x" }])).toBe("error");
    expect(codexToolStatus("exec command rejected by user")).toBe("denied");
    const st: any = {};
    const evs = parseCodexLine(line(X.task_complete), st)!.evs;
    expect(evs.map((e) => e.k)).toEqual(["reply", "complete"]);
  });
});

describe("Claude 上下文占用", () => {
  test("窗口：[1m] → 100 万；当前这代 → 50 万；老模型 → 20 万", () => {
    expect(contextWindowOf("claude-opus-5-5", "claude-opus-5-5[1m]")).toBe(1_000_000);
    expect(contextWindowOf("claude-opus-5-5", "claude-opus-5-5")).toBe(500_000);
    expect(contextWindowOf("claude-fable-5-2")).toBe(500_000);
    expect(contextWindowOf("claude-sonnet-4-6")).toBe(500_000);
    expect(contextWindowOf("claude-haiku-5-5")).toBe(500_000);
    expect(contextWindowOf("claude-opus-4-5-20251101")).toBe(200_000);
    expect(contextWindowOf("claude-haiku-4-5-20251001")).toBe(200_000);
    expect(contextWindowOf("claude-3-5-sonnet-20241022")).toBe(200_000);
  });

  test("占用 = input + 缓存读写，超过猜的窗口就升一档", () => {
    const u = { input_tokens: 2, cache_creation_input_tokens: 48_111, cache_read_input_tokens: 46_635, output_tokens: 423 };
    expect(contextPercentOf(u, "claude-opus-5-5", "claude-opus-5-5")).toBe(18.9);
    expect(contextPercentOf(u, "claude-opus-5-5", "claude-opus-5-5[1m]")).toBe(9.5);
    expect(contextPercentOf({ input_tokens: 300_000 }, "claude-opus-4-5")).toBe(60); // 老日志没 requestedModel：20 万装不下 → 50 万
    expect(contextPercentOf({ input_tokens: 0 }, "claude-opus-5-5")).toBeUndefined();
  });

  test("解析器把占用放进 usage 事件，状态机记到会话上", () => {
    const evs = parseClaudeLine(line(C.thinking))!.evs;
    const u = evs.find((e) => e.k === "usage") as any;
    expect(u.contextPercent).toBe(18.9);
    const s = new Sess("claude:c", "claude");
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ ...u, t: T0 + 1 } as Ev, cx(T0 + 1));
    expect(s.toPublic("tool", T0).contextPercent).toBe(18.9);
  });
});

describe("Codex 出错", () => {
  test("ErrorEvent 分类：额度类 → quota，其余 → apiError，回滚/不能插话不算", () => {
    expect(fatalOf({ message: "x", codex_error_info: "usage_limit_exceeded" })).toBe("quota");
    expect(fatalOf({ message: "x", codex_error_info: "rate_limit_exceeded" })).toBe("quota");
    expect(fatalOf({ message: "x", codex_error_info: { response_too_many_failed_attempts: { http_status_code: 502 } } })).toBe("apiError");
    expect(fatalOf({ message: "x" })).toBe("apiError");
    expect(fatalOf({ message: "x", codex_error_info: "thread_rollback_failed" })).toBeNull();
    expect(fatalOf({ message: "x", codex_error_info: { active_turn_not_steerable: { turn_kind: "review" } } })).toBeNull();
    expect(fatalOf(undefined)).toBeNull();
  });

  test("本机真实日志：额度用完的 task_complete（codex_error_info=usage_limit_exceeded）、其他报错（other）", () => {
    expect(parseCodexLine(line(X.task_complete_quota), {})!.evs).toEqual([{ k: "fatal", t: Date.parse(X.task_complete_quota.timestamp), reason: "quota" }]);
    expect(parseCodexLine(line(X.task_complete_other), {})!.evs.at(-1)).toMatchObject({ k: "fatal", reason: "apiError" });
  });

  test("task_complete 带 error → 出错；turn_aborted 用户中断仍是终止；老格式的 error / stream_error 行", () => {
    const tc = { ...X.task_complete, payload: { ...X.task_complete.payload, error: { message: "You've hit your usage limit", codex_error_info: "usage_limit_exceeded" } } };
    expect(parseCodexLine(line(tc), {})!.evs.at(-1)).toMatchObject({ k: "fatal", reason: "quota" });
    const ab = { ...X.turn_aborted, payload: { ...X.turn_aborted.payload, reason: "interrupted", error: { message: "x" } } };
    expect(parseCodexLine(line(ab), {})!.evs[0]).toMatchObject({ k: "aborted", reason: "interrupted" });
    const err = { timestamp: X.task_complete.timestamp, type: "event_msg", payload: { type: "error", message: "stream disconnected", codex_error_info: { response_stream_disconnected: { http_status_code: null } } } };
    expect(parseCodexLine(line(err), {})!.evs[0]).toMatchObject({ k: "fatal", reason: "apiError" });
    const se = { timestamp: X.task_complete.timestamp, type: "event_msg", payload: { type: "stream_error", message: "Reconnecting... 1/5" } };
    expect(parseCodexLine(line(se), {})!.evs[0].k).toBe("apiError");
  });

  test("状态机：Codex 出错 → failed，原因写额度用完", () => {
    const s = new Sess("codex:e", "codex");
    s.apply({ k: "prompt", t: T0 }, cx(T0));
    s.apply({ k: "fatal", t: T0 + 5000, reason: "quota" }, cx(T0 + 5000));
    expect(s.state).toBe("failed");
    expect(s.last).toMatchObject({ outcome: "failed", reason: "quota" }); // 内部存原因码，发出去时才出字
  });
});

describe("Windows 适配", () => {
  test("日志目录：默认 %USERPROFILE%\\.claude / .codex", () => {
    const o = { platform: "win32" as const, env: { USERPROFILE: "C:\\Users\\me" } };
    expect(claudeProjectRoots(o)[0]).toBe("C:\\Users\\me\\.claude\\projects");
    expect(codexSessionRoots(o)).toEqual({ sessions: "C:\\Users\\me\\.codex\\sessions", archived: "C:\\Users\\me\\.codex\\archived_sessions" });
  });

  test("CLAUDE_CONFIG_DIR / CODEX_HOME 覆盖（Windows 和 Mac 都认，~ 会展开）", () => {
    const w = { platform: "win32" as const, env: { USERPROFILE: "C:\\Users\\me", CLAUDE_CONFIG_DIR: "D:\\cc", CODEX_HOME: '"D:\\codex home"' } };
    expect(claudeProjectRoots(w)[0]).toBe("D:\\cc\\projects");
    expect(codexHome(w)).toBe("D:\\codex home");
    const m = { platform: "darwin" as const, home: "/Users/me", env: { CLAUDE_CONFIG_DIR: "~/work-claude", CODEX_HOME: "~/.codex-alt" } };
    expect(claudeConfigDirs(m)).toEqual(["/Users/me/work-claude", "/Users/me/.claude", "/Users/me/.config/claude"]);
    expect(codexSessionRoots(m).sessions).toBe("/Users/me/.codex-alt/sessions");
    expect(claudeConfigDirs({ platform: "darwin", home: "/Users/me", env: {} })[0]).toBe("/Users/me/.claude");
  });

  test("\\r\\n 换行的日志照样逐行读", () => {
    const dir = mkdtempSync(join(tmpdir(), "tp-crlf-"));
    try {
      const f = join(dir, "a.jsonl");
      const l1 = line(C.prompt);
      const l2 = line(C.thinking);
      writeFileSync(f, `${l1}\r\n${l2}\r\n{"half`);
      const got: string[] = [];
      const end = readLines(f, 0, Buffer.byteLength(`${l1}\r\n${l2}\r\n{"half`), (l) => got.push(l));
      expect(got).toEqual([l1, l2]);
      expect(end).toBe(Buffer.byteLength(`${l1}\r\n${l2}\r\n`));
      expect(parseClaudeLine(`${l1}\r`)!.evs.map((e) => e.k)).toContain("prompt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("PowerShell 进程表：认出 claude.exe、npm 装的 Codex（node.exe + 命令行），能看子孙进程", () => {
    const snap = parseWinProcs(JSON.stringify(winProcs), 1795573005000);
    expect(snap.ok && snap.children).toBe(true);
    expect([...snap.pids.claude]).toEqual([9100]);
    expect([...snap.pids.codex].sort()).toEqual([9300, 9400]);
    // claude.exe 下面 1795573000500 起了 bash.exe → bun.exe：在跑命令
    expect(newChildSince(snap, "claude", 1795573000000)).toBe(true);
    expect(newChildSince(snap, "claude", 1795573010000)).toBe(false);
    expect(newChildSince(snap, "codex", 1795572000000)).toBe(false);
    // 只有一个进程时 ConvertTo-Json 给对象；带 BOM；坏输出
    expect(parseWinProcs('\uFEFF{"p":9100,"pp":1,"n":"claude.exe","s":0,"c":null}').pids.claude.has(9100)).toBe(true);
    expect(parseWinProcs("Get-CimInstance : 拒绝访问").ok).toBe(false);
  });

  test("tasklist 兜底：只知道在不在，看不了子进程", () => {
    const snap = parseTasklist('"claude.exe","9100","Console","1","120,000 K"\r\n"codex.exe","9400","Console","1","50,000 K"\r\n"node.exe","9300","Console","1","80,000 K"\r\n');
    expect(snap.children).toBe(false);
    expect([...snap.pids.claude]).toEqual([9100]);
    expect([...snap.pids.codex]).toEqual([9400]);
    expect(newChildSince(snap, "claude", 0)).toBeNull();
  });

  test("进程名带路径和 .exe、node 命令行用反斜杠", () => {
    expect(toolOf("C:\\Program Files\\Claude\\claude.exe")).toBe("claude");
    expect(toolOf("node.exe", "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js")).toBe("claude");
    expect(toolOf("node.exe", "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js")).toBe("codex");
    expect(toolOf("node", "/opt/homebrew/bin/codex")).toBe("codex");
    expect(toolOf("node.exe", "C:\\work\\server.js")).toBeNull();
  });
});

describe("权限推断误报统计跨重启累计", () => {
  test("合并、落盘、再读回来", () => {
    const dir = mkdtempSync(join(tmpdir(), "tp-perm-"));
    try {
      const f = join(dir, "perm.json");
      expect(loadPermTotals(f)).toBeNull();
      const run1 = { guesses: 3, confirmed: 1, falsePositives: 2, unknown: 0, byTool: { "Bash:bun": { guesses: 3, falsePositives: 2 } } };
      savePermTotals(mergePerm(null, run1, new Date(T0)), f);
      const t1 = loadPermTotals(f)!;
      expect(t1).toMatchObject({ guesses: 3, falsePositives: 2, since: new Date(T0).toISOString() });
      const run2 = { guesses: 2, confirmed: 2, falsePositives: 0, unknown: 1, byTool: { Edit: { guesses: 2, falsePositives: 0 }, "Bash:bun": { guesses: 0, falsePositives: 0 } } };
      savePermTotals(mergePerm(t1, run2, new Date(T0 + 86400e3)), f);
      const t2 = loadPermTotals(f)!;
      expect(t2).toMatchObject({ guesses: 5, confirmed: 3, falsePositives: 2, unknown: 1, since: new Date(T0).toISOString() });
      expect(t2.byTool).toEqual({ "Bash:bun": { guesses: 3, falsePositives: 2 }, Edit: { guesses: 2, falsePositives: 0 } });
      writeFileSync(f, "{坏了");
      expect(loadPermTotals(f)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

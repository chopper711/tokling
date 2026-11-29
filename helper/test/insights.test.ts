import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aliasName, bucketStarts, buildInsights, topProjectsToday } from "../src/insights";
import { projectName, type Rec } from "../src/logscan";
import { parseClaudeLine } from "../src/providers/claude";
import { parseCodexLine } from "../src/providers/codex";
import { QuotaHistoryStore } from "../src/quotahistory";

const parse = (fn: typeof parseClaudeLine, lines: object[]) => {
  const state = {};
  const out: Rec[] = [];
  for (const l of lines) fn(JSON.stringify(l), state, (r) => out.push(r));
  return out;
};

describe("项目归属解析", () => {
  test("projectName 只取最后一级，worktree 记到仓库上", () => {
    expect(projectName("/Users/a/workspace/video-studio")).toBe("video-studio");
    expect(projectName("/Users/a/workspace/video-studio/")).toBe("video-studio");
    expect(projectName("C:\\Users\\a\\code\\tokenpet")).toBe("tokenpet");
    expect(projectName("/Users/a/repo/.claude/worktrees/feat-x")).toBe("repo");
    expect(projectName("/Users/a/repo/.claude/worktrees/feat-x/src")).toBe("repo");
    expect(projectName("/")).toBeUndefined();
    expect(projectName(undefined)).toBeUndefined();
  });

  test("cd 进子目录：往上找到 git 仓库根，用仓库名", () => {
    const root = join(mkdtempSync(join(tmpdir(), "tp-git-")), "my-repo");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, "projects", "x", "build"), { recursive: true });
    expect(projectName(join(root, "projects", "x", "build"))).toBe("my-repo");
    expect(projectName(root)).toBe("my-repo");
    // 不是仓库的目录还是取最后一级
    expect(projectName(join(tmpdir(), "tp-not-a-repo-zz", "build"))).toBe("build");
  });

  test("Claude：日志行的 cwd → p，不存完整路径", () => {
    const recs = parse(parseClaudeLine, [
      {
        type: "assistant",
        cwd: "/Users/a/workspace/token-pet",
        timestamp: "2026-11-25T02:00:00Z",
        requestId: "r1",
        message: { id: "m1", model: "claude-opus-4-5", usage: { input_tokens: 10, output_tokens: 5 } },
      },
      { type: "assistant", timestamp: "2026-11-25T02:01:00Z", requestId: "r2", message: { id: "m2", model: "x", usage: { input_tokens: 1, output_tokens: 1 } } },
    ]);
    expect(recs.map((r) => r.p)).toEqual(["token-pet", undefined]);
    expect(JSON.stringify(recs)).not.toContain("/Users/");
  });

  test("Codex：session_meta 和 turn_context 的 cwd 跨行带到 token 记录上", () => {
    const tc = (total: number, ts: string) => ({
      timestamp: ts,
      type: "event_msg",
      payload: { type: "token_count", info: { total_token_usage: { total_tokens: total }, last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } } },
    });
    const recs = parse(parseCodexLine, [
      { type: "session_meta", payload: { cwd: "/Users/a/proj-one" } },
      tc(110, "2026-11-25T01:00:00Z"),
      { type: "turn_context", payload: { cwd: "/Users/a/proj-two", model: "gpt-5.1-codex" } },
      tc(220, "2026-11-25T01:05:00Z"),
    ]);
    expect(recs.map((r) => [r.p, r.m])).toEqual([
      ["proj-one", ""],
      ["proj-two", "gpt-5.1-codex"],
    ]);
    expect(recs[0].i).toBe(60);
  });
});

// 本地时间 2026-11-25 14:30
const NOW = new Date(2026, 10, 25, 14, 30).getTime();
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime();
let seq = 0;
const rec = (t: number, p: string | undefined, tokens: number, m = "m1"): Rec => ({ k: String(seq++), t, m, i: tokens, o: 0, cr: 0, cw: 0, cw1: 0, ctx: 0, p });
// 测试里不依赖价格表：1 token = 1 美分
const cost = (r: Rec) => (r.i + r.o) / 100;

describe("分桶", () => {
  test("days=1：今天 0 点到当前小时，每小时一格", () => {
    const s = bucketStarts(1, NOW);
    expect(s.length).toBe(15);
    expect(s[0]).toBe(at(25, 0));
    expect(s.at(-1)).toBe(at(25, 14));
  });

  test("days=7：每天 0 点一格，最后一格是今天", () => {
    const s = bucketStarts(7, NOW);
    expect(s.length).toBe(7);
    expect(s[0]).toBe(at(19, 0));
    expect(s.at(-1)).toBe(at(25, 0));
  });

  test("记录落进对应的小时 / 天，范围外的不算", () => {
    const recs = { claude: [rec(at(25, 0, 5), "a", 100), rec(at(25, 9, 59), "a", 50), rec(at(25, 14, 10), "b", 30), rec(at(24, 23, 59), "a", 999)] };
    const d1 = buildInsights(recs, { days: 1, level: "project", now: NOW, cost });
    expect(d1.totals).toEqual({ tokens: 180, costUSD: 1.8 });
    expect(d1.buckets[0]).toMatchObject({ at: new Date(at(25, 0)).toISOString(), tokens: 100 });
    expect(d1.buckets[9].tokens).toBe(50);
    expect(d1.buckets[14].tokens).toBe(30);

    const d7 = buildInsights(recs, { days: 7, level: "project", now: NOW, cost });
    expect(d7.totals.tokens).toBe(1179);
    expect(d7.buckets.at(-2)!.tokens).toBe(999);
    expect(d7.buckets.at(-1)!.tokens).toBe(180);
  });
});

describe("项目排行", () => {
  test("按费用降序，分工具，没 cwd 的记成未知项目，lastAt 取最后一次", () => {
    const r = buildInsights(
      {
        claude: [rec(at(25, 1), "a", 100), rec(at(25, 3), "b", 300), rec(at(25, 2), undefined, 10)],
        codex: [rec(at(25, 5), "a", 250)],
      },
      { days: 1, level: "project", now: NOW, cost },
    );
    expect(r.projects.map((p) => p.name)).toEqual(["a", "b", "未知项目"]);
    expect(r.projects[0]).toMatchObject({ tokens: 350, costUSD: 3.5, lastAt: new Date(at(25, 5)).toISOString() });
    expect(r.projects[0].tools).toEqual([
      { tool: "codex", tokens: 250, costUSD: 2.5 },
      { tool: "claude", tokens: 100, costUSD: 1 },
    ]);
  });

  test("超过 20 个：前 19 个照列，其余合并成“其他”", () => {
    const recs: Rec[] = [];
    for (let i = 0; i < 25; i++) recs.push(rec(at(25, 1, i), `p${i}`, 1000 - i * 10));
    const r = buildInsights({ claude: recs }, { days: 1, level: "project", now: NOW, cost });
    expect(r.projects.length).toBe(20);
    expect(r.projects[18].name).toBe("p18");
    const other = r.projects[19];
    expect(other.name).toBe("其他");
    expect(other.tokens).toBe([19, 20, 21, 22, 23, 24].reduce((s, i) => s + 1000 - i * 10, 0));
    expect(other.lastAt).toBe(new Date(at(25, 1, 24)).toISOString());
    expect(r.totals.tokens).toBe(r.projects.reduce((s, p) => s + p.tokens, 0));
  });

  test("隐私档 tool：项目名按排序换成项目 A、B…，未知项目和其他不换", () => {
    const recs = { claude: [rec(at(25, 1), "secret-x", 10), rec(at(25, 1), "secret-y", 30), rec(at(25, 1), undefined, 20)] };
    const r = buildInsights(recs, { days: 1, level: "tool", now: NOW, cost });
    expect(r.projects.map((p) => p.name)).toEqual(["项目 A", "未知项目", "项目 B"]);
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(topProjectsToday(recs, "tool", NOW, cost).map((p) => p.name)).toEqual(["项目 A", "未知项目", "项目 B"]);
    expect(topProjectsToday(recs, "project", NOW, cost)[0]).toEqual({ name: "secret-y", tokens: 30, costUSD: 0.3 });
    expect(aliasName(25)).toBe("项目 Z");
    expect(aliasName(26)).toBe("项目 AA");
  });

  test("模型按费用降序，最多 8 个", () => {
    const recs: Rec[] = [];
    for (let i = 0; i < 10; i++) recs.push(rec(at(25, 2), "a", 10 + i, `model-${i}`));
    const r = buildInsights({ codex: recs }, { days: 1, level: "project", now: NOW, cost });
    expect(r.models.length).toBe(8);
    expect(r.models[0].model).toBe("model-9");
  });
});

describe("额度历史", () => {
  const win = (u: number, r = "2026-11-25T20:00:00.000Z") => ({ id: "five_hour", label: "5 小时", usedPercent: u, resetsAt: r, windowMinutes: 300 });
  const tmp = () => join(mkdtempSync(join(tmpdir(), "tp-qh-")), "quota-history.jsonl");

  test("用量没变且不到 10 分钟不记；变了或过了 10 分钟就记", () => {
    const path = tmp();
    const s = new QuotaHistoryStore(path, NOW);
    expect(s.record("claude", [win(10)], NOW)).toBe(1);
    expect(s.record("claude", [win(10)], NOW + 5 * 60_000)).toBe(0);
    expect(s.record("claude", [win(12)], NOW + 6 * 60_000)).toBe(1);
    expect(s.record("claude", [win(12)], NOW + 17 * 60_000)).toBe(1);
    // 只有重置时间在变（没用过的窗口每次都是"现在 + 5 小时"）不算变化
    expect(s.record("claude", [win(12, "2026-11-26T01:00:00.000Z")], NOW + 18 * 60_000)).toBe(0);
    expect(s.query("claude", "five_hour", NOW + 20 * 60_000).map((x) => x.usedPercent)).toEqual([10, 12, 12]);
    expect(readFileSync(path, "utf8").trim().split("\n").length).toBe(3);
    // 重启后从文件接上，去重状态也接上
    const s2 = new QuotaHistoryStore(path, NOW + 19 * 60_000);
    expect(s2.record("claude", [win(12)], NOW + 19 * 60_000)).toBe(0);
    expect(s2.record("claude", [win(12)], NOW + 28 * 60_000)).toBe(1);
    expect(s2.query("codex", "five_hour", NOW)).toEqual([]);
  });

  test("启动时裁掉 35 天前的和坏行，文件跟着重写", () => {
    const path = tmp();
    const day = 86400e3;
    const lines = [
      { t: NOW - 40 * day, p: "claude", w: "seven_day", u: 1, r: null },
      { t: NOW - 34 * day, p: "claude", w: "seven_day", u: 2, r: null },
      { t: NOW - 1 * day, p: "claude", w: "seven_day", u: 3, r: "2026-11-30T00:00:00.000Z" },
    ].map((x) => JSON.stringify(x));
    writeFileSync(path, lines.join("\n") + "\n不是 JSON\n");
    const s = new QuotaHistoryStore(path, NOW);
    const q = s.query("claude", "seven_day", NOW);
    expect(q.map((x) => x.usedPercent)).toEqual([2, 3]);
    expect(q[0].resetsAt).toBeUndefined();
    expect(q[1].resetsAt).toBe("2026-11-30T00:00:00.000Z");
    expect(readFileSync(path, "utf8").trim().split("\n").length).toBe(2);
  });
});

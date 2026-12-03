// Grok 本地用量：~/.grok/sessions 下的 usage.json、signals.json（CodexBar 的读法）和 updates.jsonl（T3 Code 的读法）
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanGrokRecs } from "../src/providers/grok-logs";

const NOW = Date.parse("2026-08-12T12:00:00Z");
const day = 86400e3;

function home() {
  const h = mkdtempSync(join(tmpdir(), "grok-home-"));
  return h;
}
function session(h: string, dir: string, id: string) {
  const p = join(h, "sessions", dir, id);
  mkdirSync(p, { recursive: true });
  return p;
}

test("usage.json：每一轮按 endedAt 记，30 天外的不算", () => {
  const h = home();
  const s = session(h, "%2FUsers%2Fa%2Fproj", "s1");
  writeFileSync(join(s, "usage.json"), JSON.stringify({
    sessionId: "s1",
    turns: [
      { turnNumber: 1, endedAt: "2026-08-11T10:00:00.123176+00:00", totalTokens: 1000, primaryModelId: "grok-4.5" },
      { turnNumber: 2, endedAt: new Date(NOW - 40 * day).toISOString(), totalTokens: 999, primaryModelId: "grok-4.5" },
    ],
  }));
  const recs = scanGrokRecs(h, NOW);
  expect(recs).toHaveLength(1);
  expect(recs[0]).toMatchObject({ m: "grok-4.5", i: 1000, o: 0, cr: 0 });
  expect(recs[0]!.t).toBe(Date.parse("2026-08-11T10:00:00.123Z"));
});

test("只有 signals.json：总数 = 压缩前 + 当前上下文，日期按文件修改时间", () => {
  const h = home();
  const s = session(h, "x", "s2");
  const f = join(s, "signals.json");
  writeFileSync(f, JSON.stringify({ totalTokensBeforeCompaction: 300, contextTokensUsed: 200, primaryModelId: "grok-4.6" }));
  const t = (NOW - day) / 1000;
  utimesSync(f, t, t);
  const recs = scanGrokRecs(h, NOW);
  expect(recs).toHaveLength(1);
  expect(recs[0]).toMatchObject({ m: "grok-4.6", i: 500 });
});

test("updates.jsonl：turn_completed 带拆分好的用量，按模型拆开", () => {
  const h = home();
  const s = session(h, "y", "s3");
  const line = (usage: any, ts: number, prompt: string) =>
    JSON.stringify({ method: "_x.ai/session/update", params: { sessionId: "s3", update: { sessionUpdate: "turn_completed", prompt_id: prompt, usage }, _meta: { agentTimestampMs: ts } } });
  writeFileSync(join(s, "updates.jsonl"), [
    line({ inputTokens: 20272, outputTokens: 272, cachedReadTokens: 11264, reasoningTokens: 180, modelUsage: { "grok-4.5-build": { inputTokens: 20272, outputTokens: 272, cachedReadTokens: 11264 } } }, NOW - 3600e3, "p1"),
    line({ inputTokens: 100, outputTokens: 10, cachedReadTokens: 0, modelUsage: { a: { inputTokens: 60, outputTokens: 5, cachedReadTokens: 0 }, b: { inputTokens: 40, outputTokens: 5, cachedReadTokens: 0 } } }, NOW - 7200e3, "p2"),
    JSON.stringify({ method: "_x.ai/session/update", params: { update: { sessionUpdate: "agent_message_chunk" } } }),
    "坏行",
  ].join("\n"));
  const recs = scanGrokRecs(h, NOW).sort((a, b) => a.m.localeCompare(b.m));
  expect(recs.map((r) => r.m)).toEqual(["a", "b", "grok-4.5-build"]);
  expect(recs[2]).toMatchObject({ i: 20272 - 11264, cr: 11264, o: 272 });
  expect(recs[0]).toMatchObject({ i: 60, o: 5 });
  // 同一个会话目录里 updates.jsonl 优先，不再重复算 usage.json
  writeFileSync(join(s, "usage.json"), JSON.stringify({ turns: [{ endedAt: new Date(NOW).toISOString(), totalTokens: 5 }] }));
  expect(scanGrokRecs(h, NOW)).toHaveLength(3);
});

test("没有 sessions 目录：空", () => {
  expect(scanGrokRecs(home(), NOW)).toEqual([]);
});

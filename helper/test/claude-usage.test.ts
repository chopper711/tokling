import { expect, test } from "bun:test";
import { parseUsageText } from "../src/providers/claude";

test("解析 claude /usage 的额度文字", () => {
  const w = parseUsageText(`You are currently using your subscription to power your Claude Code usage

Current session: 58% used · resets Nov 26 at 1:10am (Asia/Taipei)
Current week (all models): 34% used · resets Nov 29 at 11am (Asia/Taipei)
Current week (Fable): 15% used · resets Nov 29 at 11am (Asia/Taipei)

Last 24h · 2261 requests · 16 sessions
  82%  Start fresh when you switch tasks · run /clear`);
  expect(w.map((x) => [x.id, x.label, x.usedPercent])).toEqual([
    ["five_hour", "5 小时", 58],
    ["seven_day", "本周", 34],
    ["seven_day_fable", "Fable 本周", 15],
  ]);
  expect(w[0].resetsAt).not.toBeNull();
});

test("“剩余”写法也能读，见解里的百分比不算额度", () => {
  const w = parseUsageText(`Current session: 70% left
  42%  Turn off something`);
  expect(w).toHaveLength(1);
  expect(w[0].usedPercent).toBe(30);
});

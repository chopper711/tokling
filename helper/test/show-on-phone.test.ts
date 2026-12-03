// 电脑上有什么就给手机发什么：没装、没订阅 Antigravity 时不该出一张报错卡片
import { expect, test } from "bun:test";
import { showOnPhone } from "../src/snapshot";
import type { ProviderSnapshot } from "../src/types";

const now = new Date().toISOString();
const ag = (over: Partial<ProviderSnapshot>): ProviderSnapshot =>
  ({ id: "antigravity", name: "Antigravity", kind: "subscription", status: "ok", windows: [], updatedAt: now, ...over }) as ProviderSnapshot;
const usage = (tokens: number) =>
  ({ today: { tokens, costUSD: 0 }, last30d: { tokens, costUSD: 1 } }) as unknown as ProviderSnapshot["usage"];
const win = { id: "w", label: "Gemini 5 小时", usedPercent: 10, resetsAt: null, windowMinutes: 300 };

test("没装 Antigravity：不发", () => {
  expect(showOnPhone(ag({ status: "notConfigured", error: "没找到 Antigravity 的命令行工具" }))).toBeNull();
});

test("装了但没订阅、没登录，本地也没用过：不发", () => {
  expect(showOnPhone(ag({ status: "error", error: "Antigravity 没登录或登录过期" }))).toBeNull();
});

test("读不到额度但本地有 token 用量：只发用量，不带报错", () => {
  const p = showOnPhone(ag({ status: "error", error: "agy 返回 FAILED", usage: usage(1200) }))!;
  expect(p.status).toBe("ok");
  expect(p.error).toBeUndefined();
  expect(p.usage?.last30d.tokens).toBe(1200);
});

test("读到额度照常发", () => {
  const p = ag({ windows: [win] });
  expect(showOnPhone(p)).toBe(p);
});

test("Claude Code、Codex 没装（没有登录也没有日志）：不发，不在手机上报“没登录”", () => {
  expect(showOnPhone({ ...ag({ status: "notConfigured", error: "没有找到 Codex 的数据" }), id: "codex", name: "Codex" })).toBeNull();
  expect(showOnPhone({ ...ag({ status: "notConfigured", error: "读不到 Claude Code 的登录凭据" }), id: "claude", name: "Claude Code" })).toBeNull();
});

test("Claude Code 装了但登录过期：照常发，带着报错（要提醒重新登录）", () => {
  const p = { ...ag({ status: "ok", error: "Claude 的登录过期了", usage: usage(500) }), id: "claude", name: "Claude Code" };
  expect(showOnPhone(p)).toBe(p);
});

test("没填 Key 的余额类、没登录的 Kimi Code 照旧不发", () => {
  expect(showOnPhone({ ...ag({ status: "notConfigured" }), id: "deepseek", kind: "balance" })).toBeNull();
  expect(showOnPhone({ ...ag({ status: "notConfigured" }), id: "kimi-code" })).toBeNull();
});

import { disabledStub } from "../src/snapshot";
import { claudeOutcome } from "../src/providers/claude";
import { relevantStatus } from "../src/status";

test("关掉的 Claude Code、Codex：电脑上没装就不发占位卡片", () => {
  const cfg = { apiKeys: {}, enabled: { claude: false, codex: false } } as any;
  expect(disabledStub(cfg, "claude", () => false)).toBeNull();
  expect(disabledStub(cfg, "codex", () => true)?.status).toBe("disabled");
});

test("Windows 上没装 Claude Code 命令行、也没登录：不说“没登录”，算没配置", () => {
  expect(claudeOutcome({ hasData: false, hasCreds: false, hasLogs: false, cli: false, denied: false })).toEqual({ status: "notConfigured", error: undefined });
  // 只有 Claude 桌面版留下的日志：发用量，不报“没登录”（命令行都没装，登录按钮没用）
  expect(claudeOutcome({ hasData: true, hasCreds: false, hasLogs: true, cli: false, denied: false })).toEqual({ status: "ok", error: undefined });
  expect(claudeOutcome({ hasData: false, hasCreds: false, hasLogs: true, cli: false, denied: false }).status).toBe("notConfigured");
});

test("装了 Claude Code 命令行但没登录：照旧提示登录", () => {
  const o = claudeOutcome({ hasData: false, hasCreds: false, hasLogs: false, cli: true, denied: false });
  expect(o.status).toBe("error");
  expect(o.error).toContain("Claude Code");
});

test("服务状态只发电脑上用着的那几家（没用 Claude 时它出故障不该让手机亮黄灯）", () => {
  const list = ["claude", "codex", "antigravity", "kimi", "deepseek"].map((id) => ({ id, level: "minor" }) as any);
  expect(relevantStatus(list, ["codex", "kimi-code"]).map((s) => s.id)).toEqual(["codex", "kimi"]);
  // 还没读完快照：先全发，免得状态页一片空
  expect(relevantStatus(list, null).length).toBe(5);
});

import { missingTools } from "../src/snapshot";

test("第一次启动：电脑上没检测到的工具关掉，检测到的、用户自己开关过的不动", () => {
  const cfg = { enabled: { grok: true, kimi: false } } as any;
  const st = { claude: "notConfigured", codex: "ok", antigravity: "error", grok: "notConfigured", cursor: "notConfigured", kimi: "notConfigured" };
  expect(missingTools(cfg, st).sort()).toEqual(["claude", "cursor"]);
});

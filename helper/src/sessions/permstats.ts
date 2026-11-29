// "需要操作·权限"推断的误报统计，跨重启累计（设计文档 4.2 末尾：tokenpet sessions 里能看到误报统计，方便调阈值）
// 只有常驻的小助手（tokenpet serve）往里记；tokenpet sessions 只读出来打印。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR } from "../config";
import type { PermStats } from "./machine";

export const PERM_STATS_PATH = join(DATA_DIR, "sessions-perm-stats.json");

export interface PermTotals extends PermStats {
  since: string; // 第一次记的时间
  updatedAt: string;
}

export function emptyPerm(): PermStats {
  return { guesses: 0, confirmed: 0, falsePositives: 0, unknown: 0, byTool: {} };
}

export function loadPermTotals(path = PERM_STATS_PATH): PermTotals | null {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const n = (x: any) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Number(x) : 0);
    const byTool: PermStats["byTool"] = {};
    for (const [k, v] of Object.entries<any>(raw.byTool ?? {})) byTool[k] = { guesses: n(v?.guesses), falsePositives: n(v?.falsePositives) };
    return {
      since: String(raw.since ?? raw.updatedAt ?? new Date().toISOString()),
      updatedAt: String(raw.updatedAt ?? ""),
      guesses: n(raw.guesses),
      confirmed: n(raw.confirmed),
      falsePositives: n(raw.falsePositives),
      unknown: n(raw.unknown),
      byTool,
    };
  } catch {
    return null;
  }
}

/** 历史累计 + 这次运行的 */
export function mergePerm(base: PermTotals | null, run: PermStats, now = new Date()): PermTotals {
  const out: PermTotals = {
    since: base?.since ?? now.toISOString(),
    updatedAt: now.toISOString(),
    guesses: (base?.guesses ?? 0) + run.guesses,
    confirmed: (base?.confirmed ?? 0) + run.confirmed,
    falsePositives: (base?.falsePositives ?? 0) + run.falsePositives,
    unknown: (base?.unknown ?? 0) + run.unknown,
    byTool: {},
  };
  for (const src of [base?.byTool ?? {}, run.byTool]) {
    for (const [k, v] of Object.entries(src)) {
      const t = (out.byTool[k] ??= { guesses: 0, falsePositives: 0 });
      t.guesses += v.guesses;
      t.falsePositives += v.falsePositives;
    }
  }
  return out;
}

export function savePermTotals(t: PermTotals, path = PERM_STATS_PATH) {
  mkdirSync(dirname(path), { recursive: true });
  // 先写临时文件再改名，写一半断电也不会坏掉
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(t, null, 2));
  renameSync(tmp, path);
}

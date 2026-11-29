// 余额流水：DeepSeek、Kimi 开放平台没有"花了多少"的接口，只有余额。
// 每次查到余额就记一笔，余额下降的部分累加成花费；余额上升视为充值，不算。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";

const PATH = join(DATA_DIR, "balances.json");
type Point = { t: number; amount: number };
type Log = Record<string, Point[]>;

function load(): Log {
  try {
    return existsSync(PATH) ? JSON.parse(readFileSync(PATH, "utf8")) : {};
  } catch {
    return {};
  }
}

const dayStart = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** 记一笔并返回今天、近 30 天花掉的金额 */
export function recordBalance(id: string, amount: number, now = Date.now()) {
  const log = load();
  const pts = (log[id] ?? []).filter((p) => p.t > now - 31 * 86400_000);
  const last = pts.at(-1);
  // 余额没变且离上一笔不到 1 小时就不重复记，文件不会越来越大
  if (!last || last.amount !== amount || now - last.t > 3600_000) pts.push({ t: now, amount });
  log[id] = pts;
  try {
    writeFileSync(PATH, JSON.stringify(log));
  } catch {}
  const spentSince = (from: number) => {
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].t < from) continue;
      const d = pts[i - 1].amount - pts[i].amount;
      if (d > 0) s += d;
    }
    return Math.round(s * 100) / 100;
  };
  return {
    spentToday: spentSince(dayStart(new Date(now))),
    spent30d: spentSince(now - 30 * 86400_000),
    trackedDays: pts.length ? Math.max(1, Math.ceil((now - pts[0].t) / 86400_000)) : 0,
  };
}

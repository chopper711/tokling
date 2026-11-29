// 额度历史：每家额度真正拉到新数据时，把每个窗口的用量记一行，手机拿来画消耗曲线
// 文件 ~/.tokenpet/cache/quota-history.jsonl，一行一条 {t, p, w, u, r}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_DIR } from "./config";
import type { QuotaWindow } from "./types";

export interface QuotaSample {
  t: number; // 记录时间 ms
  p: string; // providerId
  w: string; // windowId
  u: number; // usedPercent
  r: string | null; // resetsAt
}

export const KEEP_DAYS = 35;
const DEDUP_MS = 10 * 60_000;

export class QuotaHistoryStore {
  private samples: QuotaSample[] = [];
  /** 每个窗口最后一条，去重用 */
  private last = new Map<string, QuotaSample>();

  constructor(
    private path = join(CACHE_DIR, "quota-history.jsonl"),
    now = Date.now(),
  ) {
    this.load(now);
  }

  /** 读文件并裁掉 35 天前的；裁过就整个重写一遍 */
  private load(now: number) {
    if (!existsSync(this.path)) return;
    let text = "";
    try {
      text = readFileSync(this.path, "utf8");
    } catch {
      return;
    }
    const cutoff = now - KEEP_DAYS * 86400e3;
    let dropped = 0;
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const s = JSON.parse(line) as QuotaSample;
        if (typeof s.t !== "number" || typeof s.p !== "string" || typeof s.w !== "string" || typeof s.u !== "number") throw 0;
        if (s.t < cutoff) {
          dropped++;
          continue;
        }
        this.samples.push(s);
      } catch {
        dropped++; // 坏行也一起清掉
      }
    }
    this.samples.sort((a, b) => a.t - b.t);
    for (const s of this.samples) this.last.set(`${s.p}\u0000${s.w}`, s);
    if (dropped) this.rewrite();
  }

  private rewrite() {
    try {
      writeFileSync(this.path, this.samples.map((s) => JSON.stringify(s) + "\n").join(""));
    } catch {}
  }

  /**
   * 某家拉到新额度：每个窗口记一条。用量没变、离上一条不到 10 分钟的不记，返回记了几条。
   * 只比用量不比重置时间：没用过的窗口（比如 Antigravity）每次拉到的重置时间都是"现在 + 5 小时"，比它会每次都记
   */
  record(provider: string, windows: QuotaWindow[], now = Date.now()): number {
    let lines = "";
    let n = 0;
    for (const w of windows) {
      const key = `${provider}\u0000${w.id}`;
      const prev = this.last.get(key);
      const r = w.resetsAt ?? null;
      if (prev && prev.u === w.usedPercent && now - prev.t < DEDUP_MS) continue;
      const s: QuotaSample = { t: now, p: provider, w: w.id, u: w.usedPercent, r };
      this.samples.push(s);
      this.last.set(key, s);
      lines += JSON.stringify(s) + "\n";
      n++;
    }
    if (lines) {
      try {
        appendFileSync(this.path, lines);
      } catch {}
    }
    // 小助手一直开着也别让内存里的越积越多：超出 35 天的顺手丢掉（文件下次启动再裁）
    const cutoff = now - KEEP_DAYS * 86400e3;
    if (this.samples.length && this.samples[0].t < cutoff) this.samples = this.samples.filter((s) => s.t >= cutoff);
    return n;
  }

  /** 某个窗口最近 35 天的记录，时间升序 */
  query(provider: string, window: string, now = Date.now()) {
    const cutoff = now - KEEP_DAYS * 86400e3;
    return this.samples
      .filter((s) => s.p === provider && s.w === window && s.t >= cutoff)
      .map((s) => ({ at: new Date(s.t).toISOString(), usedPercent: s.u, ...(s.r ? { resetsAt: s.r } : {}) }));
  }
}

let store: QuotaHistoryStore | null = null;
/** 全局一份，第一次用到时读盘并裁剪（小助手启动时会先调一次） */
export function quotaHistory(): QuotaHistoryStore {
  return (store ??= new QuotaHistoryStore());
}

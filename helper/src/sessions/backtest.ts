// 权限确认推断的回放核对：拿日志里事后写的 permissionDecision 对照 4.2 的规则，算误报和漏报
// 进程那一条（有没有子进程）历史日志里没有，回放时只能跳过，所以这里的误报偏高
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { readLines } from "../logscan";
import { parseClaudeLine } from "./claude";
import { CHOICE_TOOLS, NO_PERMISSION_TOOLS } from "./events";
import { RULES } from "./machine";

export interface Backtest {
  calls: number; // 有 permissionDecision 的工具调用
  userDecided: number; // 其中是人工点的
  truePositive: number; // 规则判"在等"且确实是人工点的
  falsePositive: number; // 规则判"在等"但其实是配置放行
  falseNegative: number; // 人工点了但规则没抓到（多半是 8 秒内就点了）
  quickUser: number; // 人工点的且 8 秒内就点了（这种本来就不该提醒）
}

export function backtestPermissions(paths: string[], maxBytes = 8 << 20): Backtest {
  const r: Backtest = { calls: 0, userDecided: 0, truePositive: 0, falsePositive: 0, falseNegative: 0, quickUser: 0 };
  for (const path of paths) {
    let size = 0;
    try {
      size = statSync(path).size;
    } catch {
      continue;
    }
    let from = Math.max(0, size - maxBytes);
    if (from > 0) {
      const fd = openSync(path, "r");
      const buf = Buffer.allocUnsafe(65536);
      const n = readSync(fd, buf, 0, buf.length, from);
      closeSync(fd);
      const i = buf.subarray(0, n).indexOf(10);
      from = i === -1 ? size : from + i + 1;
    }
    let mode: string | undefined;
    const history = new Map<string, string>();
    const pending = new Map<string, { t: number; name: string; kind: string; permKey: string; mode?: string; hist?: string }>();
    readLines(path, from, size, (line) => {
      const p = parseClaudeLine(line);
      if (!p || p.side) return;
      for (const ev of p.evs) {
        if (ev.k === "meta" && ev.permissionMode) mode = ev.permissionMode;
        else if (ev.k === "toolUse") pending.set(ev.id, { t: ev.t, name: ev.name, kind: ev.kind, permKey: ev.permKey, mode, hist: history.get(ev.permKey) });
        else if (ev.k === "toolResult") {
          const c = pending.get(ev.id);
          pending.delete(ev.id);
          const src = ev.decision?.source;
          if (!c || !src) continue;
          history.set(c.permKey, src.startsWith("user") ? "user" : src);
          r.calls++;
          const user = src.startsWith("user");
          const age = ev.t - c.t;
          const ruled =
            !CHOICE_TOOLS.has(c.name) &&
            c.mode !== "bypassPermissions" &&
            c.mode !== "dontAsk" &&
            !(c.mode === "acceptEdits" && c.kind === "edit") &&
            !NO_PERMISSION_TOOLS.has(c.name) &&
            c.kind !== "read" &&
            c.kind !== "search" &&
            c.kind !== "agent" &&
            c.hist !== "config";
          const says = ruled && age >= RULES.permWaitMs;
          if (user) {
            r.userDecided++;
            if (age < RULES.permWaitMs) r.quickUser++;
          }
          if (says && user) r.truePositive++;
          else if (says && !user) r.falsePositive++;
          else if (!says && user && age >= RULES.permWaitMs) r.falseNegative++;
        }
      }
    });
  }
  return r;
}

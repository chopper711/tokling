// Grok 命令行本地的 token 用量：~/.grok/sessions/<编码后的目录>/<会话 id>/ 下的记录。
// 三种文件，一个会话目录里按这个顺序取第一个有的：
// - updates.jsonl（T3 Code 的读法）：每行一条 JSON-RPC 通知，sessionUpdate 为 turn_completed 的带拆分好的 usage，modelUsage 里按模型分
// - usage.json（CodexBar GrokLocalSessionScanner.swift:207-227）：turns[] 每轮有 endedAt、totalTokens、primaryModelId
// - signals.json（同上 :137-178）：会话级的 totalTokensBeforeCompaction + contextTokensUsed，日期按文件修改时间（压缩过会偏少）
// 只要最近 30 天。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { projectName, type Rec } from "../logscan";
import { grokHome } from "./grok";

const KEEP_DAYS = 30;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const rec = (k: string, t: number, m: string, i: number, o: number, cr: number, p?: string): Rec => ({ k, t, m, i, o, cr, cw: 0, cw1: 0, ctx: i + cr, ...(p ? { p } : {}) });

function fromUpdates(path: string, sid: string, p: string | undefined, cutoff: number, now: number): Rec[] {
  const out: Rec[] = [];
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    if (!line.includes("turn_completed")) continue;
    let j: any;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    const u = j?.params?.update;
    if (u?.sessionUpdate !== "turn_completed" || !u.usage) continue;
    const t = num(j.params?._meta?.agentTimestampMs) || num(j.timestamp) * 1000;
    if (!(t >= cutoff && t <= now)) continue;
    const parts: [string, any][] = u.usage.modelUsage && typeof u.usage.modelUsage === "object" && Object.keys(u.usage.modelUsage).length ? Object.entries(u.usage.modelUsage) : [["grok", u.usage]];
    for (const [m, x] of parts) {
      // inputTokens 已含缓存命中的部分
      const cr = num(x.cachedReadTokens);
      out.push(rec(`grok:${sid}:${u.prompt_id ?? t}:${m}`, t, m, Math.max(0, num(x.inputTokens) - cr), num(x.outputTokens), cr, p));
    }
  }
  return out;
}

function fromUsageJson(path: string, sid: string, p: string | undefined, cutoff: number, now: number): Rec[] {
  let j: any;
  try {
    j = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
  const out: Rec[] = [];
  for (const [n, turn] of (Array.isArray(j?.turns) ? j.turns : []).entries()) {
    const t = Date.parse(String(turn?.endedAt ?? ""));
    if (!(t >= cutoff && t <= now)) continue;
    const total = num(turn.totalTokens);
    if (!total) continue;
    out.push(rec(`grok:${sid}:${turn.turnNumber ?? n}`, t, String(turn.primaryModelId || "grok"), total, 0, 0, p));
  }
  return out;
}

function fromSignals(path: string, sid: string, p: string | undefined, cutoff: number, now: number): Rec[] {
  let j: any;
  let t = 0;
  try {
    j = JSON.parse(readFileSync(path, "utf8"));
    t = statSync(path).mtimeMs;
  } catch {
    return [];
  }
  if (!(t >= cutoff && t <= now)) return [];
  const total = num(j?.totalTokensBeforeCompaction) + num(j?.contextTokensUsed);
  if (!total) return [];
  const m = String(j.primaryModelId || (Array.isArray(j.modelsUsed) && j.modelsUsed[0]) || "grok");
  return [rec(`grok:${sid}:signals`, t, m, total, 0, 0, p)];
}

let lastRecs: Rec[] = [];

/** 扫一遍最近 30 天的记录 */
export function scanGrokRecs(home = grokHome(), now = Date.now()): Rec[] {
  const root = join(home, "sessions");
  const cutoff = now - KEEP_DAYS * 86400e3;
  const out: Rec[] = [];
  if (!existsSync(root)) {
    lastRecs = out;
    return out;
  }
  let dirs: string[] = [];
  try {
    dirs = readdirSync(root);
  } catch {}
  for (const d of dirs) {
    let cwd: string | undefined;
    try {
      cwd = decodeURIComponent(d);
    } catch {
      cwd = undefined;
    }
    const p = cwd && /[\\/]/.test(cwd) ? projectName(cwd) : undefined;
    let ids: string[] = [];
    try {
      ids = readdirSync(join(root, d));
    } catch {
      continue;
    }
    for (const id of ids) {
      const s = join(root, d, id);
      const updates = join(s, "updates.jsonl");
      const usage = join(s, "usage.json");
      const signals = join(s, "signals.json");
      if (existsSync(updates)) out.push(...fromUpdates(updates, id, p, cutoff, now));
      else if (existsSync(usage)) out.push(...fromUsageJson(usage, id, p, cutoff, now));
      else if (existsSync(signals)) out.push(...fromSignals(signals, id, p, cutoff, now));
    }
  }
  lastRecs = out;
  return out;
}

/** 上次扫到的（给按项目统计用，不重新扫） */
export const grokRecsCached = () => lastRecs;

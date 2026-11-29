// 工具调用的完整内容（对话第二版，见 .superpowers/sdd/2026-11-26-chat-v2/contract.md 第 2 节）：
// 两个驱动都用这里的上限、diff 生成；chats.ts 用这里的路径替换和截断。
import type { ChatItem, DetailKind } from "../types";
import type { ToolDetail } from "./agent";

/** 各类工具 detail 的长度上限（字符） */
export const DETAIL_MAX = {
  output: 16_000, // 命令输出，留末尾
  diff: 16_000, // 改动，留开头
  read: 4_000, // 读到的文件内容
  search: 4_000, // 搜索结果
  web: 2_000, // 网页摘要
  other: 2_000, // 子代理、MCP 等
} as const;

/** 命令输出留末尾，其余留开头。按 Unicode 字符算，不把一个字劈成两半 */
export function clipDetail(text: string, kind: DetailKind, max: number): { detail: string; truncated: boolean } {
  const chars = [...text];
  if (chars.length <= max) return { detail: text, truncated: false };
  const kept = kind === "output" ? chars.slice(chars.length - max) : chars.slice(0, max);
  return { detail: kept.join(""), truncated: true };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 路径替换：项目根目录开头的换成相对路径，用户目录开头的换成 ~。
 * 只认后面跟着分隔符或到了词尾的整段目录名，免得把 /Users/me2 当成 /Users/me
 */
export function relPaths(text: string, root: string, home: string): string {
  let out = text;
  const trim = (p: string) => p.replace(/[\\/]+$/, "");
  const r = trim(root);
  const h = trim(home);
  // 根目录本身就是用户目录（或更短）时不按项目根替换，免得 ~ 下的所有路径都被当成相对路径
  if (r && r.length > 1 && r !== h) {
    out = out.replace(new RegExp(`${escapeRe(r)}[\\\\/]`, "g"), "");
    out = out.replace(new RegExp(`${escapeRe(r)}(?![\\w.-])`, "g"), ".");
  }
  if (h && h.length > 1) {
    out = out.replace(new RegExp(`${escapeRe(h)}(?=[\\\\/])`, "g"), "~");
    out = out.replace(new RegExp(`${escapeRe(h)}(?![\\w.-])`, "g"), "~");
  }
  return out;
}

const CONTEXT = 3;
/** 两边行数乘起来超过这个数就不算最短编辑了，直接整段删、整段加 */
const LCS_CELLS = 4_000_000;

type Op = { t: " " | "-" | "+"; s: string };

function splitLines(s: string): string[] {
  if (!s) return [];
  const lines = s.replace(/\r\n?/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** 行级最短编辑（LCS），先剥掉相同的头尾，表只开中间那段 */
function lineOps(a: string[], b: string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const head: Op[] = a.slice(0, pre).map((s) => ({ t: " ", s }));
  const tail: Op[] = a.slice(a.length - suf).map((s) => ({ t: " ", s }));
  let mid: Op[];
  if (am.length * bm.length > LCS_CELLS) {
    mid = [...am.map((s): Op => ({ t: "-", s })), ...bm.map((s): Op => ({ t: "+", s }))];
  } else {
    const n = am.length;
    const m = bm.length;
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i * w + j] = am[i] === bm[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    mid = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (am[i] === bm[j]) {
        mid.push({ t: " ", s: am[i]! });
        i++;
        j++;
      } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) mid.push({ t: "-", s: am[i++]! });
      else mid.push({ t: "+", s: bm[j++]! });
    }
    while (i < n) mid.push({ t: "-", s: am[i++]! });
    while (j < m) mid.push({ t: "+", s: bm[j++]! });
  }
  return [...head, ...mid, ...tail];
}

/** 一段旧文字 → 新文字的 @@ 块（不带 ---/+++ 头），上下文 3 行；行号从这段文字的第 1 行算 */
export function diffHunks(oldText: string, newText: string): string {
  const ops = lineOps(splitLines(oldText), splitLines(newText));
  const changed = ops.map((o, i) => (o.t === " " ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return "";
  // 把相距不超过 2×上下文 的改动并成一块
  const groups: [number, number][] = [];
  for (const i of changed) {
    const g = groups[groups.length - 1];
    if (g && i - g[1] <= CONTEXT * 2) g[1] = i;
    else groups.push([i, i]);
  }
  const out: string[] = [];
  for (const [s, e] of groups) {
    const from = Math.max(0, s - CONTEXT);
    const to = Math.min(ops.length - 1, e + CONTEXT);
    let oldStart = 1;
    let newStart = 1;
    for (let k = 0; k < from; k++) {
      if (ops[k]!.t !== "+") oldStart++;
      if (ops[k]!.t !== "-") newStart++;
    }
    const body = ops.slice(from, to + 1);
    const oldLen = body.filter((o) => o.t !== "+").length;
    const newLen = body.filter((o) => o.t !== "-").length;
    out.push(`@@ -${oldLen ? oldStart : oldStart - 1},${oldLen} +${newLen ? newStart : newStart - 1},${newLen} @@`);
    for (const o of body) out.push(`${o.t}${o.s}`);
  }
  return out.join("\n");
}

/** 加上 --- a/ +++ b/ 头；新建文件的旧路径写 /dev/null，删除的新路径写 /dev/null */
export function diffHeader(path: string, op: "add" | "delete" | "update" = "update", movePath?: string): string {
  const a = op === "add" ? "/dev/null" : `a/${path}`;
  const b = op === "delete" ? "/dev/null" : `b/${movePath || path}`;
  return `--- ${a}\n+++ ${b}`;
}

/** 完整的统一 diff：一个文件、一段旧文字到新文字 */
export function unifiedDiff(path: string, oldText: string, newText: string, op: "add" | "delete" | "update" = "update"): string {
  const hunks = diffHunks(oldText, newText);
  return hunks ? `${diffHeader(path, op)}\n${hunks}` : diffHeader(path, op);
}

/** 文件路径相对项目根；不在项目里的原样返回（之后 relPaths 会把用户目录换成 ~） */
export function relTo(root: string, p: string): string {
  const r = root.replace(/[\\/]+$/, "");
  if (r && (p.startsWith(r + "/") || p.startsWith(r + "\\"))) return p.slice(r.length + 1);
  return p;
}

/**
 * 驱动 / 历史转换给的工具详情原文 → 聊天条目里的字段：路径替换、按上限截断。
 * 只有结束后（done）才带退出码和耗时。手机对话和电脑会话历史共用
 */
export function finishDetail(d: ToolDetail, cwd: string, home: string, done: boolean): Partial<ChatItem> {
  const out: Partial<ChatItem> = {};
  if (typeof d.detail === "string" && d.detail && d.detailKind) {
    const max = d.detailMax ?? (d.detailKind === "text" ? DETAIL_MAX.other : DETAIL_MAX.output);
    const { detail, truncated } = clipDetail(relPaths(d.detail, cwd, home), d.detailKind, max);
    out.detail = detail;
    out.detailKind = d.detailKind;
    if (truncated) out.detailTruncated = true;
  }
  if (done && typeof d.exitCode === "number") out.exitCode = d.exitCode;
  if (done && typeof d.durationMs === "number") out.durationMs = d.durationMs;
  return out;
}

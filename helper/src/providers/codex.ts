// Codex：额度走 codex app-server 的 JSON-RPC，token 来自本地会话日志
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { codexHome } from "../paths";
import { augmentedPath, which, type Config } from "../config";
import { listJsonl, LogScanner, projectName, type LineParser, type Rec } from "../logscan";
import { codexHome } from "../paths";
import { summarize } from "../summarize";
import type { ProviderSnapshot, QuotaWindow } from "../types";
import { tr, windowLabel } from "../i18n";

const CODEX_HOME = codexHome();

const PLAN_PRICE: Record<string, number> = { plus: 20, pro: 200, team: 30, business: 30, go: 8 };
const PLAN_NAME: Record<string, string> = { plus: "Plus", pro: "Pro", team: "Team", business: "Business", go: "Go", free: "Free" };

/** Codex 日志的一行 → token 记录。state 跨行记着当前模型和工作目录。导出给测试用 */
export const parseCodexLine: LineParser = (line, state, push) => {
  // 只看三种行，先用字符串判断，免得每行都 JSON.parse
  if (line.includes('"session_meta"')) {
    const d = JSON.parse(line);
    if (d.type === "session_meta") {
      const p = projectName(d.payload?.cwd);
      if (p) state.project = p;
      return;
    }
  }
  if (line.includes('"turn_context"')) {
    const d = JSON.parse(line);
    if (d.type === "turn_context") {
      if (d.payload?.model) state.model = d.payload.model;
      const p = projectName(d.payload?.cwd);
      if (p) state.project = p;
      return;
    }
  }
  if (!line.includes('"token_count"')) return;
  const d = JSON.parse(line);
  const info = d.payload?.info;
  if (d.payload?.type !== "token_count") return;
  if (d.payload.rate_limits) state.rateLimits = { at: d.timestamp, ...d.payload.rate_limits };
  if (!info?.last_token_usage || !info.total_token_usage) return;
  const total = info.total_token_usage.total_tokens;
  if (total === state.lastTotal) return; // 同一次用量会重复打印
  state.lastTotal = total;
  const u = info.last_token_usage;
  const cached = u.cached_input_tokens ?? 0;
  const cw = u.cache_write_input_tokens ?? 0;
  push({
    k: `${d.timestamp}|${total}`, // 分叉出来的会话会把历史原样抄一遍，时间戳和累计值都一样
    t: Date.parse(d.timestamp),
    m: state.model ?? "",
    i: Math.max(0, (u.input_tokens ?? 0) - cached - cw),
    o: u.output_tokens ?? 0,
    cr: cached,
    cw,
    cw1: 0,
    ctx: u.input_tokens ?? 0,
    p: state.project,
  } satisfies Rec);
};

// 版本 2：记录里加了项目名 p，旧缓存作废重扫
const scanner = new LogScanner("codex", parseCodexLine, 2);
let lastRecs: Rec[] = [];

const codexPaths = () => [...listJsonl(join(CODEX_HOME, "sessions")), ...listJsonl(join(CODEX_HOME, "archived_sessions"))];

/** 增量扫一遍 Codex 日志，返回最近 35 天的记录 */
export function scanCodexRecs(): Rec[] {
  lastRecs = scanner.scan(codexPaths());
  return lastRecs;
}
/** 上一次扫到的记录（不读盘） */
export const codexRecsCached = () => lastRecs;

/** 跟 codex app-server 说三句话拿额度，最多等 25 秒 */
function readRateLimits(): Promise<any> {
  return new Promise((resolve, reject) => {
    const bin = which("codex");
    if (!bin) return reject(new Error(tr("没找到 codex 命令", "codex command not found")));
    const p = spawn(bin, ["-s", "read-only", "-a", "never", "app-server"], {
      env: { ...process.env, PATH: augmentedPath() },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    let buf = "";
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error(tr("codex app-server 超时", "codex app-server timed out")));
    }, 25000);
    p.stdout.on("data", (chunk) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          const m = JSON.parse(line);
          if (m.id === 2) {
            clearTimeout(timer);
            p.kill();
            if (m.error) reject(new Error(m.error.message ?? tr("rateLimits 读取失败", "Couldn’t read rateLimits")));
            else resolve(m.result);
          }
        } catch {}
      }
    });
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    const send = (o: any) => p.stdin.write(JSON.stringify(o) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "tokenpet", version: "0.1.0" } } });
    send({ jsonrpc: "2.0", method: "initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "account/rateLimits/read" });
  });
}

function windowsFrom(rl: any, snake: boolean): QuotaWindow[] {
  const out: QuotaWindow[] = [];
  const add = (w: any, id: string) => {
    if (!w) return;
    const mins = snake ? w.window_minutes : w.windowDurationMins;
    const reset = snake ? w.resets_at : w.resetsAt;
    out.push({
      id,
      label: mins === 300 ? windowLabel.fiveHour() : mins === 10080 ? windowLabel.weekly() : mins ? windowLabel.hours(Math.round(mins / 60)) : id,
      usedPercent: Number(snake ? w.used_percent : w.usedPercent) || 0,
      resetsAt: reset ? new Date(reset * 1000).toISOString() : null,
      windowMinutes: mins ?? null,
    });
  };
  add(rl?.primary, "primary");
  add(rl?.secondary, "secondary");
  return out;
}

/**
 * 首选：ChatGPT 官方用量接口，用 Codex 登录时写的 ~/.codex/auth.json 里的令牌（参照 CodexBar）。
 * 令牌过期不自己换，交给 Codex 命令行（它管这个文件），这里读不到就退到命令行和日志
 */
async function fetchOAuthUsage(): Promise<{ windows: QuotaWindow[]; plan?: string } | { error: string }> {
  const file = join(codexHome(), "auth.json");
  if (!existsSync(file)) return { error: tr("没有 Codex 登录文件", "No Codex sign-in file") };
  let tok: string | undefined, acc: string | undefined;
  try {
    const a = JSON.parse(readFileSync(file, "utf8"));
    tok = a.tokens?.access_token;
    acc = a.tokens?.account_id;
  } catch {
    return { error: tr("Codex 登录文件读不了", "Can’t read the Codex sign-in file") };
  }
  if (!tok) return { error: tr("Codex 用的是 API Key 登录，没有订阅额度", "Codex is signed in with an API key, so there’s no subscription quota") };
  try {
    const res = await fetch("https://chatgpt.com/backend-api/wham/usage", {
      headers: { Authorization: `Bearer ${tok}`, ...(acc ? { "ChatGPT-Account-Id": acc } : {}), Accept: "application/json", "User-Agent": "codex_cli_rs" },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401 || res.status === 403) return { error: tr("Codex 登录过期了，打开一次 Codex 会自动续上", "Codex sign-in expired. Open Codex once to renew it.") };
    if (!res.ok) return { error: tr(`ChatGPT 用量接口返回 ${res.status}`, `ChatGPT usage API returned ${res.status}`) };
    const j: any = await res.json();
    const out: QuotaWindow[] = [];
    const add = (w: any, id: string) => {
      if (!w || typeof w.used_percent !== "number") return;
      const mins = w.limit_window_seconds ? Math.round(w.limit_window_seconds / 60) : null;
      out.push({
        id,
        label: mins === 300 ? windowLabel.fiveHour() : mins === 10080 ? windowLabel.weekly() : mins ? (mins >= 1440 ? windowLabel.days(Math.round(mins / 1440)) : windowLabel.hours(Math.round(mins / 60))) : id,
        usedPercent: w.used_percent,
        resetsAt: w.reset_at ? new Date(w.reset_at * 1000).toISOString() : null,
        windowMinutes: mins,
      });
    };
    add(j.rate_limit?.primary_window, "primary");
    add(j.rate_limit?.secondary_window, "secondary");
    return out.length ? { windows: out, plan: j.plan_type } : { error: tr("ChatGPT 用量接口没返回额度", "The ChatGPT usage API returned no quota") };
  } catch (e: any) {
    return { error: tr(`ChatGPT 用量接口连不上：${e.message}`, `Can’t reach the ChatGPT usage API: ${e.message}`) };
  }
}

export async function codexSnapshot(cfg: Config): Promise<ProviderSnapshot> {
  const now = new Date().toISOString();
  const paths = codexPaths();
  const recs = (lastRecs = scanner.scan(paths));
  const usage = summarize(recs, "openai");

  let windows: QuotaWindow[] = [];
  let planType: string | undefined;
  let error: string | undefined;
  let source = tr("ChatGPT 官方用量接口（Codex 的登录）", "ChatGPT official usage API (Codex sign-in)");
  const o = await fetchOAuthUsage();
  if ("windows" in o) {
    windows = o.windows;
    planType = o.plan;
  } else {
    error = o.error;
    // 第二条：问 Codex 命令行（它会自己续期令牌）
    try {
      const r = await readRateLimits();
      const rl = r?.rateLimits ?? r;
      windows = windowsFrom(rl, false);
      planType = rl?.planType;
      if (windows.length) source = tr("Codex 命令行", "Codex CLI");
    } catch (e: any) {
      error = tr(`${o.error}；命令行也没读到：${e.message}`, `${o.error}; the CLI couldn’t read it either: ${e.message}`);
    }
  }
  if (!windows.length) {
    source = tr("Codex 本地日志里最近一次记录的额度（可能不是最新）", "Last quota recorded in Codex’s local logs (may be out of date)");
    // 退一步：用日志里最近一次记录的额度（可能不是最新的）
    // LogScanner 不对外暴露 state，这里简单重读最近一个文件
    const latest = paths.sort().at(-1);
    if (latest) {
      try {
        const text = await Bun.file(latest).text();
        const lines = text.trimEnd().split("\n").reverse();
        for (const l of lines) {
          if (!l.includes('"rate_limits"')) continue;
          const rl = JSON.parse(l).payload?.rate_limits;
          if (rl) {
            windows = windowsFrom(rl, true);
            planType = rl.plan_type;
            break;
          }
        }
      } catch {}
    }
  }
  const hasData = windows.length > 0 || usage.last30d.tokens > 0;
  return {
    id: "codex",
    name: "Codex",
    kind: "subscription",
    status: hasData ? "ok" : paths.length ? "error" : "notConfigured",
    error: hasData ? undefined : error ?? tr("没有找到 Codex 的数据", "No Codex data found"),
    source: windows.length ? source : undefined,
    plan: planType ? PLAN_NAME[planType] ?? planType : undefined,
    monthlyPriceUSD: cfg.monthlyPriceUSD.codex ?? (planType ? PLAN_PRICE[planType] : undefined),
    windows,
    usage,
    updatedAt: now,
  };
}

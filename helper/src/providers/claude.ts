// Claude Code：额度走 OAuth 用量接口（令牌在钥匙串里），token 来自 ~/.claude/projects
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CACHE_DIR, which, type Config } from "../config";
import { listJsonl, LogScanner, projectName, type LineParser, type Rec } from "../logscan";
import { claudeConfigDirs, claudeProjectRoots } from "../paths";
import { keychainDenied, keychainFailure } from "../services";
import { summarize } from "../summarize";
import type { ProviderSnapshot, QuotaWindow } from "../types";
import { tr, windowLabel } from "../i18n";

const ROOTS = claudeProjectRoots();

/** Claude Code 日志的一行 → token 记录。导出给测试用 */
export const parseClaudeLine: LineParser = (line, _state, push) => {
  if (!line.includes('"usage"')) return;
  const d = JSON.parse(line);
  const m = d.message;
  const u = m?.usage;
  if (!u || d.type !== "assistant") return;
  if (m.model === "<synthetic>") return;
  const cc = u.cache_creation ?? {};
  const cw1 = cc.ephemeral_1h_input_tokens ?? 0;
  const cwAll = u.cache_creation_input_tokens ?? 0;
  const cw = cc.ephemeral_5m_input_tokens ?? Math.max(0, cwAll - cw1);
  push({
    // 同一条回复会在多个分片里重复记录，ccusage 也是按 message.id + requestId 去重
    k: `${m.id ?? ""}|${d.requestId ?? d.uuid}`,
    t: Date.parse(d.timestamp),
    m: m.model ?? "",
    i: u.input_tokens ?? 0,
    o: u.output_tokens ?? 0,
    cr: u.cache_read_input_tokens ?? 0,
    cw,
    cw1,
    ctx: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + cwAll,
    p: projectName(d.cwd),
  } satisfies Rec);
};

// 版本 2：记录里加了项目名 p，旧缓存作废重扫
const scanner = new LogScanner("claude", parseClaudeLine, 2);
let lastRecs: Rec[] = [];

/** 增量扫一遍 Claude Code 日志，返回最近 35 天的记录 */
export function scanClaudeRecs(): Rec[] {
  lastRecs = scanner.scan(ROOTS.flatMap((r) => listJsonl(r)));
  return lastRecs;
}
/** 上一次扫到的记录（不读盘） */
export const claudeRecsCached = () => lastRecs;

interface Creds {
  accessToken: string;
  expiresAt?: number;
  subscriptionType?: string;
  rateLimitTier?: string;
}

function readCreds(): { creds: Creds | null; denied: boolean } {
  let raw: string | null = null;
  let denied = false;
  const file = join(claudeConfigDirs()[0], ".credentials.json");
  if (existsSync(file)) raw = readFileSync(file, "utf8");
  else if (process.platform === "darwin") {
    try {
      raw = execFileSync("security", ["find-generic-password", "-s", "Claude Code-credentials", "-w"], {
        encoding: "utf8",
        timeout: 30000,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch (e) {
      denied = keychainFailure(e) === "denied";
    }
  }
  if (!raw) return { creds: null, denied };
  try {
    const j = JSON.parse(raw);
    const o = j.claudeAiOauth ?? j;
    return { creds: o.accessToken ? o : null, denied: false };
  } catch {
    return { creds: null, denied: false };
  }
}

function planOf(c: Creds): { name?: string; price?: number } {
  const tier = c.rateLimitTier ?? "";
  if (tier.includes("max_20x")) return { name: "Max 20x", price: 200 };
  if (tier.includes("max_5x")) return { name: "Max 5x", price: 100 };
  switch (c.subscriptionType) {
    case "max":
      return { name: "Max", price: 100 };
    case "pro":
      return { name: "Pro", price: 20 };
    case "team":
      return { name: "Team", price: 30 };
    case "enterprise":
      return { name: "Enterprise" };
  }
  return { name: c.subscriptionType };
}

const LABELS: Record<string, () => string> = {
  five_hour: windowLabel.fiveHour,
  seven_day: windowLabel.weekly,
  seven_day_opus: () => windowLabel.scopedWeekly("Opus"),
  seven_day_sonnet: () => windowLabel.scopedWeekly("Sonnet"),
};
const MINUTES: Record<string, number> = { five_hour: 300, seven_day: 10080, seven_day_opus: 10080, seven_day_sonnet: 10080 };

/**
 * 没读到登录时报什么、算什么状态。cli=电脑上装没装 Claude Code 命令行：
 * 没装（比如 Windows 上只有 Claude 桌面版或什么都没有）就别说“没登录”，有日志只发用量，没数据就算没配置、不发给手机
 */
export function claudeOutcome(o: { hasData: boolean; hasCreds: boolean; hasLogs: boolean; cli: boolean; denied: boolean }): { status: ProviderSnapshot["status"]; error: string | undefined } {
  if (o.hasCreds) return { status: o.hasData ? "ok" : "error", error: undefined };
  const error = o.denied
    ? keychainDenied()
    : o.cli
      ? tr("读不到 Claude Code 的登录凭据：这台电脑上的 Claude Code 还没登录", "Can’t read Claude Code’s sign-in: Claude Code isn’t signed in on this computer")
      : undefined;
  if (o.hasData) return { status: "ok", error };
  return { status: error ? "error" : "notConfigured", error };
}

export async function claudeSnapshot(cfg: Config): Promise<ProviderSnapshot> {
  const now = new Date().toISOString();
  const paths = ROOTS.flatMap((r) => listJsonl(r));
  const recs = (lastRecs = scanner.scan(paths));
  const usage = summarize(recs, "anthropic");

  let windows: QuotaWindow[] = [];
  let error: string | undefined;
  let note: string | undefined;
  const first = readCreds();
  let creds = first.creds;
  // 钥匙串里的令牌过期了：只用 Claude 桌面版时，命令行的令牌没人续，接口会把过期令牌当成 429 回。
  // 让 Claude Code 自己续一次（跑 claude -p /usage，本地命令，不耗额度），再重新读
  let cliText: string | null = null;
  let source = tr("Claude 官方用量接口（Claude Code 的登录）", "Claude official usage API (Claude Code sign-in)");
  if (creds && isExpired(creds)) {
    cliText = await probeCli();
    const c = readCreds().creds;
    if (c && !isExpired(c)) {
      creds = c;
      quota.nextTry = 0;
      quota.backoff = 0;
    }
  }
  const plan = creds ? planOf(creds) : {};
  const cli = !!which("claude");
  if (!creds) error = claudeOutcome({ hasData: false, hasCreds: false, hasLogs: paths.length > 0, cli, denied: first.denied }).error;
  else if (isExpired(creds)) error = tr("Claude 的登录过期了，点下面的按钮在终端里重新登录", "Your Claude sign-in expired. Click the button below to sign in again in Terminal.");
  else {
    const got = await fetchQuota(creds.accessToken);
    if (got.windows) windows = got.windows;
    else error = got.error;
    // 这次没取到：沿用上一次成功的数，已经过了重置时间的窗口按重置算
    if (!got.windows && quota.last) {
      windows = rollForward(quota.last.windows);
      note = tr(`额度是 ${agoText(quota.last.at)}的（${got.error}）`, `Quota from ${agoText(quota.last.at)} (${got.error})`);
    }
  }
  // 官方接口没拿到新数：退一步解析 claude /usage 的文字（10 分钟最多跑一次）
  if (!windows.length || note) {
    const text = cliText ?? (await probeCli());
    const parsed = text ? parseUsageText(text) : [];
    if (parsed.length) {
      windows = parsed;
      note = undefined;
      error = undefined;
      source = tr("Claude Code 命令行 /usage", "Claude Code CLI /usage");
      quota.last = { windows: parsed, at: Date.now() };
      try {
        writeFileSync(QUOTA_FILE, JSON.stringify(quota.last));
      } catch {}
    }
  }
  const hasData = windows.length > 0 || usage.last30d.tokens > 0;
  const status = creds ? (hasData ? "ok" : "error") : claudeOutcome({ hasData, hasCreds: false, hasLogs: paths.length > 0, cli, denied: first.denied }).status;
  return {
    id: "claude",
    name: "Claude Code",
    kind: "subscription",
    status,
    error: windows.length ? undefined : error,
    note,
    source,
    plan: plan.name,
    monthlyPriceUSD: cfg.monthlyPriceUSD.claude ?? plan.price,
    windows,
    usage,
    updatedAt: now,
  };
}


// ---- 令牌过期：交给 Claude Code 自己续 ----
// 学 CodexBar：不自己拿 refresh token 去换（Claude Code 会轮换 refresh token，抢着换会把它的登录弄失效），
// 而是跑一次官方命令行，让它按自己的流程续期并写回钥匙串。最多 10 分钟试一次

const CLI_COOLDOWN = 10 * 60 * 1000;
let lastCliTry = 0;

function isExpired(c: Creds): boolean {
  return typeof c.expiresAt === "number" && c.expiresAt <= Date.now() + 60_000;
}

function claudeBin(): string | null {
  const home = homedir();
  const cands = [join(home, ".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude", join(home, ".claude/local/claude")];
  const found = cands.find((p) => existsSync(p));
  if (found) return found;
  return Bun.which("claude");
}

/** 跑 claude 的地方：专门的空目录，跑完把这里留下的会话记录删掉，不弄乱用户的 Claude 历史 */
const PROBE_DIR = join(CACHE_DIR, "..", "claude-probe");

/**
 * 跑一次 `claude -p /usage`（本地命令，不调模型、不耗额度）。两个用处：
 * 1. 令牌过期时让 Claude Code 自己按它的流程续期，写回钥匙串
 * 2. 官方用量接口读不到时，直接解析它打印的额度文字
 * 参照 CodexBar：关掉用户的钩子和 MCP 插件，免得探测时触发别的东西
 */
async function probeCli(): Promise<string | null> {
  const now = Date.now();
  if (now - lastCliTry < CLI_COOLDOWN) return null;
  lastCliTry = now;
  const bin = claudeBin();
  if (!bin) return null;
  try {
    mkdirSync(PROBE_DIR, { recursive: true });
    const p = Bun.spawn(
      [bin, "-p", "/usage", "--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true, remoteControlAtStartup: false })],
      { cwd: PROBE_DIR, stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true },
    );
    const timer = setTimeout(() => p.kill(), 60_000);
    const out = await new Response(p.stdout).text();
    await p.exited;
    clearTimeout(timer);
    cleanupProbe();
    return out;
  } catch {
    return null;
  }
}

function cleanupProbe() {
  for (const root of claudeProjectRoots()) {
    try {
      for (const d of readdirSync(root)) if (d.includes("tokenpet-claude-probe")) rmSync(join(root, d), { recursive: true, force: true });
    } catch {}
  }
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** “Nov 26 at 1:10am” / “Nov 29 at 11am” → ISO 时间（按本机时区，命令行就是按本机时区打印的） */
function parseReset(t: string, now = new Date()): string | null {
  const m = t.match(/([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,?\s+(\d{4}))?(?:\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm))?/i);
  if (!m) return null;
  const mon = MONTHS.indexOf(m[1].toLowerCase());
  if (mon < 0) return null;
  let h = m[4] ? Number(m[4]) % 12 : 0;
  if (m[6]?.toLowerCase() === "pm") h += 12;
  const d = new Date(m[3] ? Number(m[3]) : now.getFullYear(), mon, Number(m[2]), h, m[5] ? Number(m[5]) : 0);
  if (!m[3] && d.getTime() < now.getTime() - 86400e3 * 30) d.setFullYear(d.getFullYear() + 1); // 跨年
  return d.toISOString();
}

/** 解析 /usage 的文字：Current session: 58% used · resets Nov 26 at 1:10am (Asia/Taipei) */
export function parseUsageText(text: string): QuotaWindow[] {
  const out: QuotaWindow[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*Current (session|week(?: \(([^)]+)\))?)\s*:\s*(\d+(?:\.\d+)?)%\s*(used|left)(?:.*?resets?\s+(.+?))?(?:\s*\([^)]*\))?\s*$/i);
    if (!m) continue;
    const pct = Number(m[3]);
    const used = m[4].toLowerCase() === "used" ? pct : 100 - pct;
    const isSession = m[1].toLowerCase() === "session";
    const scope = m[2];
    const allModels = !scope || /all models/i.test(scope);
    out.push({
      id: isSession ? "five_hour" : allModels ? "seven_day" : `seven_day_${scope.toLowerCase().replace(/\W+/g, "_")}`,
      label: isSession ? windowLabel.fiveHour() : allModels ? windowLabel.weekly() : windowLabel.scopedWeekly(scope!),
      usedPercent: used,
      resetsAt: m[5] ? parseReset(m[5]) : null,
      windowMinutes: isSession ? 300 : 10080,
    });
  }
  return out;
}

// ---- 用量接口：限流保护 + 沿用上一次的结果 ----
// 接口调太勤会 429。成功后 3 分钟内不再请求；被限流就按 Retry-After（没有就 5 分钟起翻倍，最多 30 分钟）等着

const QUOTA_FILE = join(CACHE_DIR, "claude-quota.json");
const MIN_INTERVAL = 3 * 60 * 1000;

interface QuotaCache { windows: QuotaWindow[]; at: number }
const quota: { last?: QuotaCache; nextTry: number; backoff: number } = { last: loadQuota(), nextTry: 0, backoff: 0 };

function loadQuota(): QuotaCache | undefined {
  try {
    return JSON.parse(readFileSync(QUOTA_FILE, "utf8"));
  } catch {
    return undefined;
  }
}

async function fetchQuota(token: string): Promise<{ windows?: QuotaWindow[]; error?: string; cachedAt?: number }> {
  const now = Date.now();
  if (quota.last && now - quota.last.at < MIN_INTERVAL) return { windows: rollForward(quota.last.windows), cachedAt: quota.last.at };
  if (now < quota.nextTry) return { error: tr("接口限流，稍后再试", "Rate limited. Try again later.") };
  try {
    const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "tokenpet/0.1",
      },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 401) return { error: tr("Claude 登录已过期，打开一次 Claude Code 会自动续上", "Claude sign-in expired. Open Claude Code once to renew it.") };
    if (res.status === 429) {
      const retry = Number(res.headers.get("retry-after"));
      quota.backoff = Math.min(30 * 60 * 1000, quota.backoff ? quota.backoff * 2 : 5 * 60 * 1000);
      quota.nextTry = now + (retry > 0 ? retry * 1000 : quota.backoff);
      return { error: tr("接口限流", "Rate limited") };
    }
    if (!res.ok) return { error: tr(`Claude 用量接口返回 ${res.status}`, `Claude usage API returned ${res.status}`) };
    const j: any = await res.json();
    const windows: QuotaWindow[] = [];
    for (const key of Object.keys(LABELS)) {
      const w = j[key];
      if (!w || typeof w.utilization !== "number") continue;
      windows.push({ id: key, label: LABELS[key]!(), usedPercent: w.utilization, resetsAt: roundMinute(w.resets_at), windowMinutes: MINUTES[key] });
    }
    quota.backoff = 0;
    quota.last = { windows, at: now };
    try {
      writeFileSync(QUOTA_FILE, JSON.stringify(quota.last));
    } catch {}
    return { windows };
  } catch (e: any) {
    return { error: tr(`Claude 用量接口连不上：${e.message}`, `Can’t reach the Claude usage API: ${e.message}`) };
  }
}

/** 接口给的重置时间每次小数秒都不一样（17:10:00.68 / 17:10:00.01），取整到分钟，手机才认得出是同一轮 */
function roundMinute(t: unknown): string | null {
  if (typeof t !== "string") return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(Math.round(ms / 60000) * 60000).toISOString() : t;
}

/** 过了重置时间的窗口：用量归零，重置时间往后推一整个窗口 */
function rollForward(ws: QuotaWindow[]): QuotaWindow[] {
  const now = Date.now();
  return ws.map((w) => {
    if (!w.resetsAt || !w.windowMinutes) return w;
    let t = Date.parse(w.resetsAt);
    if (!(t <= now)) return w;
    const len = w.windowMinutes * 60 * 1000;
    while (t <= now) t += len;
    return { ...w, usedPercent: 0, resetsAt: new Date(t).toISOString() };
  });
}

function agoText(at: number): string {
  const m = Math.round((Date.now() - at) / 60000);
  if (m < 1) return tr("刚才", "just now");
  if (m < 60) return tr(`${m} 分钟前`, `${m} min ago`);
  return tr(`${Math.round(m / 60)} 小时前`, `${Math.round(m / 60)} hr ago`);
}

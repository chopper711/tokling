// Grok 额度：照 CodexBar 的做法（Sources/CodexBarCore/Providers/Grok/，设计 2026-12-02-tool-list-grok-cursor 4.3）。
// 按顺序试，前一条读到就不走下一条：
// 1. 起 `grok agent stdio`，initialize 后调 `_x.ai/billing`（GrokRPCClient.swift）
// 2. 读 ~/.grok/auth.json 的令牌，调命令行自己用的代理接口 /v1/billing?format=credits（GrokCreditsProxyFetcher.swift）
// 3. 套餐名：代理接口 /v1/settings 的 subscription_tier_display（GrokCLISettingsFetcher.swift）
// 不刷新令牌（过期就不发请求，等用户自己 grok login）；令牌不进日志、不发给手机。
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { augmentedPath, HOME, which, type Config } from "../config";
import { connectAcp, type AcpConnect, type AcpToolConfig } from "../control/acp";
import { tr, windowLabel } from "../i18n";
import { summarize } from "../summarize";
import type { ProviderSnapshot, QuotaWindow } from "../types";
import { scanGrokRecs } from "./grok-logs";

const PROXY = "https://cli-chat-proxy.grok.com";
const BILLING_MS = 15_000;
const SETTINGS_MS = 2_000;
const RPC_INIT_MS = 4_000;
// 真账号上 _x.ai/billing 要 3.6 秒左右（2026-12-02 实测），留足余量
const RPC_CALL_MS = 10_000;

/** $GROK_HOME 或 ~/.grok */
export function grokHome(): string {
  return process.env.GROK_HOME || join(HOME, ".grok");
}

/** 找 grok 命令：GROK_CLI_PATH → PATH → 几个常见安装位置（CodexBar PathEnvironment.swift:228-247） */
export function findGrok(): string | null {
  const win = process.platform === "win32";
  const exe = win ? "grok.exe" : "grok";
  const cands = [process.env.GROK_CLI_PATH, which(exe), join(grokHome(), "bin", exe), join(HOME, ".local", "bin", exe), ...(win ? [] : ["/usr/local/bin/grok", "/opt/homebrew/bin/grok"])];
  return cands.find((p): p is string => !!p && existsSync(p)) ?? null;
}

export interface GrokAuth {
  key: string;
  authMode?: string;
  principalType?: string;
  expired: boolean;
}

/** 读 auth.json：键是 scope 地址，优先 https://auth.x.ai:: 开头的，没有再取带 /sign-in 的；key 为空的跳过（GrokAuth.swift:116-218） */
export function readGrokAuth(path = join(grokHome(), "auth.json"), now = Date.now()): GrokAuth | null {
  let j: any;
  try {
    j = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (!j || typeof j !== "object") return null;
  const entries = Object.entries(j).filter(([, v]: [string, any]) => typeof v?.key === "string" && v.key.trim()) as [string, any][];
  const pick = entries.find(([k]) => k.startsWith("https://auth.x.ai::")) ?? entries.find(([k]) => k === "https://accounts.x.ai/sign-in") ?? entries.find(([k]) => k.includes("/sign-in"));
  if (!pick) return null;
  const v = pick[1];
  const exp = Date.parse(String(v.expires_at ?? ""));
  return {
    key: v.key.trim(),
    ...(v.auth_mode ? { authMode: String(v.auth_mode) } : {}),
    ...(v.principal_type ? { principalType: String(v.principal_type) } : {}),
    expired: Number.isFinite(exp) && now >= exp,
  };
}

/** 套餐名：只看字母、不分大小写，认出 SuperGrok / SuperGrok Heavy，别的原样；都没有时 OIDC 登录算 SuperGrok（GrokPlan.swift） */
export function normalizeGrokPlan(raw?: string, authMode?: string): string | undefined {
  const t = (raw ?? "").trim();
  if (t) {
    const c = t.toLowerCase().replace(/[^a-z]/g, "");
    if (c === "supergrokheavy" || c === "heavy") return "SuperGrok Heavy";
    if (c === "supergrok") return "SuperGrok";
    return t;
  }
  return authMode === "oidc" ? "SuperGrok" : undefined;
}

const PRODUCT_NAME: Record<string, string> = { GrokBot: "Grok Bot", GrokBuild: "Grok Build", GrokChat: "Grok Chat", GrokImagine: "Grok Imagine", GrokAppBuilder: "Grok App Builder" };

const cents = (v: any): number | null => {
  if (v == null || typeof v !== "object") return null;
  if (!("val" in v)) return Object.keys(v).length === 0 ? 0 : null; // proto3 省略了 0：空对象就是 0
  const n = typeof v.val === "string" ? Number(v.val) : v.val;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
};

function windowMinutes(start: unknown, end: number | null, now: number): number | null {
  const s = Date.parse(String(start ?? ""));
  if (!Number.isFinite(s) || end == null || !(end > s) || s > now) return null;
  const m = Math.floor((end - s) / 60000);
  return m > 0 ? m : null;
}

function periodLabel(mins: number | null): string {
  if (mins === 10080) return windowLabel.weekly();
  if (mins && mins % 1440 === 0) return windowLabel.days(mins / 1440);
  if (mins && mins >= 1440) return windowLabel.days(Math.round(mins / 1440));
  return windowLabel.other();
}

export interface GrokCredits {
  windows: QuotaWindow[];
  plan?: string;
  prepaidUSD?: number;
}

/** credits 结构（新版）→ 额度窗口；百分比、重置时间、余额一样都没有就算解析失败（GrokCreditsProxyFetcher.swift:55-110） */
export function parseGrokCredits(j: any, now: number): GrokCredits | null {
  const c = j?.config;
  if (!c || typeof c !== "object") return null;
  const curEnd = Date.parse(String(c.currentPeriod?.end ?? ""));
  const billEnd = Date.parse(String(c.billingPeriodEnd ?? ""));
  const end = Number.isFinite(curEnd) ? curEnd : Number.isFinite(billEnd) ? billEnd : null;
  // 起止取同一组字段，不拿两组拼
  const start = Number.isFinite(curEnd) ? c.currentPeriod?.start : c.billingPeriodStart;
  const mins = windowMinutes(start, end, now);
  const reported = typeof c.creditUsagePercent === "number" && Number.isFinite(c.creditUsagePercent) ? c.creditUsagePercent : null;
  const cap = cents(c.onDemandCap);
  const used = cents(c.onDemandUsed);
  const pct = reported ?? (cap && cap > 0 && used != null ? (used / cap) * 100 : null);
  const prepaid = cents(c.prepaidBalance);
  if (pct == null && end == null && prepaid == null) return null;
  const resetsAt = end == null ? null : new Date(end).toISOString();
  const windows: QuotaWindow[] = [];
  if (pct != null) {
    windows.push({ id: "grok-weekly", label: periodLabel(mins), usedPercent: Math.min(100, Math.max(0, pct)), resetsAt, windowMinutes: mins });
    // 各产品占比：接口直接给了总百分比、每项都合法、相加和总数差 1 以内才用（GrokWebBillingFetcher.swift:17-26）
    const items: any[] = Array.isArray(c.productUsage) ? c.productUsage : [];
    const valid = items.every((x) => typeof x?.product === "string" && x.product.trim() && typeof x.usagePercent === "number" && Number.isFinite(x.usagePercent) && x.usagePercent >= 0);
    if (reported != null && items.length && valid && Math.abs(items.reduce((s, x) => s + x.usagePercent, 0) - reported) <= 1) {
      for (const x of items) {
        if (x.usagePercent <= 0) continue;
        const name = PRODUCT_NAME[x.product.trim()] ?? x.product.trim();
        windows.push({ id: `grok-product-${x.product.trim()}`, label: tr(`${name} 占比`, `${name} share`), usedPercent: Math.min(100, x.usagePercent), resetsAt, windowMinutes: mins });
      }
    }
  }
  const plan = normalizeGrokPlan(c.subscriptionTier ?? j.subscriptionTier ?? j.subscription_tier);
  return { windows, ...(plan ? { plan } : {}), ...(prepaid != null ? { prepaidUSD: prepaid / 100 } : {}) };
}

/** `_x.ai/billing` 的旧版结构：billingCycle、monthlyLimit、usage.totalUsed，金额都是 {val: 分}（GrokRPCClient.swift:231-287） */
function parseLegacyBilling(j: any, now: number): GrokCredits | null {
  const limit = cents(j?.monthlyLimit);
  const used = cents(j?.usage?.totalUsed);
  if (!limit || used == null) return null;
  const endMs = Date.parse(String(j?.billingCycle?.billingPeriodEnd ?? ""));
  const end = Number.isFinite(endMs) ? endMs : null;
  const mins = windowMinutes(j?.billingCycle?.billingPeriodStart, end, now);
  const plan = normalizeGrokPlan(j?.subscription_tier);
  return {
    windows: [{ id: "grok-weekly", label: periodLabel(mins), usedPercent: Math.min(100, Math.max(0, (used / limit) * 100)), resetsAt: end == null ? null : new Date(end).toISOString(), windowMinutes: mins }],
    ...(plan ? { plan } : {}),
  };
}

/** 起 grok agent stdio，initialize 后调 _x.ai/billing，读完就关 */
export async function grokRpcBilling(bin: string, connect: AcpConnect = connectAcp): Promise<any> {
  const cfg: AcpToolConfig = { tool: "grok", bin: () => bin, args: ["agent", "stdio"], env: { ...process.env, PATH: augmentedPath() }, modes: { ask: "default", edits: "default", bypass: "default" } };
  const timeout = <T,>(p: Promise<T>, ms: number) =>
    Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms).unref?.())]);
  const connecting = connect(cfg, tmpdir(), { onUpdate: () => {}, onPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
  let link: Awaited<typeof connecting>;
  try {
    link = await timeout(connecting, RPC_INIT_MS);
  } catch (e) {
    // 等不及先走了：之后才连上的也要关掉，不留进程
    connecting.then((l) => l.close(), () => {});
    throw e;
  }
  try {
    return await timeout(link.request("_x.ai/billing", {}), RPC_CALL_MS);
  } finally {
    link.close();
  }
}

export interface GrokDeps {
  fetch?: typeof fetch;
  rpc?: (bin: string) => Promise<any>;
  bin?: () => string | null;
  authPath?: string;
  home?: string;
  now?: () => number;
  log?: (msg: string) => void;
}

function headers(key: string) {
  return { authorization: `Bearer ${key}`, "x-xai-token-auth": "xai-grok-cli", accept: "application/json" };
}

async function getJson(f: typeof fetch, url: string, key: string, ms: number): Promise<any> {
  const r = await f(url, { headers: headers(key), signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export async function grokSnapshot(cfg: Config, deps: GrokDeps = {}): Promise<ProviderSnapshot> {
  const now = (deps.now ?? Date.now)();
  const log = deps.log ?? ((m: string) => console.log(`[grok] ${m}`));
  const base: ProviderSnapshot = { id: "grok", name: "Grok", kind: "subscription", status: "notConfigured", windows: [], monthlyPriceUSD: cfg.monthlyPriceUSD.grok, updatedAt: new Date(now).toISOString() };
  try {
    const recs = scanGrokRecs(deps.home ?? grokHome(), now);
    if (recs.length) base.usage = summarize(recs, "auto");
  } catch {}
  const bin = (deps.bin ?? findGrok)();
  const auth = readGrokAuth(deps.authPath, now);
  if (!bin && !auth) return base;

  let got: GrokCredits | null = null;
  let source = "";
  let lastErr = "";
  // 1. 命令行
  if (bin) {
    try {
      const r = await (deps.rpc ?? grokRpcBilling)(bin);
      got = parseGrokCredits(r, now) ?? parseLegacyBilling(r, now);
      if (got) {
        source = tr("Grok 命令行（grok agent）", "Grok CLI (grok agent)");
        if (!got.plan) {
          const p = normalizeGrokPlan(r?.subscription_tier);
          if (p) got.plan = p;
        }
      }
    } catch (e: any) {
      lastErr = String(e?.message ?? e);
    }
  }
  // 2. 代理接口
  const f = deps.fetch ?? fetch;
  if (!got && auth && !auth.expired) {
    try {
      got = parseGrokCredits(await getJson(f, `${PROXY}/v1/billing?format=credits`, auth.key, BILLING_MS), now);
      if (got) source = tr("Grok 命令行的额度接口", "Grok CLI billing endpoint");
    } catch (e: any) {
      lastErr = String(e?.message ?? e);
    }
  }
  if (!got) {
    if (lastErr) log(`没读到额度：${lastErr}`); // i18n-ok 只进日志
    // 登录过期不算错：不带报错文字，有上次的数据就沿用
    const expired = auth?.expired && !bin;
    return { ...base, status: "error", ...(expired || !lastErr ? {} : { error: tr("Grok 的额度暂时读不到", "Couldn’t read Grok usage right now") }) };
  }
  // 3. 套餐名
  let plan = got.plan;
  if (auth && !auth.expired) {
    try {
      const s = await getJson(f, `${PROXY}/v1/settings`, auth.key, SETTINGS_MS);
      plan = normalizeGrokPlan(s?.subscription_tier_display) ?? plan;
    } catch {}
  }
  plan = plan ?? normalizeGrokPlan(undefined, auth?.authMode);
  return { ...base, status: "ok", source, windows: got.windows, ...(plan ? { plan } : {}) };
}

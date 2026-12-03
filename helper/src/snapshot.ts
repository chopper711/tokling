// 汇总各家数据，算"省了多少"。每家单独缓存、单独刷新，慢的不拖累快的
import { grokSnapshot } from "./providers/grok";
import { grokRecsCached, scanGrokRecs } from "./providers/grok-logs";
import { cursorRecsCached, cursorSnapshot } from "./providers/cursor";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_DIR, which, type Config } from "./config";
import { loadPricing } from "./pricing";
import { claudeRecsCached, claudeSnapshot, scanClaudeRecs } from "./providers/claude";
import { codexRecsCached, codexSnapshot, scanCodexRecs } from "./providers/codex";
import { topProjectsToday, type RecsByTool } from "./insights";
import { quotaHistory } from "./quotahistory";
import { deepseekSnapshot, kimiCodeSnapshot, kimiSnapshot } from "./providers/others";
import { antigravitySnapshot } from "./providers/antigravity";
import { antigravityRecsCached, scanAntigravityRecs } from "./providers/antigravity-logs";
import type { ProviderSnapshot, Snapshot } from "./types";
import { bilingual, relabel, resolveDeep, tr } from "./i18n";

const SOURCES: [string, (c: Config) => Promise<ProviderSnapshot>][] = [
  ["codex", codexSnapshot],
  ["claude", claudeSnapshot],
  ["antigravity", antigravitySnapshot],
  ["grok", grokSnapshot],
  ["cursor", cursorSnapshot],
  ["deepseek", deepseekSnapshot],
  ["kimi", kimiSnapshot],
  ["kimi-code", kimiCodeSnapshot],
];

/** 能在手机上开关的服务 id */
export const PROVIDER_IDS = SOURCES.map(([id]) => id);
const DEFAULT_NAMES: Record<string, [string, "subscription" | "balance"]> = {
  codex: ["Codex", "subscription"],
  claude: ["Claude Code", "subscription"],
  antigravity: ["Antigravity", "subscription"],
  grok: ["Grok", "subscription"],
  cursor: ["Cursor", "subscription"],
  deepseek: ["DeepSeek", "balance"],
  kimi: ["Kimi 开放平台", "balance"], // i18n-ok 出去前由 defaultName 换成当前语言
  "kimi-code": ["Kimi Code", "subscription"],
};

/** 关掉的服务不取数，只发一条占位，手机上能看到它、再打开 */
export function disabledStub(cfg: Config, id: string, installed: (cmd: string) => boolean = (cmd) => !!which(cmd)): ProviderSnapshot | null {
  const old = latest.get(id);
  const hasKey = !!(cfg.apiKeys as Record<string, string | undefined>)[id];
  // 本来就没配置的（没填 Key 的余额类、没登录的 Kimi Code）不用占位
  // 其他订阅只有电脑上真用着才算（很多人没装、没订阅）。小助手刚重启、还没有上一次的结果时，Claude Code、Codex 看命令行装没装
  const known = old ? old.status !== "notConfigured" && showOnPhone(old) !== null : (["codex", "claude"].includes(id) && installed(id)) || hasKey;
  if (!known) return null;
  const [name, kind] = DEFAULT_NAMES[id] ?? [id, "subscription"];
  return {
    id,
    name: old?.name ?? name,
    kind: old?.kind ?? kind,
    status: "disabled",
    plan: old?.plan,
    windows: [],
    updatedAt: new Date().toISOString(),
  } as ProviderSnapshot;
}

let pricingLoadedAt = 0;
const latest = new Map<string, ProviderSnapshot>();
/** 每家最后一次拉到额度（进度条）时的样子，存盘，重启小助手也不会变成空的 */
const LAST_GOOD = join(CACHE_DIR, "last-good.json");
const lastGood = new Map<string, ProviderSnapshot>(
  (() => {
    try {
      return existsSync(LAST_GOOD) ? Object.entries(JSON.parse(readFileSync(LAST_GOOD, "utf8"))) : [];
    } catch {
      return [];
    }
  })() as [string, ProviderSnapshot][],
);
function saveLastGood() {
  try {
    writeFileSync(LAST_GOOD, JSON.stringify(Object.fromEntries(lastGood)));
  } catch {}
}

const hasQuota = (p: ProviderSnapshot) => p.windows.length > 0 || p.balance != null;
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

/** 这次没拉到额度，就沿用上一次拉到的，并标上是几点的数据 */
function withFallback(id: string, s: ProviderSnapshot): ProviderSnapshot {
  const now = new Date().toISOString();
  if (hasQuota(s) && s.status === "ok" && !s.note) {
    const fresh = { ...s, quotaUpdatedAt: now };
    lastGood.set(id, fresh);
    saveLastGood();
    // 真正拉到新额度时记一笔历史（画消耗曲线用）
    try {
      quotaHistory().record(id, s.windows, Date.parse(now));
    } catch {}
    return fresh;
  }
  if (hasQuota(s)) return { ...s, quotaUpdatedAt: s.quotaUpdatedAt ?? lastGood.get(id)?.quotaUpdatedAt }; // 供应方自己沿用了旧额度（带 note）
  const old = lastGood.get(id);
  if (!old || s.status === "notConfigured") return s;
  return {
    ...s,
    status: "ok",
    windows: old.windows,
    balance: old.balance,
    plan: s.plan ?? old.plan,
    monthlyPriceUSD: s.monthlyPriceUSD ?? old.monthlyPriceUSD,
    usage: s.usage ?? old.usage,
    quotaUpdatedAt: old.quotaUpdatedAt,
    note: tr(`这次没拉到额度，先显示 ${hhmm(old.quotaUpdatedAt ?? old.updatedAt)} 的数据`, `Couldn’t fetch the quota this time; showing data from ${hhmm(old.quotaUpdatedAt ?? old.updatedAt)}`),
  };
}
const inflight = new Map<string, Promise<ProviderSnapshot>>();

function refreshOne(cfg: Config, id: string, fn: (c: Config) => Promise<ProviderSnapshot>) {
  let p = inflight.get(id);
  if (!p) {
    // 刷出来的说明、报错中英两份都写，回复时按请求的语言挑（见 localizeSnapshot）
    p = bilingual(() =>
      fn(cfg)
        .catch(
          (e: any) =>
            ({ id, name: id, kind: "subscription", status: "error", error: e.message, windows: [], updatedAt: new Date().toISOString() }) as ProviderSnapshot,
        )
        .then((raw) => {
          const s = withFallback(id, raw);
          latest.set(id, s);
          return s;
        }),
    )
      .finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  return p;
}

/**
 * 刷新所有服务。waitMs 之内没刷完的，先用上一次的结果拼快照，刷完后进缓存，下次取就是新的。
 * waitMs 不传就等全部刷完。
 */
export async function buildSnapshot(cfg: Config, waitMs?: number): Promise<Snapshot> {
  if (Date.now() - pricingLoadedAt > 6 * 3600e3) {
    await loadPricing();
    pricingLoadedAt = Date.now();
  }
  const enabled = SOURCES.filter(([id]) => cfg.enabled[id] !== false);
  const all = Promise.all(enabled.map(([id, fn]) => refreshOne(cfg, id, fn)));
  if (waitMs == null) await all;
  else await Promise.race([all, new Promise((r) => setTimeout(r, waitMs))]);
  return assemble(cfg, SOURCES.map(([id]) => id));
}

/** 这家最近一次读到的状态，没读过是 undefined（面板用：读过但电脑上没有的不发，不能一直显示“正在读取”） */
export const providerStatus = (id: string): string | undefined => latest.get(id)?.status;

/**
 * 第一次启动时要关掉的服务：读了一遍、电脑上没有（notConfigured）的，用户自己开关过的不动。
 * 没装的工具不默认打开，要用时用户在电脑面板上自己打开，照着给的命令装
 */
export function missingTools(cfg: Pick<Config, "enabled">, statuses: Record<string, string | undefined>): string[] {
  return Object.entries(statuses)
    .filter(([id, st]) => st === "notConfigured" && cfg.enabled[id] === undefined)
    .map(([id]) => id);
}
/** 用这次刷新的结果算 missingTools */
export const missingNow = (cfg: Config) => missingTools(cfg, Object.fromEntries(PROVIDER_IDS.map((id) => [id, latest.get(id)?.status])));

/** 只用缓存拼一份快照，不触发刷新 */
export function cachedSnapshot(cfg: Config): Snapshot | null {
  if (!latest.size) return null;
  return assemble(cfg, SOURCES.map(([id]) => id));
}

/** 按项目统计要用的 token 记录。fresh=true 时重新扫一遍日志（增量的，很快），否则用上次刷新扫到的 */
export function usageRecs(cfg: Config, fresh = false): RecsByTool {
  const out: RecsByTool = {};
  if (cfg.enabled.claude !== false) out.claude = fresh ? scanClaudeRecs() : claudeRecsCached();
  if (cfg.enabled.codex !== false) out.codex = fresh ? scanCodexRecs() : codexRecsCached();
  if (cfg.enabled.antigravity !== false) out.antigravity = fresh ? scanAntigravityRecs() : antigravityRecsCached();
  if (cfg.enabled.grok !== false) out.grok = fresh ? scanGrokRecs() : grokRecsCached();
  // Cursor 的用量明细在云端，刷新额度时顺带增量拉，这里只拿上次拉到的
  if (cfg.enabled.cursor !== false) out.cursor = cursorRecsCached();
  return out;
}

/** Kimi 开放平台的名字（其他家的名字是产品名，不翻） */
const providerName = (id: string, name: string) => (id === "kimi" ? tr("Kimi 开放平台", "Kimi Open Platform") : name);

/**
 * 回给手机、面板前：快照是后台刷新的、还落盘缓存，里面的名字可能是另一种语言写的，
 * 服务名、额度窗口名换成当前语言；说明、报错是双语写的（见 refreshOne），挑出当前语言那一份
 */
export function localizeSnapshot<T extends Snapshot>(raw: T): T {
  const s = resolveDeep(raw);
  return {
    ...s,
    providers: s.providers.map((p) => ({ ...p, name: providerName(p.id, p.name), windows: p.windows.map((w) => ({ ...w, label: relabel(w.label) })) })),
  };
}

/** 接口拿不到档位的订阅（Antigravity）：用户在手机上选的档位和月费 */
export const MANUAL_PLANS: Record<string, Record<string, { name: string; price: number }>> = {
  antigravity: {
    get free() {
      return { name: tr("免费", "Free"), price: 0 };
    },
    pro: { name: "Google AI Pro", price: 19.99 },
    ultra: { name: "Google AI Ultra", price: 249.99 },
  },
};

function withPlan(cfg: Config, p: ProviderSnapshot): ProviderSnapshot {
  const choice = MANUAL_PLANS[p.id]?.[cfg.plans[p.id] ?? ""];
  if (!choice) return p;
  return { ...p, plan: choice.name, monthlyPriceUSD: cfg.monthlyPriceUSD[p.id] ?? choice.price };
}

/**
 * 电脑上有什么就发什么：没装、没配置的一律不发（Claude Code、Codex 也一样，没装时怎么装由电脑面板说）；
 * Antigravity、Grok、Cursor 装了但读不到额度（没订阅、没登录）时，有本地 token 用量就只发用量、不带报错，什么都没有就不发。
 * 返回 null 表示不发。
 */
/** 电脑上不一定有的订阅：读不到额度又没用量时不发 */
const OPTIONAL = new Set(["antigravity", "grok", "cursor"]);

export function showOnPhone(p: ProviderSnapshot): ProviderSnapshot | null {
  if (p.status === "notConfigured") return null;
  if (!OPTIONAL.has(p.id) || p.status === "disabled" || hasQuota(p)) return p;
  if (!p.usage?.last30d.tokens) return null;
  return { ...p, status: "ok", error: undefined };
}

function assemble(cfg: Config, ids: string[]): Snapshot {
  const results = ids
    .map((id) => (cfg.enabled[id] === false ? disabledStub(cfg, id) : latest.get(id)))
    .map((p) => (p ? withPlan(cfg, p) : p))
    .filter((p): p is ProviderSnapshot => !!p);
  // 电脑上没有的服务不发给手机，免得面板上一堆空卡片和报错
  const providers = results.map(showOnPhone).filter((p): p is ProviderSnapshot => !!p);

  let cost = 0,
    sub = 0,
    todayTokens = 0,
    todayCost = 0;
  for (const p of providers) {
    if (p.usage) {
      todayTokens += p.usage.today.tokens;
      todayCost += p.usage.today.costUSD;
    }
    // 知道月费的订阅都算进月费合计；没有本地日志的（Antigravity）API 折算按 0 算
    if (p.kind === "subscription" && p.status !== "disabled" && p.monthlyPriceUSD) {
      cost += p.usage?.last30d.costUSD ?? 0;
      sub += p.monthlyPriceUSD;
    }
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    host: { id: cfg.hostId, name: cfg.hostName },
    providers,
    refreshMinutes: cfg.refreshMinutes,
    topProjectsToday: topProjectsToday(usageRecs(cfg), cfg.contentLevel),
    totals: {
      last30dCostUSD: r2(cost),
      subscriptionUSD: r2(sub),
      savedUSD: r2(cost - sub),
      todayTokens,
      todayCostUSD: r2(todayCost),
    },
  };
}

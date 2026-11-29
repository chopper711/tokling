// DeepSeek、Kimi 开放平台、Kimi Code
import type { Config } from "../config";
import type { ProviderSnapshot, QuotaWindow } from "../types";
import { findKey } from "../keys";
import { recordBalance } from "../balancelog";
import { tr, windowLabel } from "../i18n";

const now = () => new Date().toISOString();

async function getJSON(url: string, key: string, ua = "tokenpet/0.2") {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": ua },
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401 || res.status === 403) throw new Error(tr(`API Key 无效或没有权限（${res.status}）`, `Invalid API key or no permission (${res.status})`));
  if (res.status === 429) throw new Error(tr("请求太频繁，被限流了（429）", "Too many requests, rate limited (429)"));
  if (!res.ok) throw new Error(tr(`接口返回 ${res.status}`, `API returned ${res.status}`));
  return res.json() as Promise<any>;
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toString();
const num = (v: any) => {
  const n = Number(v);
  if (v == null || v === "" || !Number.isFinite(n)) throw new Error(tr(`接口字段不是数字：${JSON.stringify(v)}`, `API field isn’t a number: ${JSON.stringify(v)}`));
  return n;
};

/** DeepSeek 官方余额接口：https://api-docs.deepseek.com/zh-cn/api/get-user-balance */
export async function deepseekSnapshot(cfg: Config): Promise<ProviderSnapshot> {
  const base: ProviderSnapshot = { id: "deepseek", name: "DeepSeek", kind: "balance", status: "notConfigured", windows: [], updatedAt: now() };
  const found = findKey(cfg, "deepseek");
  if (!found) return { ...base, error: tr("没找到 API Key：tokenpet key deepseek <key>", "No API key found: tokenpet key deepseek <key>") };
  const source = tr(`DeepSeek 官方余额接口 · Key 来自${found.source}`, `DeepSeek official balance API · key from ${found.source}`);
  try {
    const j = await getJSON("https://api.deepseek.com/user/balance", found.key);
    const infos: any[] = j.balance_infos ?? [];
    const b = infos.find((x) => x.currency === "CNY") ?? infos[0];
    if (!b) throw new Error(tr("接口没返回余额（balance_infos 为空）", "The API returned no balance (balance_infos is empty)"));
    const amount = num(b.total_balance);
    return {
      ...base,
      status: "ok",
      source,
      balance: {
        amount,
        currency: b.currency,
        detail: tr(
          `充值 ${fmt(num(b.topped_up_balance))} · 赠送 ${fmt(num(b.granted_balance))}${j.is_available === false ? " · 余额不足，调用会失败" : ""}`,
          `Topped up ${fmt(num(b.topped_up_balance))} · Granted ${fmt(num(b.granted_balance))}${j.is_available === false ? " · Balance too low, calls will fail" : ""}`,
        ),
        ...recordBalance("deepseek", amount),
      },
    };
  } catch (e: any) {
    return { ...base, status: "error", source, error: e.message };
  }
}

/** Kimi 开放平台余额：https://platform.kimi.com/docs/api/balance
 *  国内站（platform.kimi.com / moonshot.cn，人民币）和国际站（.ai，美元）的 Key 不通用 */
export async function kimiSnapshot(cfg: Config): Promise<ProviderSnapshot> {
  const base: ProviderSnapshot = { id: "kimi", name: tr("Kimi 开放平台", "Kimi Open Platform"), kind: "balance", status: "notConfigured", windows: [], updatedAt: now() };
  const found = findKey(cfg, "kimi");
  if (!found) return { ...base, error: tr("没找到 API Key：tokenpet key kimi <key>", "No API key found: tokenpet key kimi <key>") };
  let lastErr = "";
  for (const host of ["https://api.moonshot.cn", "https://api.moonshot.ai"]) {
    const source = host.endsWith(".cn")
      ? tr(`Kimi 官方余额接口（国内站）· Key 来自${found.source}`, `Kimi official balance API (China) · key from ${found.source}`)
      : tr(`Kimi 官方余额接口（国际站）· Key 来自${found.source}`, `Kimi official balance API (international) · key from ${found.source}`);
    try {
      const j = await getJSON(`${host}/v1/users/me/balance`, found.key);
      const d = j.data ?? j;
      const amount = num(d.available_balance);
      const cash = num(d.cash_balance ?? 0);
      return {
        ...base,
        status: "ok",
        source,
        balance: {
          amount,
          currency: host.endsWith(".cn") ? "CNY" : "USD",
          detail: tr(
            `现金 ${fmt(cash)} · 代金券 ${fmt(num(d.voucher_balance ?? 0))}${cash < 0 ? " · 已欠费" : ""}${amount <= 0 ? " · 余额用完，调用会失败" : ""}`,
            `Cash ${fmt(cash)} · Vouchers ${fmt(num(d.voucher_balance ?? 0))}${cash < 0 ? " · In arrears" : ""}${amount <= 0 ? " · Balance used up, calls will fail" : ""}`,
          ),
          ...recordBalance("kimi", amount),
        },
      };
    } catch (e: any) {
      lastErr = e.message;
    }
  }
  return { ...base, status: "error", source: tr(`Kimi 官方余额接口 · Key 来自${found.source}`, `Kimi official balance API · key from ${found.source}`), error: lastErr };
}

/** Kimi Code 会员额度。官方没公开文档，结构按社区实测：
 *  usage = 每周总额度 {limit, used?, remaining, resetTime}
 *  limits[] = 滚动窗口 {window: {duration, timeUnit}, detail: {limit, used, remaining, resetTime}}
 *  看不懂的格式直接报错，不猜数 */
export function parseKimiCode(j: any): { windows: QuotaWindow[]; plan?: string } {
  const windows: QuotaWindow[] = [];
  const pct = (d: any) => {
    const limit = num(d.limit);
    if (limit <= 0) throw new Error(tr("额度上限是 0", "The quota limit is 0"));
    const used = d.used != null ? num(d.used) : limit - num(d.remaining);
    return Math.max(0, Math.min(100, (used / limit) * 100));
  };
  const reset = (d: any) => (d.resetTime ?? d.reset_time ?? d.resetAt ?? null) ? new Date(d.resetTime ?? d.reset_time ?? d.resetAt).toISOString() : null;
  for (const [i, l] of (j.limits ?? []).entries()) {
    const d = l.detail ?? l;
    const dur = Number(l.window?.duration ?? 0);
    const unit = String(l.window?.timeUnit ?? "");
    const minutes = /MINUTE/.test(unit) ? dur : /HOUR/.test(unit) ? dur * 60 : /DAY/.test(unit) ? dur * 1440 : null;
    const label = minutes === 300 ? windowLabel.fiveHour() : minutes ? (minutes % 1440 === 0 ? windowLabel.days(minutes / 1440) : windowLabel.hours(Math.round(minutes / 60))) : windowLabel.other();
    windows.push({ id: `limit-${i}`, label, usedPercent: pct(d), resetsAt: reset(d), windowMinutes: minutes });
  }
  if (j.usage && (j.usage.limit != null)) {
    windows.push({ id: "weekly", label: windowLabel.weekly(), usedPercent: pct(j.usage), resetsAt: reset(j.usage), windowMinutes: 10080 });
  }
  if (!windows.length) throw new Error(tr(`返回格式变了，没找到 usage / limits（字段：${Object.keys(j ?? {}).join(", ")}）`, `The response format changed: no usage / limits (fields: ${Object.keys(j ?? {}).join(", ")})`));
  const level = String(j.user?.membership?.level ?? "");
  // 档位名照接口原样显示（去掉 LEVEL_ 前缀），不自己对应价格，免得对错
  const plan = level ? level.replace(/^LEVEL_/, "") : undefined;
  return { windows: windows.slice(0, 4), plan };
}

export async function kimiCodeSnapshot(cfg: Config): Promise<ProviderSnapshot> {
  const base: ProviderSnapshot = { id: "kimi-code", name: "Kimi Code", kind: "subscription", status: "notConfigured", windows: [], updatedAt: now() };
  const found = findKey(cfg, "kimiCode");
  if (!found) return { ...base, error: tr("没找到 Kimi Code Key：tokenpet key kimi-code <sk-kimi-…>", "No Kimi Code key found: tokenpet key kimi-code <sk-kimi-…>") };
  const source = tr(`Kimi Code 用量接口（官方未公开）· Key 来自${found.source}`, `Kimi Code usage API (unofficial) · key from ${found.source}`);
  try {
    // 社区反馈不带 KimiCLI 的 User-Agent 会 404
    const j = await getJSON("https://api.kimi.com/coding/v1/usages", found.key, "KimiCLI/1.6");
    const { windows, plan } = parseKimiCode(j);
    return { ...base, status: "ok", source, windows, plan };
  } catch (e: any) {
    const hint = /401|403/.test(e.message) && !found.key.startsWith("sk-kimi-") ? tr("（Kimi Code 要用 sk-kimi- 开头的会员 Key，开放平台的 Key 不行）", " (Kimi Code needs a membership key starting with sk-kimi-; Open Platform keys won’t work)") : "";
    return { ...base, status: "error", source, error: e.message + hint };
  }
}

// API 标价表：来自 models.dev，缓存 24 小时；拉不到就用旧缓存
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_DIR } from "./config";

export interface Price {
  input: number; // 美元 / 百万 token
  output: number;
  cacheRead: number;
  cacheWrite: number; // 5 分钟缓存写入
  tiers: { size: number; input: number; output: number; cacheRead: number; cacheWrite: number }[];
}

const PATH = join(CACHE_DIR, "models.dev.json");
const TTL = 24 * 3600 * 1000;

let table: Record<string, Record<string, Price>> | null = null;

function toPrice(c: any): Price | null {
  if (!c || typeof c.input !== "number" || typeof c.output !== "number") return null;
  return {
    input: c.input,
    output: c.output,
    cacheRead: c.cache_read ?? c.input,
    cacheWrite: c.cache_write ?? c.input,
    tiers: (c.tiers ?? [])
      .filter((t: any) => t?.tier?.type === "context" && typeof t.tier.size === "number")
      .map((t: any) => ({
        size: t.tier.size,
        input: t.input,
        output: t.output,
        cacheRead: t.cache_read ?? t.input,
        cacheWrite: t.cache_write ?? t.input,
      }))
      .sort((a: any, b: any) => a.size - b.size),
  };
}

export async function loadPricing() {
  let raw: any = null;
  const fresh = existsSync(PATH) && Date.now() - statSync(PATH).mtimeMs < TTL;
  if (!fresh) {
    try {
      const res = await fetch("https://models.dev/api.json", { signal: AbortSignal.timeout(20000) });
      if (res.ok) {
        const text = await res.text();
        raw = JSON.parse(text);
        writeFileSync(PATH, text);
      }
    } catch {}
  }
  if (!raw && existsSync(PATH)) raw = JSON.parse(readFileSync(PATH, "utf8"));
  _setPricingRaw(raw);
}

/** 把 models.dev 的原始数据整理成价格表（测试也用它直接塞数据） */
export function _setPricingRaw(raw: any) {
  table = {};
  for (const [prov, v] of Object.entries<any>(raw ?? {})) {
    const models: Record<string, Price> = {};
    for (const [id, m] of Object.entries<any>(v?.models ?? {})) {
      const p = toPrice(m?.cost);
      if (p) models[id] = p;
    }
    table[prov] = models;
  }
}

export type PriceVendor = "openai" | "anthropic" | "google" | "xai";

/** 按模型名猜是哪家的（Antigravity 一个工具里混着 Gemini、Claude、GPT） */
export function vendorOf(model: string): PriceVendor | null {
  const m = model.toLowerCase();
  if (/claude|opus|sonnet|haiku/.test(m)) return "anthropic";
  if (/gemini|gemma/.test(m)) return "google";
  if (/gpt|^o\d|codex/.test(m)) return "openai";
  if (/grok/.test(m)) return "xai";
  return null;
}

/** 日志里的模型名可能带日期后缀、厂商前缀或档位后缀，逐步放宽去匹配 */
export function priceFor(provider: PriceVendor, model: string): Price | null {
  const models = table?.[provider];
  if (!models || !model) return null;
  const cands = new Set<string>();
  let m = model.toLowerCase().replace(/^(openai|anthropic|google|xai)\//, "");
  cands.add(m);
  cands.add(m.replace(/-\d{8}$/, "")); // claude-xxx-20250101
  cands.add(m.replace(/\./g, "-"));
  cands.add(m.replace(/-(latest|preview)$/, ""));
  cands.add(m.replace(/-(high|medium|low|thinking|n)$/, "")); // Antigravity 的档位后缀
  cands.add(m.replace(/-build$/, "")); // Grok Build 的 grok-4.7-build 按同名 API 模型算
  for (const c of [...cands]) cands.add(c.replace(/\./g, "-"));
  for (const c of cands) if (models[c]) return models[c];
  return null;
}

/** 按单次请求的上下文长度选价格档 */
export function tierFor(p: Price, contextTokens: number) {
  let cur = { input: p.input, output: p.output, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite };
  for (const t of p.tiers) if (contextTokens > t.size) cur = t;
  return cur;
}

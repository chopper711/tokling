// Antigravity 额度：直接问 Antigravity 自带的命令行 agy。
// `agy -p /usage --output-format json` 是它内置的斜杠命令，不跑模型、不耗 token，
// 返回每组模型（Gemini / Claude 和 GPT）的 5 小时和每周剩余比例、重置时间。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { augmentedPath, DATA_DIR, HOME, which, type Config } from "../config";
import type { ProviderSnapshot, QuotaWindow } from "../types";
import { summarize } from "../summarize";
import { scanAntigravityRecs } from "./antigravity-logs";
import { tr, windowLabel } from "../i18n";

function findAgy(): string | null {
  const win = process.platform === "win32";
  const candidates = [
    which(win ? "agy.exe" : "agy"),
    join(HOME, ".local", "bin", win ? "agy.exe" : "agy"),
    win ? join(process.env.LOCALAPPDATA ?? "", "Programs", "Antigravity", "bin", "agy.exe") : "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
  ];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

function runAgyUsage(bin: string, timeoutMs = 90000): Promise<any> {
  return new Promise((resolve, reject) => {
    // 在小助手自己的目录里跑，免得 agy 把用户当前目录当成工作区
    const p = spawn(bin, ["-p", "/usage", "--output-format", "json"], {
      cwd: DATA_DIR,
      env: { ...process.env, PATH: augmentedPath() },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (err += c));
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error(tr("agy 超时", "agy timed out")));
    }, timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error((err || out).trim().split("\n").at(-1) || tr("agy 输出看不懂", "Couldn’t understand agy’s output")));
      }
    });
  });
}

const GROUP: [RegExp, string][] = [
  [/gemini/i, "Gemini"],
  [/claude|gpt/i, "Claude/GPT"],
];

/** agy /usage 的 JSON 转成额度窗口；格式不对直接报错，不猜 */
export function parseAgyUsage(j: any): QuotaWindow[] {
  if (j?.status && j.status !== "SUCCESS") throw new Error(tr(`agy 返回 ${j.status}`, `agy returned ${j.status}`));
  const groups: any[] = j?.command?.data?.groups ?? [];
  const out: QuotaWindow[] = [];
  for (const g of groups) {
    const short = GROUP.find(([re]) => re.test(g.name ?? ""))?.[1] ?? String(g.name ?? tr("模型", "Model"));
    for (const b of g.buckets ?? []) {
      const remain = Number(b.remaining_fraction);
      if (!Number.isFinite(remain)) continue;
      const w = String(b.window ?? b.id ?? "");
      const mins = /5h/.test(w) ? 300 : /week/.test(w) ? 10080 : null;
      out.push({
        id: `antigravity-${b.id ?? `${short}-${w}`}`,
        label: mins === 10080 ? windowLabel.scopedWeekly(short) : `${short} ${mins === 300 ? windowLabel.fiveHour() : b.name ?? w}`,
        usedPercent: Math.max(0, Math.min(100, (1 - remain) * 100)),
        resetsAt: b.reset_time ? new Date(b.reset_time).toISOString() : null,
        windowMinutes: mins,
      });
    }
  }
  if (!out.length) throw new Error(tr(`agy /usage 的格式变了（字段：${Object.keys(j?.command?.data ?? j ?? {}).join(", ")}）`, `agy /usage changed format (fields: ${Object.keys(j?.command?.data ?? j ?? {}).join(", ")})`));
  // 每组先 5 小时再本周，和手机上的排法一致
  return out.sort((a, b) => a.label.split(" ")[0].localeCompare(b.label.split(" ")[0]) || (a.windowMinutes ?? 0) - (b.windowMinutes ?? 0));
}

export async function antigravitySnapshot(cfg: Config): Promise<ProviderSnapshot> {
  const base: ProviderSnapshot = {
    id: "antigravity",
    name: "Antigravity",
    kind: "subscription",
    status: "notConfigured",
    windows: [],
    monthlyPriceUSD: cfg.monthlyPriceUSD.antigravity,
    updatedAt: new Date().toISOString(),
  };
  // 本地会话库里的 token 用量（不依赖 agy 命令，读不到就不带）
  let usage: ProviderSnapshot["usage"];
  try {
    const recs = scanAntigravityRecs();
    if (recs.length) usage = summarize(recs, "auto");
  } catch {}
  if (usage) base.usage = usage;
  const bin = findAgy();
  if (!bin) return { ...base, error: tr("没找到 Antigravity 的命令行工具。打开 Antigravity →「设置」→ 安装命令行工具，装好后回来点刷新", "Antigravity CLI not found. Open Antigravity → Settings → Install command line tool, then come back and click Refresh.") };
  const source = tr("Antigravity 自带命令 agy /usage", "Antigravity’s built-in agy /usage");
  try {
    const windows = parseAgyUsage(await runAgyUsage(bin));
    return { ...base, status: "ok", source, windows };
  } catch (e: any) {
    const msg = String(e.message ?? e);
    return { ...base, status: "error", source, error: /auth|login|sign in|expired/i.test(msg) ? tr(`Antigravity 没登录或登录过期：${msg}`, `Antigravity isn’t signed in or the sign-in expired: ${msg}`) : msg };
  }
}

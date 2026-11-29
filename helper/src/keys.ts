// 找 API Key：先用 tokenpet key 手动填的，再找环境变量和本机其它工具里已经存好的。
// 只在本机读，只发给对应服务的官方接口；snapshot 里只带"从哪来的"，不带 Key 本身。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config";
import { HOME } from "./config";
import { tr } from "./i18n";

export type KeyName = "deepseek" | "kimi" | "kimiCode";
export interface FoundKey {
  key: string;
  source: string; // 给人看："手动填写" "DeepSeek Harness" "环境变量 DEEPSEEK_API_KEY"
}

function readEnvFile(path: string, name: string): string | undefined {
  try {
    const m = readFileSync(path, "utf8").match(new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?([^"'\\s#]+)`, "m"));
    return m?.[1];
  } catch {
    return undefined;
  }
}

function kimiCodeCliToken(): string | undefined {
  const home = process.env.KIMI_CODE_HOME ?? join(HOME, ".kimi-code");
  const p = join(home, "credentials", "kimi-code.json");
  if (!existsSync(p)) return undefined;
  try {
    const j = JSON.parse(readFileSync(p, "utf8"));
    return j.access_token ?? j.accessToken ?? undefined;
  } catch {
    return undefined;
  }
}

export function findKey(cfg: Config, name: KeyName): FoundKey | undefined {
  const manual = cfg.apiKeys[name];
  if (manual) return { key: manual, source: tr("手动填写", "entered manually") };
  const env = (v: string) => (process.env[v] ? { key: process.env[v]!, source: tr(`环境变量 ${v}`, `environment variable ${v}`) } : undefined);
  switch (name) {
    case "deepseek": {
      const fromHarness = readEnvFile(join(HOME, ".dsh", ".env"), "DEEPSEEK_API_KEY");
      return env("DEEPSEEK_API_KEY") ?? (fromHarness ? { key: fromHarness, source: "DeepSeek Harness" } : undefined);
    }
    case "kimi":
      return env("MOONSHOT_API_KEY") ?? env("KIMI_API_KEY");
    case "kimiCode": {
      const t = kimiCodeCliToken();
      return env("KIMI_CODE_API_KEY") ?? (t ? { key: t, source: tr("Kimi Code CLI 登录", "Kimi Code CLI sign-in") } : undefined);
    }
  }
}

// 小助手自己有没有新版本：定时读一份公开的 latest.json，有新的就在面板上提示、顺带告诉手机
// 只发一个不带任何账号、设备信息的 GET；地址没配就什么都不做
import { compareVersions, VERSION } from "./version";

/**
 * 默认去哪查新版本：官网（GitHub Pages，仓库 chopper711/tokenpet）上的 latest.json，发版时更新它。
 * 本机测试可以用环境变量 TOKENPET_UPDATE_URL 或 ~/.tokenpet/config.json 里的 updateUrl 覆盖
 */
export const DEFAULT_UPDATE_URL = "https://chopper711.github.io/tokenpet/helper/latest.json";

/** latest.json 的格式 */
export interface UpdateManifest {
  version: string;
  /** 这一版改了什么，一句话 */
  notes?: string;
  /** 各平台的安装包地址，没有就用 url */
  mac?: string;
  win?: string;
  /** 下载页 */
  url?: string;
}

/** 有新版本时给面板和手机的信息 */
export interface HelperUpdate {
  version: string;
  notes?: string;
  /** 这台电脑该下哪个 */
  url?: string;
}

const CHECK_EVERY_MS = 12 * 60 * 60_000;
/** 启动后等一会儿再查，别跟首次拉额度挤在一起 */
const FIRST_DELAY_MS = 30_000;

/** 只认 http(s) 地址，防止清单里塞别的协议让电脑去“打开” */
function safeUrl(u: unknown): string | undefined {
  if (typeof u !== "string") return undefined;
  try {
    const p = new URL(u);
    return p.protocol === "https:" || p.protocol === "http:" ? p.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** 从清单里挑出比当前版本新的那条；不新、格式不对都返回 null */
export function pickUpdate(m: unknown, current = VERSION, platform: string = process.platform): HelperUpdate | null {
  if (!m || typeof m !== "object") return null;
  const o = m as Record<string, unknown>;
  if (typeof o.version !== "string" || !/^v?\d+(\.\d+){0,2}/.test(o.version.trim())) return null;
  if (compareVersions(o.version, current) <= 0) return null;
  const url = (platform === "darwin" ? safeUrl(o.mac) : platform === "win32" ? safeUrl(o.win) : undefined) ?? safeUrl(o.url);
  const notes = typeof o.notes === "string" ? o.notes.slice(0, 200) : undefined;
  return { version: o.version.trim().replace(/^v/i, ""), ...(notes ? { notes } : {}), ...(url ? { url } : {}) };
}

export class UpdateChecker {
  private latest: HelperUpdate | null = null;
  private checkedAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private url: () => string) {}

  get available(): HelperUpdate | null {
    return this.latest;
  }

  get lastCheckedAt(): number {
    return this.checkedAt;
  }

  get enabled(): boolean {
    return !!safeUrl(this.url());
  }

  start() {
    if (this.timer) return;
    setTimeout(() => this.check().catch(() => {}), FIRST_DELAY_MS);
    this.timer = setInterval(() => this.check().catch(() => {}), CHECK_EVERY_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 查一次。网络不通、清单坏了都保留上一次的结果 */
  async check(): Promise<HelperUpdate | null> {
    const url = safeUrl(this.url());
    if (!url) return (this.latest = null);
    const r = await fetch(url, {
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: "application/json", "User-Agent": `TokenPet-Helper/${VERSION}` },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    this.latest = pickUpdate(await r.json());
    this.checkedAt = Date.now();
    if (this.latest) console.log(`⬆️ 小助手有新版本 ${this.latest.version}`);
    return this.latest;
  }
}

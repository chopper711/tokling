// 多语言（中文 + 英文）。不用 i18n 库：要出给人看的文字一律写成 tr("中文", "English")。
//
// 用哪种语言靠“当前语言”决定，存在 AsyncLocalStorage 里：
// - 手机、面板的请求：server.ts 按请求头 Accept-Language 包一层 withLang，回复里的文字跟着请求走（没带当中文，兼容老版本 App）
// - 不是直接回请求的（事件流、对话里后来补的说明、后台刷新出的报错）：调用方用 withLang(deviceLang(设备 id)) 包，
//   或者什么都不包，落到 fallbackLang：最近一次带了语言的手机用的语言，没有就用电脑的系统语言
// 每台手机最近一次的语言记在配置文件的 devices[].lang 里（见 server.ts 的 deviceFor）
// - 后台刷出来、大家共用的缓存（额度快照、服务状态、会话事件）：用 bilingual 包着生成，中英两份都写，
//   回复前 resolveText / resolveDeep 换成那次请求的语言。手机切了语言下一次取就是新语言，几台手机语言不同也互不影响
import { AsyncLocalStorage } from "node:async_hooks";

export type Lang = "zh" | "en";

/** "both"：两种语言都写进去，等回给手机、面板时再挑（见 bilingual） */
const store = new AsyncLocalStorage<Lang | "both">();

/** 没有当前语言时用什么：Helper 启动后换成“最近用过的手机的语言，再不行用系统语言” */
let fallback: () => Lang = () => systemLang();

export function setFallbackLang(fn: () => Lang): void {
  fallback = fn;
}

export function currentLang(): Lang {
  const l = store.getStore();
  return l === "both" || !l ? fallback() : l;
}

// 双语文字的记号：\u0002中文\u0003English\u0004。用控制字符，正常文字里不会出现
const BI_OPEN = "\u0002", BI_MID = "\u0003", BI_CLOSE = "\u0004";
const BI_RE = /\u0002([^\u0002\u0003\u0004]*)\u0003([^\u0002\u0003\u0004]*)\u0004/g;

/** 按当前语言挑一句 */
export function tr(zh: string, en: string): string {
  if (store.getStore() === "both") return zh === en ? zh : BI_OPEN + zh + BI_MID + en + BI_CLOSE;
  return currentLang() === "en" ? en : zh;
}

/**
 * 两种语言都写：后台刷新额度时用。刷出来的快照会缓存、给所有手机和面板共用，
 * 用哪种语言写都不对（手机切了语言要等下一轮刷新才变，两台手机语言不同还会来回跳）。
 * 回复前用 resolveText / resolveDeep 换成那次请求的语言
 */
export function bilingual<T>(fn: () => T): T {
  return store.run("both", fn);
}

/** 把双语记号换成当前语言；嵌套的（一句里套着另一句）从里往外换 */
export function resolveText(s: string): string {
  if (!s.includes(BI_OPEN)) return s;
  const en = currentLang() === "en";
  let prev = "";
  while (prev !== s) {
    prev = s;
    s = s.replace(BI_RE, (_, zh, e) => (en ? e : zh));
  }
  return s;
}

/** 一整个对象（快照）里的字符串都换成当前语言 */
export function resolveDeep<T>(v: T): T {
  if (typeof v === "string") return resolveText(v) as T;
  if (Array.isArray(v)) return v.map(resolveDeep) as T;
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = resolveDeep(x);
    return o as T;
  }
  return v;
}

/** 在指定语言下跑一段代码；里面起的定时器、Promise、子进程回调都继承这个语言 */
export function withLang<T>(lang: Lang, fn: () => T): T {
  return store.run(lang, fn);
}

/** 跳出当前语言跑：长期存在的定时器、后台任务用它起，免得一直沿用某次请求的语言 */
export function detached<T>(fn: () => T): T {
  return store.exit(fn);
}

/** 解析 Accept-Language：取第一个语言，zh 开头（简繁都算）是中文，其他都是英文；没带或空返回 null */
export function parseLang(header: string | null | undefined): Lang | null {
  const first = (header ?? "").split(",")[0]?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!first || first === "*") return null;
  return first.startsWith("zh") ? "zh" : "en";
}

/** 请求的语言：没带 Accept-Language 当中文（老版本 App 不带，它只有中文） */
export function requestLang(req: Request): Lang {
  return parseLang(req.headers.get("accept-language")) ?? "zh";
}

let sys: Lang | null = null;
let chosen: Lang | null = null;

/** 用户在面板上手动选的电脑端语言（配置里的 lang），null 是跟随系统 */
export function setChosenLang(lang: Lang | null): void {
  chosen = lang;
}

/** 电脑这边用的语言：用户在面板上选过就用选的，否则看系统语言。环境变量 TOKENPET_LANG 可以指定（测试、调试用） */
export function systemLang(): Lang {
  const forced = parseLang(process.env.TOKENPET_LANG);
  if (forced) return forced;
  if (chosen) return chosen;
  if (sys) return sys;
  sys = detectSystemLang();
  return sys;
}

/** 操作系统当前的显示语言，不看面板上选的、也不缓存：面板“跟随系统”每次打开时现查，改了系统语言不用重启小助手 */
export function osLang(): Lang {
  return parseLang(process.env.TOKENPET_LANG) ?? (sys = detectSystemLang());
}

function detectSystemLang(): Lang {
  // Mac：从菜单栏应用启动时没有 LANG，读系统的首选语言
  if (process.platform === "darwin") {
    try {
      const r = Bun.spawnSync(["defaults", "read", "-g", "AppleLanguages"], { stdout: "pipe", stderr: "ignore", windowsHide: true });
      const m = r.stdout.toString().match(/"?([A-Za-z]{2,3}[-_A-Za-z]*)"?/);
      if (m) return m[1]!.toLowerCase().startsWith("zh") ? "zh" : "en";
    } catch {}
  }
  // Windows：没有 LANG，Intl 给的是“区域格式”（英文界面配中国区域会误判成中文），要读显示语言
  if (process.platform === "win32") {
    try {
      const r = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-Command", "[Globalization.CultureInfo]::CurrentUICulture.Name"], { stdout: "pipe", stderr: "ignore", windowsHide: true });
      const name = r.stdout.toString().trim();
      if (name) return name.toLowerCase().startsWith("zh") ? "zh" : "en";
    } catch {}
  }
  for (const v of [process.env.LC_ALL, process.env.LC_MESSAGES, process.env.LANG]) {
    if (v && v !== "C" && v !== "POSIX") return v.toLowerCase().startsWith("zh") ? "zh" : "en";
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith("zh") ? "zh" : "en";
  } catch {
    return "en";
  }
}

/** 中文顿号、英文逗号 */
export function joinList(items: string[]): string {
  return items.join(tr("、", ", "));
}

/** 一张“键 → [中文, English]”的表，读的时候按当前语言出（属性是 getter，可以当普通对象用） */
export function localized<K extends string>(m: Record<K, readonly [string, string]>): Record<K, string> {
  const o = {} as Record<K, string>;
  for (const k of Object.keys(m) as K[]) Object.defineProperty(o, k, { enumerable: true, get: () => tr(m[k][0], m[k][1]) });
  return o;
}

// ───── 额度窗口的名字 ─────
// 快照是后台刷新出来、还会落盘缓存的，名字可能是另一种语言；回给手机、面板前用 relabel 换成当前语言

export const windowLabel = {
  fiveHour: () => tr("5 小时", "5-hour"),
  weekly: () => tr("本周", "Weekly"),
  /** “Opus 本周” / “Opus weekly” */
  scopedWeekly: (scope: string) => tr(`${scope} 本周`, `${scope} weekly`),
  /** “Gemini 5 小时” 这类：前面是模型名，后面是窗口 */
  scoped: (scope: string, win: string) => `${scope} ${win}`,
  hours: (n: number) => tr(`${n} 小时`, `${n}-hour`),
  days: (n: number) => tr(`${n} 天`, `${n}-day`),
  monthly: () => tr("本月", "Monthly"),
  other: () => tr("窗口", "Window"),
};

/** 认出两种语言写的窗口名，换成当前语言；认不出的原样返回 */
export function relabel(label: string): string {
  const one = (s: string): string | null => {
    if (s === "5 小时" || s === "5-hour") return windowLabel.fiveHour(); // i18n-ok 认旧名字用
    if (s === "本周" || s === "Weekly" || s === "weekly") return windowLabel.weekly(); // i18n-ok
    if (s === "窗口" || s === "Window") return windowLabel.other(); // i18n-ok
    if (s === "本月" || s === "Monthly") return windowLabel.monthly(); // i18n-ok
    const h = s.match(/^(\d+)(?: 小时|-hour)$/); // i18n-ok
    if (h) return windowLabel.hours(Number(h[1]));
    const d = s.match(/^(\d+)(?: 天|-day)$/); // i18n-ok
    if (d) return windowLabel.days(Number(d[1]));
    return null;
  };
  const whole = one(label);
  if (whole) return whole;
  // “<范围> <窗口>”：范围是模型名，不翻
  const sp = label.lastIndexOf(" ");
  if (sp > 0) {
    let tail = label.slice(sp + 1);
    let head = label.slice(0, sp);
    // “5 小时” 本身带空格
    if (/^(小时|天)$/.test(tail) && head.lastIndexOf(" ") >= 0) { // i18n-ok
      tail = head.slice(head.lastIndexOf(" ") + 1) + " " + tail;
      head = head.slice(0, head.lastIndexOf(" "));
    }
    const t = one(tail);
    if (t) return currentLang() === "en" && (tail === "本周" || tail === "Weekly" || tail === "weekly") ? windowLabel.scopedWeekly(head) : windowLabel.scoped(head, t); // i18n-ok
  }
  return label;
}

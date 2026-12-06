// 配置和本地状态，存在 ~/.tokenpet/
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { delimiter, join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import type { ControlScope } from "./types";
import { newRelayConfig, type RelayConfig } from "./relay";

export const HOME = homedir();
export const DATA_DIR = process.env.TOKENPET_HOME ?? join(HOME, ".tokenpet");
export const CACHE_DIR = join(DATA_DIR, "cache");
const CONFIG_PATH = join(DATA_DIR, "config.json");

/** 手机拿到的遥控权限：pub 是手机公钥，key 是派生出来的密钥，都是 base64url */
export interface DeviceControl {
  pub: string;
  key: string;
  grantedAt: string;
  /** approve 只能批准操作；full 还能发起对话。老记录没有这个字段，读的时候按 approve */
  scope: ControlScope;
}

export interface PairedDevice {
  /** 设备的固定编号，断开、授权都按它找（名字会重复） */
  id: string;
  token: string;
  name: string;
  pairedAt: string;
  /** 手机上 Tokling 的固定编号，重复配对时靠它认出是同一台；老版本 App 配的没有 */
  installId?: string;
  /** 最近一次来取数据的时间，面板上显示“多久前在用” */
  lastSeenAt?: string;
  /** 这台手机最近一次请求带的语言（Accept-Language），事件流、后来补的说明按它出；老版本 App 不带就没有 */
  lang?: "zh" | "en";
  control?: DeviceControl;
}

/** 手机遥控批准电脑上的 AI 操作 */
export interface ControlConfig {
  /** 总开关 */
  enabled: boolean;
  /** 是否装了 Claude Code 的钩子 */
  hook: boolean;
  /** 手动加进来的项目目录 */
  extraProjects: string[];
  /** 不想让手机看到的项目目录 */
  hiddenProjects: string[];
}

/** 中转配置：编号、密钥缺了或格式不对就重新生成（重新生成后要在手机上连一次同一个 Wi-Fi 才能拿到新编号） */
export function normalizeRelay(raw: any): RelayConfig {
  const fresh = newRelayConfig();
  const ok = (x: unknown, re: RegExp) => typeof x === "string" && re.test(x);
  if (!raw || typeof raw !== "object") return fresh;
  const id = ok(raw.id, /^[A-Za-z0-9_-]{16,64}$/) ? raw.id : fresh.id;
  const secret = ok(raw.secret, /^[A-Za-z0-9_-]{32,128}$/) ? raw.secret : fresh.secret;
  // 默认打开：老配置还没被默认打开过的，打开一次（之后用户关了就保持关）
  const r: RelayConfig = { enabled: raw.enabled === true || raw.defaultOn !== true, defaultOn: true, id, secret };
  if (typeof raw.url === "string" && /^https?:\/\//.test(raw.url)) r.url = raw.url;
  return r;
}

export interface Config {
  hostId: string;
  hostName: string;
  port: number;
  devices: PairedDevice[];
  apiKeys: {
    deepseek?: string;
    kimi?: string; // Kimi 开放平台（Moonshot）
    kimiCode?: string; // Kimi Code 会员
  };
  /** 手动指定订阅月费（美元），覆盖自动识别，比如 { "antigravity": 20 } */
  monthlyPriceUSD: Record<string, number>;
  /** 拿不到档位的订阅由用户自己选，比如 { "antigravity": "pro" }，月费跟着档位算 */
  plans: Record<string, string>;
  /** 关掉某个服务，比如 { "antigravity": false } */
  enabled: Record<string, boolean>;
  /** 第一次启动时检测过电脑上有哪些工具（没有的已经关掉），只做一次 */
  toolsDetected?: boolean;
  /** 允许读钥匙串里 Cursor 的加密登录（Cursor 3.27 起令牌加了密；第一次读会弹系统授权框）。默认关 */
  cursorKeychain?: boolean;
  /** 自动去各家拉额度的间隔（分钟）：5 / 10 / 20。拉太勤会被限流，进度条就读不到了 */
  refreshMinutes: number;
  /** 会话状态往手机发多少内容：tool 只发工具和状态 / project 加文件夹名和动作类别（默认）/ detail 加命令摘要、文件名、标题 */
  contentLevel: "tool" | "project" | "detail";
  /** 查小助手新版本的地址（latest.json）。不填用内置的，填 "" 以外的空白也算不查 */
  updateUrl?: string;
  /** 手机遥控，默认全关 */
  control: ControlConfig;
  /** 电脑端界面语言（面板、菜单栏、托盘、电脑上的弹窗）：用户手动选的，没有就跟随系统 */
  lang?: "zh" | "en";
  /** 电脑面板的配色：用户手动选的，没有就跟随系统 */
  theme?: "light" | "dark";
  /** 面板顶部“打开开机自动运行”的提示点过“不用”了 */
  autostartHintDismissed?: boolean;
  /** 面板上各块的顺序和隐藏了哪些，用户在面板的「自定义」里改 */
  panelLayout?: PanelLayout;
  /** 经中转服务器在外网连这台电脑（默认关）；编号和密钥第一次读配置时生成 */
  relay: RelayConfig;
}

/** 面板上能自定义的块 */
export const PANEL_MODULES = ["quota", "live", "phones", "control", "services", "settings"] as const;
export type PanelModule = (typeof PANEL_MODULES)[number];
export interface PanelLayout {
  order: PanelModule[];
  hidden: PanelModule[];
}

/** 把存的（或面板传来的）布局整理干净：认不得的去掉，漏掉的按默认顺序补在后面 */
export function normalizeLayout(raw: unknown): PanelLayout {
  const r = (raw && typeof raw === "object" ? raw : {}) as { order?: unknown; hidden?: unknown };
  const known = (a: unknown) => (Array.isArray(a) ? a : []).filter((x, i, arr): x is PanelModule => (PANEL_MODULES as readonly unknown[]).includes(x) && arr.indexOf(x) === i);
  const order = known(r.order);
  for (const m of PANEL_MODULES) if (!order.includes(m)) order.push(m);
  return { order, hidden: known(r.hidden) };
}

export const CONTENT_LEVELS = ["tool", "project", "detail"] as const;

export const REFRESH_CHOICES = [5, 10, 20];
/** 面板上能选的电脑端语言：auto 是跟随系统（配置里不写 lang） */
export const PANEL_LANGS: readonly string[] = ["auto", "zh", "en"];
export type PanelLang = "auto" | "zh" | "en";
/** 面板上能选的配色：auto 是跟随系统（配置里不写 theme） */
export const PANEL_THEMES: readonly string[] = ["auto", "light", "dark"];
export type PanelTheme = "auto" | "light" | "dark";

function defaults(): Config {
  return {
    hostId: randomUUID(),
    hostName: hostname().replace(/\.local$/, ""),
    port: 47615,
    devices: [],
    apiKeys: {},
    monthlyPriceUSD: {},
    plans: {},
    enabled: {},
    refreshMinutes: 10,
    contentLevel: "project",
    control: defaultControl(),
    relay: newRelayConfig(),
  };
}

function defaultControl(): ControlConfig {
  return { enabled: false, hook: false, extraProjects: [], hiddenProjects: [] };
}

/** 配置文件里的 control 可能缺字段或类型不对，缺什么补什么 */
function normalizeControl(raw: unknown): ControlConfig {
  const c = (raw && typeof raw === "object" ? raw : {}) as Partial<ControlConfig>;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    enabled: c.enabled === true,
    hook: c.hook === true,
    extraProjects: strings(c.extraProjects),
    hiddenProjects: strings(c.hiddenProjects),
  };
}

export function ensureDirs() {
  mkdirSync(CACHE_DIR, { recursive: true });
}

export function loadConfig(): Config {
  ensureDirs();
  if (!existsSync(CONFIG_PATH)) {
    const c = defaults();
    saveConfig(c);
    return c;
  }
  const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  // 老版本配对的设备没有 id，补上并写回文件，之后 id 就固定了
  let addedIds = false;
  const devices: PairedDevice[] = (Array.isArray(raw.devices) ? raw.devices : []).map((d: PairedDevice) => {
    // 授权范围只认 full，其他（老记录没有、写坏了）一律按 approve，宁可少给
    if (d.control) d = { ...d, control: { ...d.control, scope: d.control.scope === "full" ? "full" : "approve" } };
    if (d.id) return d;
    addedIds = true;
    return { ...d, id: newDeviceId() };
  });
  const c: Config = { ...defaults(), ...raw, devices, apiKeys: raw.apiKeys ?? {}, monthlyPriceUSD: raw.monthlyPriceUSD ?? {}, plans: raw.plans ?? {}, enabled: raw.enabled ?? {}, refreshMinutes: REFRESH_CHOICES.includes(raw.refreshMinutes) ? raw.refreshMinutes : 10, contentLevel: (CONTENT_LEVELS as readonly string[]).includes(raw.contentLevel) ? raw.contentLevel : "project", control: normalizeControl(raw.control), relay: normalizeRelay(raw.relay), lang: raw.lang === "zh" || raw.lang === "en" ? raw.lang : undefined, theme: raw.theme === "light" || raw.theme === "dark" ? raw.theme : undefined, cursorKeychain: raw.cursorKeychain === true };
  if (!c.lang) delete c.lang;
  if (!c.theme) delete c.theme;
  if (addedIds || !raw.relay?.id || !raw.relay?.secret || raw.relay?.defaultOn !== true) saveConfig(c);
  return c;
}

/** 测试时用别的端口：TOKENPET_PORT=47699 tokenpet serve（只在本次运行有效，不写进配置） */
export function portFor(c: Config) {
  const p = Number(process.env.TOKENPET_PORT);
  return Number.isInteger(p) && p > 0 ? p : c.port;
}

export function saveConfig(c: Config) {
  ensureDirs();
  writeFileSync(CONFIG_PATH, JSON.stringify(c, null, 2));
  try {
    chmodSync(CONFIG_PATH, 0o600); // 里面有令牌和 API Key
  } catch {}
}

export function newDeviceToken() {
  return randomBytes(24).toString("base64url");
}

export function newDeviceId(): string {
  return randomUUID();
}

export function configPath() {
  return CONFIG_PATH;
}

/** 从 launchd 启动时 PATH 很短，把常见的安装位置补上 */
export function augmentedPath() {
  const extra = [
    // 官方安装器（Claude Code、Cursor 等）把自动更新的新版装在 ~/.local/bin，优先于 Homebrew
    join(HOME, ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(HOME, ".bun/bin"),
    join(HOME, ".npm-global/bin"),
    "/usr/bin",
    "/bin",
  ];
  // Windows 的 PATH 用分号分隔，盘符里又带冒号，不能写死 ":"
  if (process.platform === "win32") {
    extra.splice(0, extra.length, join(HOME, ".local", "bin"), join(HOME, ".bun", "bin"), join(process.env.APPDATA ?? "", "npm"));
  }
  const cur = (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter(Boolean);
  return [...new Set([...cur, ...extra])].join(delimiter);
}

/** 返回 PATH（含 augmentedPath）里所有命中的可执行文件路径，按出现顺序去重 */
export function whichAll(cmd: string): string[] {
  // Windows 上命令带扩展名：codex.cmd、agy.exe
  const names = process.platform === "win32" && !/\.\w+$/.test(cmd) ? [`${cmd}.exe`, `${cmd}.cmd`, `${cmd}.bat`, cmd] : [cmd];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const dir of augmentedPath().split(delimiter)) {
    for (const n of names) {
      const p = join(dir, n);
      if (!seen.has(p) && existsSync(p)) {
        seen.add(p);
        out.push(p);
      }
    }
  }
  return out;
}

export function which(cmd: string): string | null {
  // Windows 上命令带扩展名：codex.cmd、agy.exe
  const names = process.platform === "win32" && !/\.\w+$/.test(cmd) ? [`${cmd}.exe`, `${cmd}.cmd`, `${cmd}.bat`, cmd] : [cmd];
  for (const dir of augmentedPath().split(delimiter)) {
    for (const n of names) {
      const p = join(dir, n);
      if (existsSync(p)) return p;
    }
  }
  return null;
}

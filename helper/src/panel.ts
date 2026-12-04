// 本机控制面板：Mac 菜单栏应用和 Windows 托盘打开的都是这一页
// 只接受本机访问；手机走 /v1 那一套，碰不到这里
import { autostartEnabled, autostartSupported, setAutostart } from "./autostart";
import { normalizeLayout, PANEL_LANGS, PANEL_MODULES, PANEL_THEMES, REFRESH_CHOICES, type PanelLang, type PanelLayout, type PanelTheme } from "./config";
import { staleDuplicates } from "./devices";
import type { Control } from "./control/index";
import { lanAddresses, runningFromTemp } from "./hostinfo";
import { hookOffTip, isKeychainDenied, npmTip, openLoginTerminal, SERVICE_INFO, toolInstall } from "./services";
import { localizeSnapshot } from "./snapshot";
import { tr, withLang } from "./i18n";
import { TOOL_NAME, TOOLS, type Snapshot, type SessionsState } from "./types";
import type { HelperUpdate } from "./update";
import { VERSION } from "./version";

export interface PanelHost {
  hostName: string;
  port: number;
  devices(): { id: string; name: string; pairedAt: string; lastSeenAt?: string }[];
  /** 按设备 id 断开（名字会重复，不能按名字删） */
  removeDevice(id: string): void;
  /** 删掉同名、一天没来过的重复记录，返回删了几条 */
  dedupeDevices(): number;
  /** 面板各块的顺序和隐藏 */
  layout(): PanelLayout;
  setLayout(l: PanelLayout): void;
  snapshot(): Snapshot | null;
  /** 这家最近一次读到的状态，没读过是 undefined（读过但电脑上没有的，快照里不发，不能当成还没读完） */
  providerStatus?(id: string): string | undefined;
  sessions(): SessionsState;
  lastRefreshAt(): number;
  refreshMinutes(): number;
  /** 电脑端语言：auto 跟随系统 */
  lang(): PanelLang;
  setLang(l: PanelLang): void;
  /** 面板配色：auto 跟随系统 */
  theme(): PanelTheme;
  setTheme(t: PanelTheme): void;
  activeRefreshMinutes(): number;
  setRefreshMinutes(m: number): void;
  refreshNow(): Promise<unknown>;
  newPairCode(): string;
  pairCodeLeftSec(): number;
  currentPairCode(): string;
  quit(): void;
  setEnabled(id: string, on: boolean): void;
  /** 允许读钥匙串里 Cursor 的加密登录（没实现的宿主当作关着） */
  cursorKeychain?(): boolean;
  setCursorKeychain?(on: boolean): void;
  /** Cursor 应用里的登录是不是加了密（加密的要开上面的开关才读得到） */
  cursorEncrypted?(): boolean;
  setKey(id: string, key: string): void;
  hasManualKey(id: string): boolean;
  isEnabled(id: string): boolean;
  /** 有新版本时的信息 */
  update(): HelperUpdate | null;
  /** 查新版本的地址配了没有 */
  updateEnabled(): boolean;
  /** 立刻查一次新版本 */
  checkUpdate(): Promise<HelperUpdate | null>;
  /** 遥控分区要的状态 */
  control(): ReturnType<Control["panelState"]>;
  /** 经中转在外网连这台电脑：开没开、连上没有 */
  relay(): { enabled: boolean; state: "off" | "connecting" | "online"; detail: string | null; url: string };
  setRelay(on: boolean): void;
  /** “打开开机自动运行”的提示是不是点过“不用” */
  autostartHintDismissed(): boolean;
  dismissAutostartHint(): void;
}

/** Mac 上第一次读 Claude 登录凭据前，提前告诉用户钥匙串会弹窗 */
const KEYCHAIN_BEFORE = () =>
  tr("第一次读取时 Mac 会弹出钥匙串窗口：输入开机密码并点「始终允许」", "The first time, your Mac shows a Keychain prompt: enter your login password and click Always Allow");

/** 用系统浏览器打开下载地址。地址只来自 latest.json，已经过滤成 http(s) */
function openInBrowser(url: string) {
  if (process.platform === "darwin") Bun.spawn(["open", url], { windowsHide: true });
  else if (process.platform === "win32") Bun.spawn(["rundll32", "url.dll,FileProtocolHandler", url], { windowsHide: true });
  else Bun.spawn(["xdg-open", url], { windowsHide: true });
}

const LOOPBACK = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

/**
 * 所有 /ui、/local/* 都先过这道门：只认本机来的；带了外站 Origin 的写操作一律拒绝，防止别的网页在浏览器里偷偷调本机接口。
 * Host 头也要是本机名加小助手监听的端口，GET 也查：防 DNS 重绑定（外站把自己的域名解析到 127.0.0.1 后，浏览器会当同源，读得到配对码）。
 * port 是小助手实际监听的端口。放行返回 null
 */
export function localOnly(req: Request, ip: string, port: number): Response | null {
  if (!LOOPBACK.includes(ip)) return json({ error: tr("只能在这台电脑上打开", "Only available on this computer") }, 403);
  let host = req.headers.get("host");
  if (host === null) {
    try {
      host = new URL(req.url).host;
    } catch {
      host = "";
    }
  }
  if (![`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host.toLowerCase())) return json({ error: "forbidden" }, 403);
  const origin = req.headers.get("origin");
  if (req.method !== "GET" && origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return json({ error: "forbidden" }, 403);
  return null;
}

/** 面板要的全部状态。导出给测试用；platform 也是给测试换的 */
export function panelState(h: PanelHost, platform: string = process.platform) {
  const raw = h.snapshot();
  // 服务名、额度窗口名换成这次请求的语言
  const s = raw ? localizeSnapshot(raw) : null;
  const ss = h.sessions();
  const control = h.control();
  const tools = control.tools ?? {};
  // 手机手动填的地址：不是默认端口就把端口带上
  const lanAddrs = lanAddresses().map((a) => (h.port && h.port !== 47615 ? `${a}:${h.port}` : a));
  return {
    hostName: h.hostName,
    port: h.port,
    version: VERSION,
    update: h.update(),
    updateEnabled: h.updateEnabled(),
    platform,
    lanAddrs,
    runningFromTemp: runningFromTemp(process.execPath, platform),
    autostartHintDismissed: h.autostartHintDismissed(),
    // 每台一行，按 id 断开；遥控授权也是按台给的，所以把遥控状态合到这里一起显示
    devices: h.devices().map((d) => {
      const c = (control.devices ?? []).find((x) => x.id === d.id);
      const seen = Date.parse(d.lastSeenAt ?? "") || 0;
      return {
        id: d.id,
        name: d.name,
        pairedAt: d.pairedAt,
        lastSeenAt: d.lastSeenAt ?? null,
        // 手机每分钟来拉一次数据，三分钟内来过就算在线；遥控事件连着也算
        online: !!c?.online || Date.now() - seen < 3 * 60_000,
        granted: !!c?.granted,
        scope: c?.scope ?? null,
      };
    }),
    /** 同一台手机重复连接留下的旧记录有几条，面板上给“清理”按钮 */
    dupes: staleDuplicates(h.devices()).length,
    layout: h.layout(),
    modules: PANEL_MODULES,
    pairCode: h.currentPairCode(),
    pairCodeLeftSec: h.pairCodeLeftSec(),
    refreshMinutes: h.refreshMinutes(),
    lang: h.lang(),
    theme: h.theme(),
    activeRefreshMinutes: h.activeRefreshMinutes(),
    refreshChoices: REFRESH_CHOICES,
    lastRefreshAt: h.lastRefreshAt() ? new Date(h.lastRefreshAt()).toISOString() : null,
    autostart: autostartSupported() ? autostartEnabled() : null,
    providers: (s?.providers ?? [])
      .filter((p) => p.status !== "notConfigured" && (p.status as string) !== "disabled")
      .map((p) => ({
        name: p.name,
        status: p.status,
        note: p.error ?? p.note ?? null,
        plan: p.plan ?? null,
        windows: p.windows.map((w) => ({ label: w.label, left: Math.max(0, Math.round(100 - w.usedPercent)), resetsAt: w.resetsAt })),
        balance: p.balance ? { amount: p.balance.amount, currency: p.balance.currency } : null,
      })),
    // 每家服务：开关、数据从哪来、读不到的原因和修法
    services: Object.keys(SERVICE_INFO).map((id) => {
      const info = SERVICE_INFO[id];
      const p = s?.providers.find((x) => x.id === id) ?? { id, name: info.name, status: h.isEnabled(id) ? "notConfigured" : "disabled", windows: [] as unknown[] } as any;
      const off = (p.status as string) === "disabled";
      const ok = p.status === "ok" && !p.error;
      // 这台电脑上根本没装命令行工具：给安装方法，不给“在终端里登录”
      const notInstalled = !!info.install && (tools as Record<string, { installed?: boolean }>)[info.install.tool]?.installed === false;
      // 小助手刚起来、这家还没读完。填 Key 的服务没配 Key 时快照里本来就没有它，不算没读完
      const notRead = !off && (!s || (!info.keyField && !s.providers.some((x) => x.id === id) && h.providerStatus?.(id) === undefined));
      // Cursor 的登录加了密（Cursor 3.27 起）：读钥匙串要用户自己同意，开关没开就先说怎么开
      const macCursor = id === "cursor" && platform === "darwin";
      const keychainOn = macCursor && !!h.cursorKeychain?.();
      const needKeychain = macCursor && !keychainOn && p.status === "notConfigured" && !!h.cursorEncrypted?.();
      // 关着、电脑上又没检测到（第一次启动时自动关掉的）：告诉用户要用就打开，打开后再给装法
      const offMissing = off && h.providerStatus?.(id) === "notConfigured";
      const problem = off
        ? offMissing
          ? info.keyField
            ? tr("还没填 Key。要用就打开开关，把 Key 填上", "No key yet. Turn it on and add your key to use it.")
            : tr("这台电脑上没检测到。要用就打开开关，会告诉你怎么装", "Not found on this computer. Turn it on to see how to install it.")
          : null
        : notRead
          ? tr("正在读取…", "Reading…")
          : needKeychain
            ? tr("Cursor 的登录存在钥匙串里，打开下面的开关才能读到", "Cursor keeps its sign-in in the Keychain. Turn on the switch below to read it.")
            : p.status === "notConfigured"
              ? info.setup ?? p.error ?? tr("没检测到", "Not found")
              : p.error ?? p.note ?? null;
      // Mac 上的 Claude：还没读过（第一次读会弹钥匙串）就先把怎么点说清楚；读失败时错误本身就是这句
      const tip = notRead && !notInstalled && id === "claude" && platform === "darwin" && !isKeychainDenied(problem) ? KEYCHAIN_BEFORE() : null;
      return {
        id: p.id,
        name: p.name,
        enabled: !off,
        ok,
        source: p.source ?? null,
        missing: offMissing || notRead || p.status === "notConfigured",
        problem,
        tip,
        // 有历史数据但登录过期时 status 还是 ok、error 有值，这时也要给修复按钮
        fix: !off && !ok && !notRead && !notInstalled ? info.fix ?? null : null,
        install: !off && !ok && !notRead && notInstalled ? { cmd: info.install!.cmd, npmTip: npmTip() } : null,
        keyField: info.keyField ?? false,
        keyLink: info.keyLink ? { label: info.keyLink.label, where: info.keyLink.where } : null,
        manualKey: info.keyField ? h.hasManualKey(p.id) : false,
        /** Mac 上 Cursor 的“读取钥匙串里的登录”开关 */
        keychain: macCursor ? { on: keychainOn } : null,
      };
    }),
    sessions: ss.sessions
      .filter((x) => x.state !== "gone" && x.state !== "idle")
      .slice(0, 6)
      .map((x) => ({ tool: x.tool, project: x.project ?? null, state: x.state, phase: x.phase ?? null, startedAt: x.turn?.startedAt ?? null })),
    today: ss.today,
    control,
    relay: h.relay(),
  };
}

export async function panelRoute(h: PanelHost, req: Request, url: URL, ip: string): Promise<Response | null> {
  const p = url.pathname;
  if (p !== "/ui" && !p.startsWith("/local/")) return null;
  const denied = localOnly(req, ip, h.port);
  if (denied) return denied;

  if (p === "/ui") return new Response(page().replace("__CHOSEN_LANG__", h.lang()).replace("__CHOSEN_THEME__", h.theme()), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  if (p === "/local/state") return json(panelState(h));
  if (req.method !== "POST") return json({ error: "not found" }, 404);
  const body: any = await req.json().catch(() => ({}));
  switch (p) {
    case "/local/refresh":
      await h.refreshNow().catch(() => {});
      return json(panelState(h));
    case "/local/settings":
      if (REFRESH_CHOICES.includes(body.refreshMinutes)) h.setRefreshMinutes(body.refreshMinutes);
      if (PANEL_LANGS.includes(body.lang)) h.setLang(body.lang);
      if (PANEL_THEMES.includes(body.theme)) h.setTheme(body.theme);
      if (body.dismissAutostartHint === true) h.dismissAutostartHint();
      if (body.layout !== undefined) h.setLayout(normalizeLayout(body.layout));
      if (typeof body.autostart === "boolean") {
        const err = setAutostart(body.autostart);
        if (err) return json({ error: err }, 400);
      }
      return json(panelState(h));
    case "/local/service": {
      const id = String(body.id ?? "");
      if (!SERVICE_INFO[id]) return json({ error: tr("没有这个服务", "No such service") }, 400);
      if (typeof body.enabled === "boolean") h.setEnabled(id, body.enabled);
      if (typeof body.key === "string") h.setKey(id, body.key.trim());
      if (id === "cursor" && typeof body.keychain === "boolean") h.setCursorKeychain?.(body.keychain);
      if (body.fix === true) {
        // 打开终端不等刷新：用户还没登录，现在刷新也没用
        const r = await openLoginTerminal(id);
        if (!r.ok) return json({ error: r.error, ...(r.cmd ? { cmd: r.cmd } : {}) }, 400);
        return json({ ...panelState(h), tip: r.tip });
      }
      await h.refreshNow().catch(() => {});
      return json(panelState(h));
    }
    case "/local/open-key-page": {
      // 只打开 SERVICE_INFO 里写死的地址，不接受网页传进来的网址
      const u = SERVICE_INFO[String(body.id ?? "")]?.keyLink?.url;
      if (!u) return json({ error: tr("没有这个服务", "No such service") }, 400);
      openInBrowser(u);
      return json({ ok: true });
    }
    case "/local/devices/remove":
      h.removeDevice(String(body.id ?? ""));
      return json(panelState(h));
    case "/local/devices/dedupe":
      return json({ ...panelState(h), removed: h.dedupeDevices() });
    case "/local/pair-code":
      return json({ code: h.newPairCode(), expiresInSec: h.pairCodeLeftSec() });
    case "/local/check-update": {
      if (!h.updateEnabled()) return json({ error: tr("还没有配置查新版本的地址", "No update URL is configured") }, 400);
      try {
        await h.checkUpdate();
      } catch {
        return json({ error: tr("没查到，检查一下网络再试", "Couldn’t check. Check your network and try again.") }, 502);
      }
      return json(panelState(h));
    }
    case "/local/open-update": {
      const u = h.update()?.url;
      if (!u) return json({ error: tr("没有下载地址", "No download link") }, 400);
      openInBrowser(u);
      return json({ ok: true });
    }
    case "/local/relay":
      if (typeof body.on === "boolean") h.setRelay(body.on);
      return json(panelState(h));
    case "/local/quit":
      setTimeout(() => h.quit(), 200);
      return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}

/** 页面里用到的服务端文案，两种语言各一份，页面按浏览器语言挑 */
function pageStrings() {
  const one = () => ({ TOOL_INSTALL: toolInstall(), HOOK_OFF_TIP: hookOffTip(), NPM_TIP: npmTip() });
  return { zh: withLang("zh", one), en: withLang("en", one) };
}

let pageCache = "";
/** 面板页面：内容不随请求变，第一次用时拼好 */
function page(): string {
  if (!pageCache) pageCache = PAGE.replace("__STRINGS__", () => JSON.stringify(pageStrings()));
  return pageCache;
}

const PAGE = /* html */ `<!doctype html>
<html lang="en" data-theme="__CHOSEN_THEME__"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Tokling Helper</title>
<style>
/* 配色：浅色是暖灰底、白卡片；深色是炭灰。data-theme 是用户在设置里选的，auto 时跟随系统 */
:root{--bg:#f3f1ed;--card:#fff;--tile:#efede9;--input:#f7f6f3;--line:rgba(40,30,20,.07);--line2:rgba(40,30,20,.13);--text:#1c1b1a;--dim:#77736d;--faint:#a9a59e;
--orange:#ef8a47;--orange2:#f6b98a;--violet:#8a7ceb;--violet2:#c2b9f5;--red:#ec5b57;--red2:#f5a296;
--ok:#36b877;--warn:#e0524a;--gold:#c98a1f;--accent:#7563ea;--soft:rgba(117,99,234,.1);--okSoft:rgba(54,184,119,.12);--warnSoft:rgba(224,82,74,.1);--goldSoft:rgba(214,150,40,.13);
--track:#dedad4;--segOn:#fff;--shadow:0 1px 2px rgba(40,30,20,.05);--veil:rgba(30,25,20,.3);color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#1b1b1d;--card:#262629;--tile:#313135;--input:#1e1e21;--line:rgba(255,255,255,.06);--line2:rgba(255,255,255,.11);--text:#f3f2f0;--dim:#9d9ba1;--faint:#6e6c73;
--orange:#ee7a4a;--orange2:#9c4f33;--violet:#7f70e6;--violet2:#4b4291;--red:#e8564f;--red2:#8e3633;
--ok:#4cc98a;--warn:#f0645c;--gold:#e7a945;--accent:#9184f4;--soft:rgba(145,132,244,.16);--okSoft:rgba(76,201,138,.14);--warnSoft:rgba(240,100,92,.14);--goldSoft:rgba(231,169,69,.14);
--track:#47474d;--segOn:#4a4a50;--shadow:none;--veil:rgba(0,0,0,.5);color-scheme:dark}}
:root[data-theme=dark]{--bg:#1b1b1d;--card:#262629;--tile:#313135;--input:#1e1e21;--line:rgba(255,255,255,.06);--line2:rgba(255,255,255,.11);--text:#f3f2f0;--dim:#9d9ba1;--faint:#6e6c73;
--orange:#ee7a4a;--orange2:#9c4f33;--violet:#7f70e6;--violet2:#4b4291;--red:#e8564f;--red2:#8e3633;
--ok:#4cc98a;--warn:#f0645c;--gold:#e7a945;--accent:#9184f4;--soft:rgba(145,132,244,.16);--okSoft:rgba(76,201,138,.14);--warnSoft:rgba(240,100,92,.14);--goldSoft:rgba(231,169,69,.14);
--track:#47474d;--segOn:#4a4a50;--shadow:none;--veil:rgba(0,0,0,.5);color-scheme:dark}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:var(--bg);color:var(--text);font:13px/1.45 -apple-system,"PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;-webkit-user-select:none;user-select:none}
body{padding:0 14px;min-width:320px}
svg{display:block;flex:none}
/* 顶部：左边一块圆角牌子放标志和状态，右边刷新 */
#top{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:8px;padding:12px 0 10px;background:var(--bg)}
.hcard{flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:7px 12px 7px 7px;border-radius:16px;background:var(--card);box-shadow:var(--shadow)}
.logo{width:36px;height:36px;border-radius:11px;flex:none;display:flex;align-items:center;justify-content:center;gap:5px;background:linear-gradient(135deg,#f59a52,#ec5b7e)}
.logo i{width:5px;height:11px;border-radius:3px;background:#fff;animation:blink 5s infinite}
@keyframes blink{0%,94%,100%{transform:scaleY(1)}96%{transform:scaleY(.1)}}
h1{font-size:15px;font-weight:700;letter-spacing:.1px;line-height:1.25}
.sub{color:var(--dim);font-size:12px;display:flex;align-items:center;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dot{display:inline-block;flex:none;width:7px;height:7px;border-radius:50%;background:var(--ok);margin-right:6px}
.dot.off{background:var(--faint)}
.iconbtn{width:50px;height:50px;padding:0;display:grid;place-items:center;border-radius:16px;color:var(--dim);background:var(--card);box-shadow:var(--shadow)}
.iconbtn:hover{color:var(--text);background:var(--card)}
.iconbtn.sm{width:30px;height:30px;border-radius:10px;background:none;box-shadow:none}
.iconbtn.sm:hover{background:var(--tile)}
.iconbtn.spin svg{animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.card{background:var(--card);border-radius:20px;padding:14px;margin-bottom:10px;box-shadow:var(--shadow)}
.sh{display:flex;align-items:center;gap:8px;margin-bottom:10px;min-height:22px}
.sh h2{font-size:13.5px;font-weight:650;color:var(--dim)}
.sh .meta{margin-left:auto;font-size:12px;color:var(--faint);white-space:nowrap}
.ic{width:24px;height:24px;border-radius:8px;display:grid;place-items:center;flex:none;background:var(--soft);color:var(--accent)}
.ic.ok{background:var(--okSoft);color:var(--ok)}.ic.violet{background:var(--soft);color:var(--accent)}
.ic.gold{background:var(--goldSoft);color:var(--gold)}.ic.dim{background:var(--tile);color:var(--dim)}.ic.bad{background:var(--warnSoft);color:var(--warn)}
.item{display:flex;align-items:center;gap:10px;padding:10px 0}
.item+.item{border-top:1px solid var(--line)}
.grow{flex:1;min-width:0}
.name{font-weight:650}
.ell{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.small{font-size:12px;color:var(--dim)}
.faint{color:var(--faint)}
.num{font-variant-numeric:tabular-nums;font-weight:700}
.av{width:34px;height:34px;border-radius:11px;display:grid;place-items:center;flex:none;background:var(--tile);color:var(--accent);position:relative}
.av .on{position:absolute;right:-2px;bottom:-2px;width:11px;height:11px;border-radius:50%;background:var(--ok);border:2px solid var(--card)}
/* 额度：每家一张卡，每个额度窗口一块“液面”，剩多少水就有多高 */
.ph{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.ph .name{font-size:15px;font-weight:700}
.plan{font-size:10.5px;font-weight:700;color:#fff;background:linear-gradient(90deg,#f08b50,#8a7ceb);border-radius:6px;padding:2px 7px;white-space:nowrap}
.bal{margin-left:auto;font:800 24px/1 -apple-system,system-ui,sans-serif;letter-spacing:-.5px;font-variant-numeric:tabular-nums}
.bal small{font-size:12px;font-weight:600;color:var(--dim);margin-right:6px;letter-spacing:0}
.qs{display:grid;grid-template-columns:minmax(0,max-content) minmax(80px,1fr) auto;column-gap:12px;row-gap:6px;align-items:center}
.qs .ph{grid-column:1/-1;margin:6px 0 1px}
.qs .ph:first-child{margin-top:0}
.qs .ph .name{font-size:13.5px}
.qs .bal{font-size:17px}
.qs .err{grid-column:1/-1}
.ql{font-size:12px;font-weight:600;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:116px}
.bar{position:relative;height:16px;border-radius:8px;background:var(--tile);overflow:hidden}
.bar i{position:absolute;left:0;top:0;bottom:0;border-radius:8px 0 0 8px;background:linear-gradient(90deg,var(--c2),var(--c));
-webkit-mask:linear-gradient(#000,#000) 0 0/calc(100% - 5px) 100% no-repeat,url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 6 16' preserveAspectRatio='none'%3E%3Cpath d='M0 0H3Q6 4 3 8T3 16H0Z'/%3E%3C/svg%3E") 100% 0/6px 16px repeat-y;
mask:linear-gradient(#000,#000) 0 0/calc(100% - 5px) 100% no-repeat,url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 6 16' preserveAspectRatio='none'%3E%3Cpath d='M0 0H3Q6 4 3 8T3 16H0Z'/%3E%3C/svg%3E") 100% 0/6px 16px repeat-y;
animation:tide 3.5s linear infinite}
.bar i.full{border-radius:8px;-webkit-mask:none;mask:none;animation:none}
@keyframes tide{to{-webkit-mask-position:0 0,100% 16px;mask-position:0 0,100% 16px}}
.qv{text-align:right;min-width:62px}
.qp{display:block;font:800 15px/1.05 -apple-system,"SF Pro Display",system-ui,sans-serif;letter-spacing:-.3px;font-variant-numeric:tabular-nums}
.qp small{font-size:10.5px;font-weight:700;color:var(--dim);margin-left:1px}
.qp.low{color:var(--red)}
.qr{display:block;font-size:10.5px;color:var(--faint);white-space:nowrap;font-variant-numeric:tabular-nums;margin-top:2px}
@media (prefers-reduced-motion:reduce){.bar i{animation:none}}
.err{color:var(--warn);font-size:12px}
/* 一排大数字 */
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.stat b{display:block;font:800 24px/1.1 -apple-system,system-ui,sans-serif;letter-spacing:-.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
.stat b small{font-size:12px;font-weight:700;color:var(--dim);margin-left:2px;letter-spacing:0}
.stat b.ok{color:var(--ok)}.stat b.dim{color:var(--faint)}
.stat span{display:block;font-size:12px;color:var(--dim);margin-top:4px}
.card.go{cursor:pointer}
.card.go:hover{filter:brightness(.985)}
.chev{color:var(--faint)}
button{font:inherit;font-weight:600;color:var(--text);background:var(--tile);border:none;border-radius:10px;padding:6px 12px;cursor:pointer;white-space:nowrap}
button:hover{filter:brightness(.96)}
button.primary{background:var(--accent);color:#fff}
button.ghost{background:none;color:var(--dim);padding:4px 8px;font-weight:500}
button.ghost:hover{background:var(--tile);color:var(--text);filter:none}
button.danger{color:var(--warn);background:var(--warnSoft)}
button.link{background:none;color:var(--accent);padding:0 2px;font-size:12px}
button.wide{width:100%;padding:9px 12px}
.seg{display:flex;gap:2px;padding:2px;border-radius:10px;background:var(--tile)}
.seg button{padding:4px 9px;background:none;color:var(--dim);border-radius:8px;font-weight:500}
.seg button.on{background:var(--segOn);color:var(--text);font-weight:650;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.code{font:700 32px/1 ui-monospace,Menlo,Consolas,monospace;letter-spacing:9px;color:var(--accent);text-align:center;padding:14px 0 6px;-webkit-user-select:text;user-select:text}
.empty{color:var(--dim);font-size:12.5px;padding:4px 0}
.pill{font-size:11.5px;font-weight:600;padding:3px 9px;border-radius:99px;background:var(--soft);color:var(--accent);white-space:nowrap}
.pill.need{background:var(--goldSoft);color:var(--gold)}.pill.bad{background:var(--warnSoft);color:var(--warn)}
.pill.ok{background:var(--okSoft);color:var(--ok)}.pill.dim{background:var(--tile);color:var(--dim)}
.chips{display:flex;flex-wrap:wrap;gap:6px}
.chip{font-size:12px;color:var(--dim);background:var(--tile);border-radius:8px;padding:3px 8px}
.chip b{color:var(--text);font-weight:650}
.switch{position:relative;flex:none;width:38px;height:22px;border-radius:11px;background:var(--track);cursor:pointer;transition:.2s}
.switch.on{background:var(--ok)}
.switch::after{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;transition:.2s;box-shadow:0 1px 3px rgba(0,0,0,.25)}
.switch.on::after{left:18px}
.cmd{margin-top:5px;padding:7px 9px;border-radius:9px;background:var(--input);border:1px solid var(--line2);font:11px/1.5 ui-monospace,Menlo,Consolas,monospace;word-break:break-all;-webkit-user-select:text;user-select:text}
.next{margin:0 0 10px;padding:10px 12px;border-radius:14px;background:var(--tile);font-size:12.5px;line-height:1.6}
.next b{color:var(--text)}
.next.need{background:var(--goldSoft)}
.next.need b{color:var(--gold)}
.next.ok{background:var(--okSoft)}
.next.calm{background:none;padding:0;color:var(--dim)}
.next .cmd{margin:4px 0}
.nav{display:flex;align-items:center;gap:10px;padding:9px 8px;margin:0 -8px;border-radius:12px;cursor:pointer}
.nav:hover{background:var(--tile)}
.sep{border-top:1px solid var(--line);margin:4px 0}
input.field{flex:1;min-width:0;background:var(--input);border:1px solid var(--line2);border-radius:9px;color:var(--text);padding:6px 9px;font:inherit;-webkit-user-select:text;user-select:text;outline:none}
input.field:focus{border-color:var(--accent)}
#update{background:var(--goldSoft);border-radius:20px;padding:12px 14px;margin-bottom:10px}
#update .name{color:var(--gold)}
/* 底栏 */
#foot{position:sticky;bottom:0;z-index:5;display:flex;align-items:center;gap:2px;color:var(--dim);font-size:12.5px;padding:6px 0 10px;background:var(--bg)}
#foot button.ghost{font-size:12.5px;padding:4px 8px;display:flex;align-items:center;gap:5px}
#foot .when{margin-left:auto;display:flex;align-items:center;white-space:nowrap;padding:0 6px}
/* 弹窗 */
#modal{position:fixed;inset:0;z-index:20;display:none;align-items:flex-end;justify-content:center;background:var(--veil);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px)}
#modal.open{display:flex;animation:fade .15s}
.sheet{width:100%;max-height:90vh;display:flex;flex-direction:column;background:var(--card);border-radius:20px 20px 0 0;box-shadow:0 -12px 40px rgba(0,0,0,.18);animation:up .2s ease-out}
.mh{display:flex;align-items:center;gap:8px;padding:14px 14px 10px;border-bottom:1px solid var(--line)}
.mh h3{font-size:14px;font-weight:700;flex:1}
.mb{overflow:auto;padding:12px 14px 16px}
@keyframes fade{from{opacity:0}}
@keyframes up{from{transform:translateY(24px);opacity:.4}}
.day{font-size:12px;color:var(--faint);font-weight:600;margin:12px 0 2px}
.day:first-child{margin-top:2px}
.log{display:flex;align-items:center;gap:10px;padding:7px 0}
.log .t{font:11.5px ui-monospace,Menlo,Consolas,monospace;color:var(--faint);width:38px;flex:none}
.tool{font-size:10.5px;color:var(--dim);background:var(--tile);border-radius:6px;padding:1px 6px;margin-left:6px;white-space:nowrap}
.kv{display:flex;justify-content:space-between;gap:10px;padding:8px 0;font-size:12.5px}
.kv+.kv{border-top:1px solid var(--line)}
.kv span:first-child{color:var(--dim)}
.btns{display:flex;gap:8px;margin-top:12px}
.btns button{flex:1;padding:8px}
</style></head><body>
<div id="top"></div>
<div id="update" style="display:none"></div>
<div id="notice"></div>
<div id="main"></div>
<div id="foot"></div>
<div id="modal"></div>
<script>
// 语言：设置里手动选过就用选的；跟随系统时看浏览器语言，zh 开头用中文，其他都用英文。向小助手请求时带上，服务端生成的说明文字也跟着
const CHOSEN = "__CHOSEN_LANG__";
const ZH = CHOSEN === "auto" ? /^zh/i.test(navigator.language || "") : CHOSEN === "zh";
const T = (zh, en) => (ZH ? zh : en);
document.documentElement.lang = ZH ? "zh-CN" : "en";
document.title = T("Tokling 小助手", "Tokling Helper");
const STR = __STRINGS__[ZH ? "zh" : "en"];
const embed = new URLSearchParams(location.search).get("embed"); // mac：在菜单栏应用里打开
// 菜单栏应用里：开机自动运行（登录项）和退出由 App 来做，网页通过这座桥让它做，App 做完调 window.macState 回报
const macBridge = embed === "mac" && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.tokenpet;
const toMac = (m) => macBridge && macBridge.postMessage(m);
let macAuto = null, macErr = "";
window.macState = (s) => { macAuto = s.autostart; macErr = s.error || (s.needsApproval ? T("要在「系统设置 → 通用 → 登录项」里允许 Tokling Helper", "Allow Tokling Helper in System Settings → General → Login Items") : ""); render(); };
// 开机自动运行现在开没开：菜单栏应用里问 App；老版菜单栏应用没有桥，就当不支持（App 自己显示开关）
const autoOn = () => (embed === "mac" ? (macBridge ? macAuto : null) : S.autostart);
let S = null, busy = false, showHookCmd = false, hookErr = "", projDraft = "", projErr = "";
// 两页：home 只放要看的（额度、会话、手机和遥控的状态），manage 放手机、遥控、服务、设置
let view = "home";
// 弹窗：null 或 { k: "log" | "projects" | "pair" | "device", id? }
let modal = null, logFilter = "all", refreshing = false;
// 服务区：展开了哪家的安装方法、点修复按钮后的结果（失败时带一条可复制的命令）
const showInstall = {}, fixMsg = {};
let copied = "", copiedAt = 0;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const ago = (iso) => { if (!iso) return T("还没刷新过", "Never refreshed"); const s = (Date.now() - Date.parse(iso)) / 1000; return s < 60 ? T("刚刚", "just now") : s < 3600 ? Math.floor(s / 60) + T(" 分钟前", " min ago") : s < 86400 ? Math.floor(s / 3600) + T(" 小时前", " hr ago") : Math.floor(s / 86400) + T(" 天前", " days ago"); };
const until = (iso) => { if (!iso) return ""; const m = Math.max(0, (Date.parse(iso) - Date.now()) / 60000); return m < 60 ? T(Math.round(m) + " 分钟后重置", "resets in " + Math.round(m) + " min") : m < 1440 ? T(Math.round(m / 60) + " 小时后重置", "resets in " + Math.round(m / 60) + " hr") : T(Math.round(m / 1440) + " 天后重置", "resets in " + Math.round(m / 1440) + " days"); };
const pad = (n) => String(n).padStart(2, "0");
// 离重置还有多久，大字那一行：“3 小时 12 分”“4 天 16 小时”
const left = (iso) => { const m = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000)); if (m < 60) return T(m + " 分钟", m + "m"); const h = Math.floor(m / 60); if (h < 24) return T(h + " 小时 " + (m % 60) + " 分", h + "h " + (m % 60) + "m"); return T(Math.floor(h / 24) + " 天 " + (h % 24) + " 小时", Math.floor(h / 24) + "d " + (h % 24) + "h"); };
// 重置时刻：一天内只写几点，再远带上日期
const resetAt = (iso) => { const d = new Date(iso); if (isNaN(d)) return ""; const t = pad(d.getHours()) + ":" + pad(d.getMinutes()); return d - Date.now() < 86400000 ? t : pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + t; };
const hm = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const md = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : T((d.getMonth() + 1) + " 月 " + d.getDate() + " 日", d.toLocaleDateString("en", { month: "short", day: "numeric" })); };
const dayLabel = (iso) => { const d = new Date(iso), t = new Date(); const k = (x) => x.getFullYear() + "-" + x.getMonth() + "-" + x.getDate(); if (k(d) === k(t)) return T("今天", "Today"); t.setDate(t.getDate() - 1); return k(d) === k(t) ? T("昨天", "Yesterday") : md(iso); };

// 线条图标，24 格
const ICONS = {
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18h2"/>',
  remote: '<circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/>',
  quota: '<path d="M4 16a8 8 0 1 1 16 0"/><path d="M12 16l4-5"/>',
  live: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  services: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
  settings: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4v5h-5"/>',
  layout: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l3 3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 9l3 3-3 3M13 15h4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
};
const ic = (n, s) => '<svg viewBox="0 0 24 24" width="' + (s || 14) + '" height="' + (s || 14) + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONS[n] + '</svg>';
// 分区标题：灰色小标题，右边一行说明
const head = (title, meta) => '<div class="sh"><h2>' + title + '</h2>' + (meta ? '<span class="meta">' + meta + '</span>' : '') + '</div>';

const STATE = { working: [T("在干活", "Running"), ""], needsAction: [T("等你处理", "Needs you"), "need"], failed: [T("出错了", "Error"), "bad"], stalled: [T("卡住了", "Stuck"), "bad"] };
const PHASE = { thinking: T("思考中", "thinking"), tool: T("跑工具", "using tools"), writing: T("写回复", "writing"), compacting: T("压缩上下文", "compacting"), retrying: T("重试中", "retrying"), subagent: T("子代理", "subagent") };
// 遥控记录：文字、分类（决定图标和颜色、筛选）
const ACTION = {
  enroll: [T("获准遥控", "was granted Remote Control"), "grant"], revoke: [T("被收回了遥控", "had Remote Control revoked"), "grant"],
  allow: [T("批准了一次操作", "approved an action"), "allow"], deny: [T("拒绝了一次操作", "denied an action"), "deny"],
  enable: [T("打开了遥控", "turned on Remote Control"), "local"], disable: [T("关掉了遥控", "turned off Remote Control"), "local"],
  hookInstall: [T("打开了终端会话的手机批准", "turned on phone approvals for terminal sessions"), "local"], hookUninstall: [T("关掉了终端会话的手机批准", "turned off phone approvals for terminal sessions"), "local"],
  start: [T("发起了新对话", "started a new chat"), "chat"], message: [T("发了一条消息", "sent a message"), "chat"], interrupt: [T("停下了对话", "stopped a chat"), "chat"], delete: [T("删除了对话", "deleted a chat"), "chat"], adopt: [T("接着聊电脑上的会话", "continued a session from the computer"), "chat"],
};
const CAT = { grant: ["key", "violet"], allow: ["check", "ok"], deny: ["close", "bad"], local: ["settings", "dim"], chat: ["chat", ""] };
const FILTERS = [["all", T("全部", "All")], ["approve", T("批准", "Approvals")], ["chat", T("对话", "Chat")], ["setup", T("设置", "Settings")]];
const inFilter = (cat) => logFilter === "all" || (logFilter === "approve" ? cat === "allow" || cat === "deny" : logFilter === "chat" ? cat === "chat" : cat === "grant" || cat === "local");
const SCOPE = { approve: T("可批准", "Can approve"), full: T("可对话", "Can chat") };
const TOOL_NAME = ${JSON.stringify(TOOL_NAME)};
const TOOL_INSTALL = STR.TOOL_INSTALL;
const HOOK_OFF_TIP = STR.HOOK_OFF_TIP;
const NPM_TIP = STR.NPM_TIP;
// 加了什么、没加上的原因按这个顺序列
const HOOK_TOOLS = ${JSON.stringify(TOOLS)};
const START = T('在手机的 Tokling 里打开「设置 → 遥控」点「开始设置」，这台电脑会弹出确认框，点允许就行。', 'In Tokling on your phone, open Settings → Remote Control and tap Get Started. This computer will show a prompt; click Allow.');
// 遥控分区顶上的“下一步”：按现在的状态告诉用户该干什么
function nextStep(C) {
  const granted = S.devices.filter((d) => d.granted);
  let cls = "", t;
  if (C.enrolling) { cls = "need"; t = T('<b>「' + esc(C.enrolling) + '」正在申请遥控</b><br>看屏幕上弹出的确认框，核对数字后点“允许”；没看到的话可能被别的窗口挡住了。', '<b>“' + esc(C.enrolling) + '” is requesting Remote Control</b><br>Check the prompt on screen, make sure the numbers match, then click Allow. If you don’t see it, another window may be covering it.'); }
  else if (!S.devices.length) t = T('<b>先连上手机</b><br>遥控要用已经连上的手机。先在「手机」里把手机连上，再回来这里。', '<b>Connect a phone first</b><br>Remote Control needs a connected phone. Connect one under Phones, then come back here.');
  else if (!C.enabled && granted.length) t = T('<b>遥控关着</b><br>打开右上角的开关，已经获准的手机就能接着用。', '<b>Remote Control is off</b><br>Turn on the switch at the top right and approved phones can use it again.');
  else if (!C.enabled) t = T('<b>遥控能做什么</b><br>在手机上批准 AI 要做的操作，还能直接让这台电脑上的 Claude Code、Codex、Antigravity 干活。<br><b>怎么开始</b><br>', '<b>What Remote Control does</b><br>Approve AI actions from your phone, and put Claude Code, Codex or Antigravity on this computer to work.<br><b>How to start</b><br>') + START;
  else if (!granted.length) t = T('<b>遥控已打开，还差手机这一步</b><br>', '<b>Remote Control is on. One step left on your phone</b><br>') + START;
  else if (granted.some((d) => d.scope === "full")) { cls = "calm"; t = T('已经可以用了：在手机首页底栏点「对话」，就能让这台电脑上的 AI 干活。', 'All set: tap Chat in the bottom bar on your phone to put the AI on this computer to work.'); }
  else { cls = "calm"; t = T('已经可以用了：电脑上的 AI 要做操作时，手机会收到提醒，在手机上批准或拒绝。', 'All set: when the AI on this computer wants to do something, your phone gets an alert to approve or deny it.'); }
  let h = '<div class="next ' + cls + '">' + t + '</div>';
  // 手机要让电脑干活，电脑上得先装好 Claude Code、Codex 或 Antigravity
  const tools = C.tools || {};
  const have = Object.keys(TOOL_NAME).filter((k) => tools[k] && tools[k].installed);
  const missing = Object.keys(TOOL_INSTALL).filter((k) => !have.includes(k));
  if (!have.length) {
    const names = missing.map((k) => TOOL_NAME[k]);
    const orZh = names.length < 2 ? names.join("") : names.slice(0, -1).join("、") + " 或 " + names[names.length - 1];
    const orEn = names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " or " + names[names.length - 1];
    h += '<div class="next need">' + T('<b>电脑上还没装 ' + esc(orZh) + '</b><br>手机要让电脑干活，得先在电脑上装一个并登录。', '<b>' + esc(orEn) + ' isn’t installed</b><br>To put this computer to work from your phone, install one and sign in.') + missing.map((k) => '<div style="margin-top:8px"><b>' + T('装 ', 'Install ') + esc(TOOL_NAME[k]) + '</b>' + T('：', ': ') + installHow(k) + '</div>').join("") + '<div class="small" style="margin-top:6px">' + esc(NPM_TIP) + T('装好后回来点右上角的刷新。', 'When it’s installed, come back and click Refresh at the top right.') + '</div></div>';
  } else if (C.enabled) {
    h += '<div class="chips" style="margin-bottom:6px">' + have.map((k) => '<span class="chip"><b>' + TOOL_NAME[k] + '</b>' + (tools[k].version ? " " + esc(tools[k].version) : "") + '</span>').join("") + '</div>';
    // 部分没装：一行小字列出来，点开看装法
    if (missing.length) {
      h += '<div class="small" style="margin-bottom:6px">' + T('还没装：', 'Not installed: ') + missing.map((k) => esc(TOOL_NAME[k])).join(T("、", ", ")) + ' <button class="link" data-install="ctl-tools">' + (showInstall["ctl-tools"] ? T("收起", "Hide") : T("怎么装", "How to Install")) + '</button></div>';
      if (showInstall["ctl-tools"]) h += missing.map((k) => '<div class="small" style="margin-bottom:6px"><b>' + esc(TOOL_NAME[k]) + '</b>' + T('：', ': ') + installHow(k) + '</div>').join("");
    }
  }
  return h;
}

// 一家工具怎么装：先说什么，再给可复制的安装命令，最后说装完怎么登录
function installHow(k) {
  const g = TOOL_INSTALL[k];
  return esc(g.before) + (g.cmd ? T("：", ":") + cmdBox(g.cmd) : T("，", ", ")) + esc(g.after) + T("。", ".");
}

async function api(path, body) {
  const lang = { "accept-language": ZH ? "zh-CN" : "en" };
  const r = await fetch(path, body === undefined ? { headers: lang } : { method: "POST", headers: { ...lang, "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) { const e = new Error(j.error || T("出错了", "Something went wrong")); e.data = j; throw e; }
  return j;
}
// 复制：先用剪贴板接口，不行（老系统的网页视图）再退回选中文字复制
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {}
  const ta = document.createElement("textarea");
  ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch {}
  ta.remove();
  return ok;
}
const copyBtn = (t) => '<button data-copy="' + esc(t) + '" style="flex:none">' + (copied === t && Date.now() - copiedAt < 2500 ? T("已复制", "Copied") : T("复制", "Copy")) + '</button>';
// 一条可复制的命令
const cmdBox = (c) => '<div class="cmd" style="display:flex;justify-content:space-between;align-items:center;gap:6px"><span>' + esc(c) + '</span>' + copyBtn(c) + '</div>';
const plat = () => (S.platform === "win32" ? "win" : S.platform === "darwin" ? "mac" : "other");
// 怎么打开终端
const TERMINAL = { mac: T("打开「终端」（在「应用程序 → 实用工具」里）", "Open Terminal (in Applications → Utilities)"), win: T("在开始菜单里搜「命令提示符」打开", "Search for Command Prompt in the Start menu and open it"), other: T("打开终端", "Open a terminal") };
const deviceSub = (d) => d.online ? T("在线", "Online") : d.lastSeenAt ? T(ago(d.lastSeenAt) + "用过", "Last used " + ago(d.lastSeenAt)) : T(md(d.pairedAt) + "连上", "Connected " + md(d.pairedAt));
const grantPill = (d) => d.granted ? '<span class="pill ' + (d.online ? "" : "dim") + '">' + (SCOPE[d.scope] || T("可遥控", "Remote Control")) + '</span>' : "";
const logText = (l) => { const a = ACTION[l.action] || [l.action, "local"]; return { who: l.deviceName || T("本机", "This computer"), what: a[0], cat: a[1] }; };

// ---- 各块
const R = {};
// 一行额度：剩多少，横条里的液面就到哪，右边缘是一道慢慢流动的波浪；剩得少（≤15%）变红
const quotaRow = (w, i) => {
  // 5 小时窗口用橙色，每周用紫色；认不出来的按顺序交替
  const weekly = /周|天|week|day/i.test(w.label) || (!/小时|hour/i.test(w.label) && i % 2 === 1);
  const c = w.left <= 15 ? "red" : weekly ? "violet" : "orange";
  const full = w.left >= 100;
  const tip = w.resetsAt ? left(w.resetsAt) + T("后重置 · ", " until reset · ") + resetAt(w.resetsAt) : "";
  return '<span class="ql" title="' + esc(w.label) + '">' + esc(w.label) + '</span>'
    + '<div class="bar" style="--c:var(--' + c + ');--c2:var(--' + c + '2)"' + (tip ? ' title="' + esc(tip) + '"' : '') + '>' + (w.left > 0 ? '<i class="' + (full ? "full" : "") + '" style="width:' + w.left + '%"></i>' : '') + '</div>'
    + '<div class="qv"' + (tip ? ' title="' + esc(tip) + '"' : '') + '><span class="qp' + (w.left <= 15 ? " low" : "") + '">' + w.left + '<small>%</small></span>'
    + (w.resetsAt ? '<span class="qr">' + left(w.resetsAt) + T("后", "") + '</span>' : '') + '</div>';
};
// 各家额度放进一张卡，每个时间窗一行，一屏就能看完
R.quota = () => {
  if (!S.providers.length) return '<div class="card">' + head(T("额度", "Quota")) + '<div class="empty">' + T('还没读到额度。登录过 Claude Code 或 Codex 的电脑，刷新一下就有。', 'No quota yet. If Claude Code or Codex is signed in on this computer, refresh to see it.') + '</div></div>';
  let h = '<div class="card"><div class="qs">';
  for (const p of S.providers) {
    h += '<div class="ph"><span class="name ell">' + esc(p.name) + '</span>' + (p.plan ? '<span class="plan">' + esc(p.plan) + '</span>' : '');
    if (p.balance) h += '<span class="bal"><small>' + T("余额", "Balance") + '</small>' + (p.balance.currency === "CNY" ? "¥" : "$") + p.balance.amount.toFixed(2) + '</span>';
    h += '</div>';
    h += p.windows.map(quotaRow).join("");
    if (p.note) h += '<div class="err">' + esc(p.note) + '</div>';
  }
  return h + '</div></div>';
};
// 分钟数写成大数字：不到一小时写分钟，再多写小时
const workTime = (sec) => { const m = Math.round(sec / 60); return m < 60 ? m + '<small>' + T("分", "m") + '</small>' : (m / 60).toFixed(1) + '<small>' + T("小时", "h") + '</small>'; };
R.live = () => {
  const t = S.today;
  let h = head(T("AI 会话", "AI Sessions"), T("今天", "Today"));
  h += '<div class="stats"><div class="stat"><b>' + t.turnsDone + '<small>' + T("轮", "") + '</small></b><span>' + T("完成", "Turns done") + '</span></div><div class="stat"><b>' + workTime(t.workSec) + '</b><span>' + T("干活时长", "Work time") + '</span></div><div class="stat"><b class="' + (S.sessions.length ? "ok" : "dim") + '">' + S.sessions.length + '<small>' + T("个", "") + '</small></b><span>' + T("正在跑", "Running now") + '</span></div></div>';
  if (S.sessions.length) h += '<div style="margin-top:8px">';
  for (const x of S.sessions) {
    const [label, cls] = STATE[x.state] || [x.state, ""];
    const extra = x.state === "working" && x.phase ? " · " + (PHASE[x.phase] || x.phase) : "";
    h += '<div class="item"><div class="grow"><div class="name ell">' + esc(x.project || T("未命名项目", "Untitled project")) + '</div><div class="small">' + (TOOL_NAME[x.tool] || x.tool) + '</div></div><span class="pill ' + cls + '">' + label + extra + '</span></div>';
  }
  if (S.sessions.length) h += '</div>';
  return h;
};
// 主页上手机和遥控只给一眼能看懂的状态，点进去才是管理
R.status = () => {
  const C = S.control, Rl = S.relay;
  const on = S.devices.filter((d) => d.online).length;
  const relay = !Rl.url ? ["—", "dim"] : !Rl.enabled ? [T("关", "Off"), "dim"] : Rl.state === "online" ? [T("已连", "On"), "ok"] : [T("连接中", "…"), ""];
  let h = '<div class="sh"><h2>' + T("手机与遥控", "Phones & Remote") + '</h2><span class="meta" style="display:flex;align-items:center;gap:2px">' + T("管理", "Manage") + '<span class="chev">' + ic("chev", 13) + '</span></span></div>';
  h += '<div class="stats"><div class="stat"><b class="' + (on ? "" : "dim") + '">' + on + '<small>/ ' + S.devices.length + T(" 台", "") + '</small></b><span>' + T("手机在线", "Phones online") + '</span></div>';
  h += '<div class="stat"><b class="' + (C.enabled ? "ok" : "dim") + '">' + (C.enabled ? T("已开", "On") : T("关", "Off")) + '</b><span>' + T("遥控", "Remote Control") + '</span></div>';
  h += '<div class="stat"><b class="' + relay[1] + '">' + relay[0] + '</b><span>' + T("出门在外", "Away from home") + '</span></div></div>';
  return h;
};
R.phones = () => {
  const P = plat();
  let h = head(T("手机", "Phones"), S.devices.length ? T(S.devices.length + " 台", String(S.devices.length)) : "");
  if (!S.devices.length) {
    const where = embed === "mac" ? T("以后点屏幕顶部菜单栏的 Tokling 图标（小眼睛）就能打开这里。", "Later, click the Tokling icon (the little eyes) in the menu bar to open this.") : P === "win" ? T("以后点屏幕右下角托盘里的 Tokling 图标（小眼睛）就能打开这里。", "Later, click the Tokling icon (the little eyes) in the tray at the bottom right to open this.") : "";
    h += '<div class="next">' + T('<b>装好了</b><br>现在打开手机上的 Tokling →「设置 → 连接电脑」，点这台电脑的名字（' + esc(S.hostName) + '）。手机和电脑要连同一个 Wi-Fi，点了之后这台电脑会弹出确认框，点' + (P === "win" ? "“是”" : "“允许”") + '就连上了。', '<b>You’re set up</b><br>Now open Tokling on your phone → Settings → Connect to computer, and tap this computer’s name (' + esc(S.hostName) + '). Your phone and computer need to be on the same Wi-Fi. This computer will then show a prompt; click ' + (P === "win" ? "Yes" : "Allow") + ' to connect. ') + where + '</div>';
    if (P === "win") h += '<div class="next need">' + T('手机上一直找不到这台电脑，多半是 Windows 防火墙挡住了：打开「Windows 安全中心 → 防火墙和网络保护 → 允许应用通过防火墙」，点「更改设置」，勾上 Tokling 的「专用」。', 'If your phone can’t find this computer, Windows Firewall is probably blocking it: open Windows Security → Firewall & network protection → Allow an app through firewall, click Change settings, and check Private for Tokling.') + '</div>';
  }
  if (S.dupes) h += '<div class="next need" style="display:flex;align-items:center;gap:10px"><span style="flex:1">' + T('有 ' + S.dupes + ' 条重复的连接记录，是同一台手机连了好几次留下的。', S.dupes + ' duplicate connection ' + (S.dupes === 1 ? 'record' : 'records') + ' left from the same phone connecting more than once.') + '</span><button id="dedupe">' + T("清理", "Clean Up") + '</button></div>';
  for (const d of S.devices) {
    h += '<div class="item"><span class="av">' + ic("phone", 16) + (d.online ? '<i class="on"></i>' : '') + '</span><div class="grow"><div class="name ell">' + esc(d.name) + '</div><div class="small">' + deviceSub(d) + '</div></div>' + grantPill(d) + '<button class="ghost" data-dev="' + esc(d.id) + '">' + T("管理", "Manage") + '</button></div>';
  }
  h += '<div style="margin-top:' + (S.devices.length ? 8 : 0) + 'px"><button class="wide" id="addphone" style="display:flex;align-items:center;justify-content:center;gap:6px">' + ic("plus", 13) + (S.devices.length ? T("连接另一台手机", "Connect Another Phone") : T("找不到电脑？用配对码连接", "Can’t Find It? Use a Pairing Code")) + '</button></div>';
  return h;
};
R.control = () => {
  const C = S.control;
  let h = '<div class="sh"><h2>' + T("遥控", "Remote Control") + '</h2><span class="meta" style="margin-right:6px">' + (C.enabled ? T("已打开", "On") : T("关着", "Off")) + '</span><div class="switch ' + (C.enabled ? "on" : "") + '" id="ctl" style="margin-left:0"></div></div>';
  h += nextStep(C);
  {
    // 出门在外也能连：放在遥控分区最上面，用醒目的框。手机出了这个 Wi-Fi，经 Tokling 的中转服务器连回来；遥控内容端到端加密，中转看不到
    const Rl = S.relay;
    let sub;
    if (!Rl.url) sub = T("这个版本的小助手没有配置中转服务器，暂时用不了", "This Helper build has no relay server configured, so this isn’t available");
    else if (!Rl.enabled) sub = T("关着：手机只能在同一个 Wi-Fi 里连这台电脑。打开后出门在外也能看数据、批准和对话", "Off: your phone can only reach this computer on the same Wi-Fi. Turn on to see data, approve and chat while you’re away");
    else if (Rl.state === "online") sub = T("✓ 已连上中转。手机先在同一个 Wi-Fi 里打开一次 Tokling，之后出门也能看数据、批准和对话", "✓ Connected to the relay. Open Tokling once on the same Wi-Fi; after that it works away from home too");
    else sub = T("正在连中转…", "Connecting to the relay…") + (Rl.detail ? "（" + esc(Rl.detail) + "）" : "");
    h += '<div class="next' + (Rl.enabled && Rl.state === "online" ? " ok" : "") + '" style="display:flex;align-items:center;gap:10px"><span class="ic gold">' + ic("remote", 13) + '</span><div class="grow"><div style="font-size:13px;font-weight:600">' + T("出门在外也能连这台电脑", "Reach this computer away from home") + '</div><div class="small">' + sub + '</div></div>' + (Rl.url ? '<div class="switch ' + (Rl.enabled ? "on" : "") + '" id="relay"></div>' : '') + '</div>';
  }
  // 总开关关着时一般不显示钩子这一行；关的时候没卸掉（还装着或有报错）就照样显示，好让人看到
  if (C.enabled || C.hook.installed || hookErr) {
    const hk = C.hook;
    const on = hk.on || hk.installed;
    const ht = hk.tools || {};
    const added = HOOK_TOOLS.filter((k) => ht[k] && ht[k].installed).map((k) => TOOL_NAME[k]);
    let sub;
    if (on && added.length) sub = T('已加到 ' + added.join("、") + ' 的设置里', 'Added to ' + added.join(", ") + ' settings') + (hk.stale ? T("（小助手换了位置，关掉再打开就能更新）", " (the Helper moved; turn this off and on to update)") : "") + ' <button class="link" id="hookcmd">' + (showHookCmd ? T("收起", "Hide") : T("看看加了什么", "See What Was Added")) + '</button>';
    else if (on) sub = T('还没加到任何一家的设置里，原因见下面', 'Not added to any tool yet; see why below');
    else sub = esc(HOOK_OFF_TIP);
    h += '<div class="sep"></div><div class="item"><span class="ic dim">' + ic("terminal", 13) + '</span><div class="grow"><div>' + T('电脑上直接开的 AI 会话也发到手机批准', 'Send approvals from AI sessions started on this computer to your phone') + '</div><div class="small">' + sub + '</div></div><div class="switch ' + (on ? "on" : "") + '" id="hook"></div></div>';
    // 某一家没装上：写一句原因，不影响别的家
    if (on) for (const k of HOOK_TOOLS) if (ht[k] && !ht[k].installed && ht[k].reason) h += '<div class="small" style="padding:0 0 4px 23px">' + esc(TOOL_NAME[k]) + T('：', ': ') + esc(ht[k].reason) + '</div>';
    if (hookErr) h += '<div class="err">' + esc(hookErr) + '</div>';
    if (on && added.length && showHookCmd && !hookErr) {
      for (const k of HOOK_TOOLS) {
        const t = ht[k];
        if (!t || !t.installed) continue;
        h += '<div class="small" style="margin-top:4px"><b>' + esc(TOOL_NAME[k]) + '</b>' + T('：在 ' + esc(t.file || "") + ' 里加了一条权限钩子', ': added a permission hook to ' + esc(t.file || "")) + (k === "codex" ? T('，并替你在 Codex 里信任了它（Codex 的 /hooks 里能看到）。Codex 要等手机回了才在终端里弹批准，所以你在电脑前时它直接在终端里问', ' and trusted it in Codex for you (see /hooks in Codex). Codex waits for your phone before showing its own prompt, so while you’re at the computer it asks right in the terminal') : '') + '</div><div class="cmd" style="margin-bottom:6px">' + esc(t.command || "") + '</div>';
      }
    }
  }
  if (C.enabled || C.log.length) h += '<div class="sep"></div>';
  if (C.enabled) h += '<div class="nav" data-open="projects"><span class="ic dim">' + ic("folder", 13) + '</span><div class="grow"><div>' + T('可以发起对话的项目', 'Projects you can chat in') + '</div><div class="small ell">' + (C.projects.length ? C.projects.slice(0, 3).map((p) => esc(p.name)).join(T("、", ", ")) + (C.projects.length > 3 ? T(" 等 " + C.projects.length + " 个", " and " + (C.projects.length - 3) + " more") : "") : T("还没有，点进来加一个文件夹", "None yet. Click to add a folder")) + '</div></div><span class="chev">' + ic("chev", 14) + '</span></div>';
  if (C.log.length) {
    const l = logText(C.log[0]);
    h += '<div class="nav" data-open="log"><span class="ic dim">' + ic("list", 13) + '</span><div class="grow"><div>' + T('遥控记录', 'Remote Control Log') + '</div><div class="small ell">' + T('最近：', 'Latest: ') + esc(l.who) + ' ' + esc(l.what) + ' · ' + ago(C.log[0].at) + '</div></div><span class="chev">' + ic("chev", 14) + '</span></div>';
  }
  return h;
};
R.services = () => {
  const P = plat();
  let h = head(T("服务", "Services"), T("关掉的不显示也不取数", "Turned-off services aren’t shown or fetched"));
  for (const v of S.services) {
    let st = "";
    if (v.enabled) st = v.ok ? '<div class="small" style="color:var(--ok)">✓ ' + esc(v.source || T("已读到", "Connected")) + '</div>' : v.problem ? '<div class="' + (v.missing ? "small" : "err") + '">' + esc(v.problem) + '</div>' : "";
    else st = '<div class="small faint">' + (v.problem ? esc(v.problem) : T("已关闭", "Off")) + '</div>';
    h += '<div class="item" style="display:block"><div style="display:flex;align-items:center;gap:10px"><div class="grow"><div class="name">' + esc(v.name) + '</div>' + st + '</div><div class="switch ' + (v.enabled ? "on" : "") + '" data-svc="' + v.id + '"></div></div>';
    if (v.enabled) {
      if (v.tip) h += '<div class="small" style="margin-top:3px">' + esc(v.tip) + '</div>';
      if (v.fix) h += '<div style="margin-top:6px"><button data-fix="' + v.id + '">' + esc(v.fix) + '</button></div>';
      if (v.keychain) h += '<div style="display:flex;align-items:center;gap:10px;margin-top:6px"><div class="grow"><div>' + T("读取钥匙串里的 Cursor 登录", "Read Cursor sign-in from Keychain") + '</div><div class="small">' + T("第一次会弹系统授权框，点「始终允许」，以后就不再问", "The first time, macOS asks for permission. Click Always Allow so it won’t ask again.") + '</div></div><div class="switch ' + (v.keychain.on ? "on" : "") + '" data-keychain="' + v.id + '"></div></div>';
      if (v.install) {
        h += '<div style="margin-top:6px"><button data-install="' + v.id + '">' + (showInstall[v.id] ? T("收起", "Hide") : T("怎么安装", "How to Install")) + '</button></div>';
        if (showInstall[v.id]) h += '<div class="small" style="margin-top:4px">' + TERMINAL[P] + T('，粘贴这条命令回车：', ', paste this command and press Return:') + '</div>' + cmdBox(v.install.cmd) + '<div class="small">' + esc(v.install.npmTip) + T('装好后回来点右上角的刷新。', 'When it’s installed, come back and click Refresh at the top right.') + '</div>';
      }
      const fm = !v.ok && fixMsg[v.id];
      if (fm) h += '<div class="' + (fm.cmd ? "err" : "small") + '" style="margin-top:4px">' + esc(fm.text) + '</div>' + (fm.cmd ? cmdBox(fm.cmd) : "");
      if (v.keyLink) h += '<div class="small" style="margin-top:5px">' + T('在哪拿：', 'Where to get it: ') + esc(v.keyLink.where) + ' <button class="link" data-keypage="' + v.id + '">' + esc(v.keyLink.label) + ' ›</button></div>';
      if (v.keyField) h += '<div style="display:flex;gap:6px;margin-top:6px"><input class="field" data-keyfor="' + v.id + '" type="password" placeholder="' + (v.manualKey ? T("已填过，重新填会覆盖", "Already set; a new one replaces it") : T("粘贴 API Key", "Paste API key")) + '"><button data-savekey="' + v.id + '">' + T("保存", "Save") + '</button></div>';
    }
    h += '</div>';
  }
  return h;
};
R.settings = () => {
  let h = head(T("设置", "Settings"));
  h += '<div class="item"><span class="grow">' + T("外观", "Appearance") + '</span><div class="seg">' + [["auto", T("跟随系统", "System")], ["light", T("浅色", "Light")], ["dark", T("深色", "Dark")]].map(([v, label]) => '<button data-theme="' + v + '" class="' + (v === S.theme ? "on" : "") + '">' + label + '</button>').join("") + '</div></div>';
  h += '<div class="item"><span class="grow">' + T("多久拉一次额度", "Refresh quota every") + '</span><div class="seg">' + S.refreshChoices.map((m) => '<button data-min="' + m + '" class="' + (m === S.refreshMinutes ? "on" : "") + '">' + m + T(' 分', ' min') + '</button>').join("") + '</div></div>';
  if (S.activeRefreshMinutes !== S.refreshMinutes) h += '<div class="small" style="margin-top:-4px;padding-bottom:6px">' + T('AI 正在干活，现在每 ' + S.activeRefreshMinutes + ' 分钟刷一次', 'AI is working, so refreshing every ' + S.activeRefreshMinutes + ' min for now') + '</div>';
  h += '<div class="item"><span class="grow">' + T("语言", "Language") + '</span><div class="seg">' + [["auto", T("跟随系统", "System")], ["zh", "简体中文"], ["en", "English"]].map(([v, label]) => '<button data-lang="' + v + '" class="' + (v === S.lang ? "on" : "") + '">' + label + '</button>').join("") + '</div></div>';
  if (autoOn() !== null) h += '<div class="item"><span class="grow">' + T("开机自动运行", "Launch at startup") + '</span><div class="switch ' + (autoOn() ? "on" : "") + '" id="auto"></div></div>';
  if (macErr) h += '<div class="err" style="padding-bottom:6px">' + esc(macErr) + '</div>';
  h += '<div class="item"><span class="grow small">' + T("版本 ", "Version ") + esc(S.version) + T(" · 端口 ", " · Port ") + S.port + '</span>' + (S.updateEnabled && !S.update ? '<button class="ghost" id="checkupdate">' + T("检查更新", "Check for Updates") + '</button>' : "") + '</div>';
  return h;
};

// ---- 弹窗
const M = {};
M.log = () => {
  const C = S.control;
  let h = '<div class="seg" style="margin-bottom:10px">' + FILTERS.map(([k, t]) => '<button data-filter="' + k + '" class="' + (logFilter === k ? "on" : "") + '" style="flex:1">' + t + '</button>').join("") + '</div>';
  let day = "", n = 0;
  for (const l of C.log) {
    const x = logText(l);
    if (!inFilter(x.cat)) continue;
    const dl = dayLabel(l.at);
    if (dl !== day) { h += '<div class="day">' + dl + '</div>'; day = dl; }
    const [icon, tint] = CAT[x.cat] || CAT.local;
    h += '<div class="log"><span class="t">' + hm(l.at) + '</span><span class="ic ' + tint + '">' + ic(icon, 12) + '</span><div class="grow ell"><span class="name">' + esc(x.who) + '</span> <span class="small" style="font-size:12.5px">' + esc(x.what) + '</span>' + (l.tool ? '<span class="tool">' + esc(TOOL_NAME[l.tool] || l.tool) + '</span>' : '') + '</div></div>';
    n++;
  }
  if (!n) h += '<div class="empty">' + T("这一类还没有记录", "Nothing here yet") + '</div>';
  h += '<div class="small faint" style="margin-top:12px">' + T("只记谁在什么时候做了什么，不记命令和对话内容。显示最近 100 条。", "Only who did what and when is recorded, never commands or chat content. Showing the latest 100.") + '</div>';
  return [T("遥控记录", "Remote Control Log"), h];
};
M.projects = () => {
  const C = S.control;
  let h = '<div class="small" style="margin-bottom:6px">' + T("手机上只看得到项目名字。这里列的是最近用过的和手动加的文件夹。", "Your phone only sees project names. Listed here are recently used folders and ones you added.") + '</div>';
  if (!C.projects.length) h += '<div class="empty">' + T("还没有。在下面加一个文件夹，或者先在电脑上用 Claude Code / Codex 开个会话", "None yet. Add a folder below, or start a Claude Code / Codex session on this computer first") + '</div>';
  for (const p of C.projects) h += '<div class="item"><span class="ic dim">' + ic("folder", 12) + '</span><div class="grow"><div class="name ell">' + esc(p.name) + '</div><div class="small" style="word-break:break-all">' + esc(p.path) + '</div></div><button class="ghost" data-hideproj="' + esc(p.path) + '">' + T("隐藏", "Hide") + '</button></div>';
  h += '<div style="display:flex;gap:6px;margin-top:10px"><input class="field" id="projadd" placeholder="' + T("文件夹路径，比如 ~/code/my-app", "Folder path, like ~/code/my-app") + '" value="' + esc(projDraft) + '"><button class="primary" id="projaddbtn">' + T("添加", "Add") + '</button></div>';
  if (projErr) h += '<div class="err" style="margin-top:4px">' + esc(projErr) + '</div>';
  h += '<div class="small" style="margin-top:6px">' + T("添加后，手机可以让 AI 在这个文件夹里读写文件、运行命令。文件夹里自带的 Claude Code 配置（.claude/settings.json）也会生效。", "Once added, your phone can have the AI read and write files and run commands in this folder. The folder’s own Claude Code settings (.claude/settings.json) also apply.") + '</div>';
  if (C.hiddenProjects.length) {
    h += '<div class="day" style="margin-top:14px">' + T("已隐藏", "Hidden") + '</div>';
    for (const p of C.hiddenProjects) h += '<div class="item"><span class="small grow" style="word-break:break-all">' + esc(p) + '</span><button class="ghost" data-unhideproj="' + esc(p) + '">' + T("恢复", "Restore") + '</button></div>';
  }
  return [T("可以发起对话的项目", "Projects You Can Chat In"), h];
};
M.pair = () => {
  let h = '<div class="small" style="line-height:1.65">' + T('一般直接在手机 Tokling 的「设置 → 连接电脑」里点这台电脑的名字（' + esc(S.hostName) + '）就行。点了没反应、看不到确认框时，用下面的配对码。', 'Usually you just tap this computer’s name (' + esc(S.hostName) + ') in Tokling on your phone under Settings → Connect to computer. If nothing happens or no prompt shows up, use the pairing code below.') + '</div>';
  if (S.pairCode) h += '<div class="code">' + esc(S.pairCode) + '</div><div class="small" style="text-align:center">' + T('在手机上点「用配对码和地址连接」，输入这 6 位数再点「配对」。' + Math.ceil(S.pairCodeLeftSec / 60) + ' 分钟内有效', 'On your phone, tap Connect with pairing code and address, enter these 6 digits and tap Pair. Valid for ' + Math.ceil(S.pairCodeLeftSec / 60) + ' min') + '</div>';
  else h += '<div style="margin:12px 0"><button class="primary wide" id="code">' + T("生成配对码", "Get Pairing Code") + '</button></div>';
  if (S.lanAddrs.length) {
    h += '<div class="day" style="margin-top:14px">' + T("这台电脑的地址", "This computer’s address") + '</div><div class="small">' + T('手机上找不到这台电脑时，把地址也填上' + (S.lanAddrs.length > 1 ? "，有几个就先试第一个" : "") + '：', 'If your phone can’t find this computer, enter the address too' + (S.lanAddrs.length > 1 ? " (try the first one first)" : "") + ':') + '</div>';
    for (const a of S.lanAddrs) h += '<div class="item"><span class="num grow" style="-webkit-user-select:text;user-select:text">' + esc(a) + '</span>' + copyBtn(a) + '</div>';
  } else h += '<div class="next need" style="margin-top:12px">' + T("这台电脑现在没连上局域网，手机找不到它。先连上 Wi-Fi 或网线。", "This computer isn’t on a local network, so your phone can’t find it. Connect to Wi-Fi or Ethernet first.") + '</div>';
  return [T("连接手机", "Connect a Phone"), h];
};
M.device = () => {
  const d = S.devices.find((x) => x.id === modal.id);
  if (!d) { modal = null; return null; }
  let h = '<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px"><span class="av">' + ic("phone", 16) + (d.online ? '<i class="on"></i>' : '') + '</span><div class="grow"><div class="name">' + esc(d.name) + '</div><div class="small">' + (d.online ? T("在线", "Online") : T("不在线", "Offline")) + '</div></div></div>';
  h += '<div class="kv"><span>' + T("连上的时间", "Connected") + '</span><span>' + md(d.pairedAt) + ' ' + hm(d.pairedAt) + '</span></div>';
  h += '<div class="kv"><span>' + T("最近一次用", "Last used") + '</span><span>' + (d.lastSeenAt ? ago(d.lastSeenAt) : T("还没记录", "Not yet")) + '</span></div>';
  h += '<div class="kv"><span>' + T("遥控", "Remote Control") + '</span><span>' + (d.granted ? (SCOPE[d.scope] || T("已允许", "Allowed")) : T("没开通", "Not set up")) + '</span></div>';
  h += '<div class="btns">' + (d.granted ? '<button data-revoke="' + esc(d.id) + '">' + T("收回遥控", "Revoke Remote Control") + '</button>' : '') + '<button class="danger" data-rm="' + esc(d.id) + '">' + T("断开这台手机", "Disconnect Phone") + '</button></div>';
  h += '<div class="small faint" style="margin-top:10px">' + T("断开后手机要重新连接；收回遥控后手机还能看额度，但要在手机上重新申请才能遥控。", "After disconnecting, the phone has to connect again. After revoking Remote Control, the phone can still see quota but must request Remote Control again.") + '</div>';
  return [T("手机详情", "Phone Details"), h];
};
function renderModal() {
  const el = $("modal");
  if (!modal) { el.className = ""; el.innerHTML = ""; return; }
  // 正在弹窗里打字时不重画，免得光标、输入法被打断
  if (el.className === "open" && el.dataset.k === modal.k && document.activeElement && el.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  const r = M[modal.k]();
  if (!r) { el.className = ""; el.innerHTML = ""; return; }
  // 同一个弹窗只换内容，不重建外框（重建会重放滑入动画，每 3 秒闪一下）
  const body = el.className === "open" && el.dataset.k === modal.k ? el.querySelector(".mb") : null;
  if (body) { body.innerHTML = r[1]; return; }
  el.dataset.k = modal.k;
  el.innerHTML = '<div class="sheet"><div class="mh"><h3>' + r[0] + '</h3><button class="iconbtn ghost" id="closemodal" title="' + T("关闭", "Close") + '">' + ic("close", 15) + '</button></div><div class="mb">' + r[1] + '</div></div>';
  el.className = "open";
}

// 内容没变就不碰 DOM：液面动画不会每 3 秒重来，输入框也不会被清掉
const setHTML = (el, h) => { if (el._h !== h) { el.innerHTML = h; el._h = h; } };
function render() {
  if (!S) return;
  const home = view === "home";
  // 顶部：主页是标志和运行状态，管理页是返回
  setHTML($("top"), home
    ? '<div class="hcard"><div class="logo"><i></i><i></i></div><div class="grow"><h1>' + T("Tokling 小助手", "Tokling Helper") + '</h1><div class="sub"><span class="dot"></span><span class="ell">' + T("运行中", "Running") + ' · ' + esc(S.hostName) + '</span></div></div></div><button class="iconbtn' + (refreshing ? " spin" : "") + '" id="refresh" title="' + T("立即刷新额度", "Refresh Quota Now") + '">' + ic("refresh", 18) + '</button>'
    : '<div class="hcard" data-view="home" style="cursor:pointer"><span class="iconbtn sm">' + ic("back", 16) + '</span><div class="grow"><h1>' + T("管理", "Manage") + '</h1><div class="sub ell">' + T("手机、遥控、服务和设置", "Phones, Remote Control, services, settings") + '</div></div></div>');
  // 顶部提示：从压缩包里直接打开的（Windows）、连上手机后建议开机自动运行（Mac 菜单栏应用自己显示这条）
  let n = "";
  if (S.runningFromTemp) n += '<div class="next need">' + T('<b>先把小助手解压到固定位置</b><br>现在是在压缩包里直接打开的，关掉后文件会被系统清掉，开机自动运行也会失效。在右下角托盘的小眼睛上点右键退出小助手，然后右键压缩包选「全部解压缩」，把解出来的 Tokling 文件夹放到「文档」这类固定位置，再从那里双击 Tokling.exe。', '<b>Extract the Helper to a permanent folder first</b><br>It’s running straight from the zip, so Windows will clean up the files when it closes, and launch at startup won’t work. Right-click the little eyes in the tray at the bottom right to quit the Helper, right-click the zip and choose Extract All, move the Tokling folder somewhere permanent like Documents, then double-click Tokling.exe there.') + '</div>';
  else if (home && S.devices.length && autoOn() === false && !S.autostartHintDismissed) n += '<div class="next" style="display:flex;align-items:center;gap:10px"><span style="flex:1">' + T("想让手机随时看到数据，打开「开机自动运行」", "To keep data on your phone up to date, turn on Launch at startup") + '</span><button class="ghost" id="noauto">' + T("不用", "No Thanks") + '</button><div class="switch" id="autohint"></div></div>';
  setHTML($("notice"), n);
  // 这一页有哪些块：[编号, 内容, 是不是一整张卡]
  const C = S.control;
  const blocks = [];
  if (home) {
    if (C.enrolling) blocks.push(["enroll", '<div class="next need" style="margin:0">' + T('<b>「' + esc(C.enrolling) + '」正在申请遥控</b><br>看屏幕上弹出的确认框，核对数字后点“允许”；没看到的话可能被别的窗口挡住了。', '<b>“' + esc(C.enrolling) + '” is requesting Remote Control</b><br>Check the prompt on screen, make sure the numbers match, then click Allow. If you don’t see it, another window may be covering it.') + '</div>', true]);
    // 还没连手机：连手机是第一件事，放最上面
    if (!S.devices.length) blocks.push(["phones", R.phones(), true]);
    blocks.push(["quota", R.quota(), false]);
    blocks.push(["live", R.live(), true]);
    if (S.devices.length) blocks.push(["status", R.status(), true]);
  } else {
    blocks.push(["phones", R.phones(), true], ["control", R.control(), true], ["services", R.services(), true], ["settings", R.settings(), true]);
  }
  // 已有的节点挪位置，不整页重画
  const main = $("main");
  const ids = blocks.map((b) => view + "-" + b[0]);
  blocks.forEach(([k, , card], i) => {
    const id = view + "-" + k;
    let sec = $(id);
    if (!sec) { sec = document.createElement("section"); sec.id = id; }
    sec.className = card ? "card" + (k === "status" ? " go" : "") : "";
    if (k === "status") sec.dataset.view = "manage"; else delete sec.dataset.view;
    if (main.children[i] !== sec) main.insertBefore(sec, main.children[i] || null);
  });
  [...main.children].forEach((c) => { if (!ids.includes(c.id)) c.remove(); });
  for (const [k, h] of blocks) {
    // 服务区的 Key 输入框正在打字时不重画这一块，免得把内容清掉
    if (k === "services" && document.activeElement && document.activeElement.dataset && document.activeElement.dataset.keyfor) continue;
    setHTML($(view + "-" + k), h);
  }
  // 新版本
  const u = S.update;
  const P = plat();
  $("update").style.display = u ? "" : "none";
  if (u) {
    const how = !u.url ? T("到当初下载 Tokling 小助手的地方下载新版。", "Download the new version from where you got the Tokling Helper.")
      : P === "win" ? T("点「下载」会用浏览器下载新的压缩包。下载好后先在右下角托盘的小眼睛上点右键退出小助手，把压缩包解压后覆盖原来的 Tokling 文件夹，再双击 Tokling.exe。", "Download gets the new zip in your browser. Then right-click the little eyes in the tray to quit the Helper, extract the zip over the old Tokling folder, and double-click Tokling.exe.")
      : P === "mac" ? T("点「下载」会用浏览器下载安装包。下载好后打开它，把 Tokling Helper 拖进「应用程序」替换旧的，再重新打开。", "Download gets the installer in your browser. Open it, drag Tokling Helper into Applications to replace the old one, then open it again.")
      : T("点「下载」会用浏览器打开下载页。", "Download opens the download page in your browser.");
    setHTML($("update"), '<div class="item" style="padding:0"><div class="grow"><div class="name">' + T("小助手有新版本 ", "Helper update available: ") + esc(u.version) + '</div><div class="small">' + (u.notes ? esc(u.notes) + " · " : "") + T("现在是 ", "you have ") + esc(S.version) + '</div></div>' + (u.url ? '<button class="primary" id="getupdate">' + T("下载", "Download") + '</button>' : '') + '</div><div class="small" style="margin-top:6px">' + how + '</div>');
  }
  // 底栏：管理、多久前更新、退出
  const quit = embed === "mac" && !macBridge ? "" : '<button class="ghost" id="quit">' + T("退出", "Quit") + '</button>';
  setHTML($("foot"), (home ? '<button class="ghost" data-view="manage">' + ic("settings", 14) + T("管理", "Manage") + '</button>' : '<button class="ghost" data-view="home">' + ic("back", 14) + T("返回", "Back") + '</button>') + '<span class="when"><span class="dot' + (S.lastRefreshAt ? "" : " off") + '"></span>' + T(ago(S.lastRefreshAt) + "更新", "Updated " + ago(S.lastRefreshAt)) + '</span>' + quit);
  renderModal();
}

async function load() { toMac({ state: true }); try { S = await api("/local/state"); render(); } catch {} }
document.addEventListener("click", async (e) => {
  // 点弹窗外的暗处关掉弹窗
  if (e.target.id === "modal") { modal = null; projErr = ""; render(); return; }
  const el = e.target.closest("button,.switch,.nav,[data-view]"); if (!el || busy) return;
  if (el.disabled) return;
  busy = true;
  try {
    if (el.id === "refresh") { refreshing = true; render(); try { S = await api("/local/refresh", {}); } finally { refreshing = false; } }
    else if (el.id === "closemodal") { modal = null; projErr = ""; }
    else if (el.dataset.open) modal = { k: el.dataset.open };
    else if (el.dataset.dev) modal = { k: "device", id: el.dataset.dev };
    else if (el.id === "addphone") modal = { k: "pair" };
    else if (el.id === "code") { await api("/local/pair-code", {}); await load(); }
    else if (el.id === "dedupe") { const j = await api("/local/devices/dedupe", {}); S = j; }
    else if (el.dataset.rm) { if (confirm(T("断开这台手机？之后要重新连接。", "Disconnect this phone? It will need to connect again."))) { S = await api("/local/devices/remove", { id: el.dataset.rm }); modal = null; } }
    else if (el.id === "ctl") { const j = await api("/local/control/enable", { on: !S.control.enabled }); S.control = j; hookErr = j.error ? T("终端会话的手机批准没关掉：", "Couldn’t turn off phone approvals for terminal sessions: ") + j.error : ""; await load(); }
    else if (el.id === "relay") { if (S.relay.enabled || confirm(T("打开后，已配对的手机出了这个 Wi-Fi 也能经 Tokling 的中转服务器连到这台电脑。遥控的内容端到端加密，中转服务器看不到。要打开吗？", "Once on, paired phones can reach this computer through Tokling’s relay server when they’re away from this Wi-Fi. Remote Control content is end-to-end encrypted, so the relay can’t read it. Turn it on?"))) S = await api("/local/relay", { on: !S.relay.enabled }); }
    else if (el.id === "hook") { const on = !(S.control.hook.on || S.control.hook.installed); try { S.control = await api("/local/control/hook", { on }); hookErr = ""; } catch (err) { hookErr = (on ? T("没打开：", "Couldn’t turn on: ") : T("没关掉：", "Couldn’t turn off: ")) + err.message; } }
    else if (el.id === "hookcmd") showHookCmd = !showHookCmd;
    else if (el.id === "projaddbtn") { const inp = $("projadd"); const v = inp.value.trim(); inp.blur(); if (!v) return; try { S.control = await api("/local/control/projects", { add: v }); projDraft = ""; projErr = ""; } catch (err) { projDraft = v; projErr = err.message; } }
    else if (el.dataset.hideproj) S.control = await api("/local/control/projects", { hide: el.dataset.hideproj });
    else if (el.dataset.unhideproj) S.control = await api("/local/control/projects", { unhide: el.dataset.unhideproj });
    else if (el.dataset.revoke) { if (confirm(T("收回这台手机的遥控权限？之后要在手机上重新申请。", "Revoke Remote Control for this phone? It will need to request it again."))) { S.control = await api("/local/control/revoke", { id: el.dataset.revoke }); await load(); } }
    else if (el.dataset.filter) logFilter = el.dataset.filter;
    else if (el.dataset.view) { view = el.dataset.view; window.scrollTo(0, 0); }
    else if (el.dataset.theme) { const t = el.dataset.theme; document.documentElement.dataset.theme = t; S = await api("/local/settings", { theme: t }); }
    else if (el.dataset.min) S = await api("/local/settings", { refreshMinutes: Number(el.dataset.min) });
    else if (el.dataset.lang) { if (el.dataset.lang !== S.lang) { await api("/local/settings", { lang: el.dataset.lang }); if (macBridge) toMac({ lang: el.dataset.lang }); location.reload(); } return; }
    else if (el.id === "auto" || el.id === "autohint") { if (macBridge) toMac({ autostart: !macAuto }); else S = await api("/local/settings", { autostart: !S.autostart }); }
    else if (el.id === "noauto") S = await api("/local/settings", { dismissAutostartHint: true });
    else if (el.dataset.copy !== undefined) { if (await copyText(el.dataset.copy)) { copied = el.dataset.copy; copiedAt = Date.now(); setTimeout(render, 2600); } else alert(T("没复制上，手动选中文字复制吧", "Couldn’t copy. Select the text and copy it manually.")); }
    else if (el.dataset.install) showInstall[el.dataset.install] = !showInstall[el.dataset.install];
    else if (el.dataset.keypage) await api("/local/open-key-page", { id: el.dataset.keypage });
    else if (el.dataset.svc) { const v = S.services.find((x) => x.id === el.dataset.svc); S = await api("/local/service", { id: v.id, enabled: !v.enabled }); }
    else if (el.dataset.keychain) { const v = S.services.find((x) => x.id === el.dataset.keychain); S = await api("/local/service", { id: v.id, keychain: !v.keychain.on }); }
    else if (el.dataset.fix) {
      const id = el.dataset.fix;
      el.textContent = T("正在打开终端…", "Opening Terminal…");
      try { S = await api("/local/service", { id, fix: true }); fixMsg[id] = { text: T("终端已经打开，登录命令已经在跑了。", "Terminal is open and the sign-in command is running. ") + (S.tip || "") }; }
      catch (err) { fixMsg[id] = { text: err.message, cmd: err.data && err.data.cmd }; }
    }
    else if (el.dataset.savekey) { const inp = document.querySelector('[data-keyfor="' + el.dataset.savekey + '"]'); if (!inp.value.trim()) return; el.textContent = T("检查中…", "Checking…"); S = await api("/local/service", { id: el.dataset.savekey, key: inp.value }); inp.value = ""; }
    else if (el.id === "getupdate") await api("/local/open-update", {});
    else if (el.id === "checkupdate") { el.textContent = T("检查中…", "Checking…"); S = await api("/local/check-update", {}); if (!S.update) alert(T("已经是最新版本", "You’re up to date")); }
    else if (el.id === "quit") { if (confirm(T("退出后手机就收不到数据了，确定退出？", "Your phone won’t get data after the Helper quits. Quit anyway?"))) { if (macBridge) { toMac({ quit: true }); return; } await api("/local/quit", {}); document.body.innerHTML = '<p style="padding:30px;text-align:center;color:var(--dim)">' + T("小助手已退出，可以关掉这个窗口了", "The Helper has quit. You can close this window.") + '</p>'; return; } }
  } catch (err) { alert(err.message); }
  finally { busy = false; render(); }
});
document.addEventListener("input", (e) => { if (e.target.id === "projadd") projDraft = e.target.value; });
document.addEventListener("keydown", (e) => {
  if (e.target.id === "projadd" && e.key === "Enter") $("projaddbtn").click();
  if (e.key === "Escape" && modal) { modal = null; projErr = ""; render(); }
  else if (e.key === "Escape" && view !== "home" && e.target.tagName !== "INPUT") { view = "home"; render(); }
});
load(); setInterval(load, 3000);
</script></body></html>`;

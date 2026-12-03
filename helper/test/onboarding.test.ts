// 新手引导相关：局域网地址、平台、压缩包里运行、打开终端登录、面板上每家服务给什么按钮
import { describe, expect, test } from "bun:test";
import { normalizeLayout } from "../src/config";
import { lanAddresses, platformTag, runningFromTemp } from "../src/hostinfo";
import { panelRoute, panelState, type PanelHost } from "../src/panel";
import { HOOK_OFF_TIP, KEYCHAIN_DENIED, keychainFailure, openLoginTerminal, SERVICE_INFO, TOOL_INSTALL, type Runner } from "../src/services";
import type { ProviderSnapshot, Snapshot } from "../src/types";

describe("局域网地址", () => {
  test("只列 IPv4 非回环、非链路本地，多块网卡都列、不重复", () => {
    const ifaces: any = {
      lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }, { address: "::1", family: "IPv6", internal: true }],
      en0: [{ address: "fe80::1", family: "IPv6", internal: false }, { address: "192.168.1.18", family: "IPv4", internal: false }],
      en1: [{ address: "169.254.3.4", family: "IPv4", internal: false }],
      utun: [{ address: "10.0.0.5", family: 4, internal: false }],
      dup: [{ address: "192.168.1.18", family: "IPv4", internal: false }],
    };
    expect(lanAddresses(ifaces)).toEqual(["192.168.1.18", "10.0.0.5"]);
  });
  test("没有网卡时是空的", () => {
    expect(lanAddresses({})).toEqual([]);
  });
});

test("平台标记", () => {
  expect(platformTag("darwin")).toBe("mac");
  expect(platformTag("win32")).toBe("win");
  expect(platformTag("linux")).toBe("other");
});

describe("从压缩包里直接打开", () => {
  const tmp = "C:\\Users\\a\\AppData\\Local\\Temp";
  test("在临时目录里算", () => {
    expect(runningFromTemp("C:\\Users\\a\\AppData\\Local\\Temp\\Temp1_TokenPet.zip\\Tokling\\Tokling.exe", "win32", tmp)).toBe(true);
    expect(runningFromTemp("C:/Users/a/AppData/Local/Temp/x/TokenPet.exe", "win32", tmp)).toBe(true);
    // TEMP 改到别处时，看路径里的 Temp1_xxx.zip
    expect(runningFromTemp("D:\\tmp\\Temp2_TokenPet-1.0.zip\\Tokling\\Tokling.exe", "win32", "E:\\other")).toBe(true);
  });
  test("固定位置、Mac、用 bun 跑源码都不算", () => {
    expect(runningFromTemp("C:\\Users\\a\\Documents\\Tokling\\Tokling.exe", "win32", tmp)).toBe(false);
    expect(runningFromTemp("/private/var/folders/x/T/tokenpet", "darwin", "/private/var/folders/x/T")).toBe(false);
    expect(runningFromTemp("C:\\Users\\a\\AppData\\Local\\Temp\\bun.exe", "win32", tmp)).toBe(false);
  });
});

test("钥匙串失败原因：44 是没有这一项，其他算被拒", () => {
  expect(keychainFailure({ status: 44 })).toBe("missing");
  expect(keychainFailure({ status: 128 })).toBe("denied");
  expect(keychainFailure({ status: null, signal: "SIGTERM" })).toBe("denied");
});

describe("在终端里打开登录命令", () => {
  const recorder = (code: number) => {
    const calls: string[][] = [];
    const run: Runner = async (cmd) => {
      calls.push(cmd);
      return code;
    };
    return { calls, run };
  };
  test("Claude 用 claude auth login，不是光跑 claude", async () => {
    const { calls, run } = recorder(0);
    const r = await openLoginTerminal("claude", run, "darwin");
    expect(r.ok).toBe(true);
    expect(calls[0][0]).toBe("osascript");
    expect(calls[0].join(" ")).toContain("claude auth login");
    if (r.ok) expect(r.tip).toContain("/login");
  });
  test("Mac 上 osascript 失败时如实说，并给出可复制的命令", async () => {
    const { run } = recorder(1);
    const r = await openLoginTerminal("codex", run, "darwin");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain("自动化");
      expect(r.cmd).toBe("codex login");
    }
  });
  test("Windows 用 start 开命令行窗口", async () => {
    const { calls, run } = recorder(0);
    expect((await openLoginTerminal("codex", run, "win32")).ok).toBe(true);
    expect(calls[0].slice(0, 3)).toEqual(["cmd", "/c", "start"]);
  });
  test("其他系统不开终端，直接给命令", async () => {
    const { calls, run } = recorder(0);
    const r = await openLoginTerminal("claude", run, "linux");
    expect(calls.length).toBe(0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.cmd).toBe("claude auth login");
  });
  test("没有登录命令的服务", async () => {
    const { run } = recorder(0);
    expect((await openLoginTerminal("deepseek", run, "darwin")).ok).toBe(false);
  });
});

/** 假的面板宿主：providers 是快照里的服务，tools 是本机装没装 claude / codex */
function host(providers: Partial<ProviderSnapshot>[] | null, tools: Record<string, { installed: boolean }> = { claude: { installed: true }, codex: { installed: true } }, dismissed = false): PanelHost {
  const snap = providers ? ({ providers: providers.map((p) => ({ windows: [], kind: "subscription", ...p })) } as unknown as Snapshot) : null;
  return {
    hostName: "测试电脑",
    port: 47615,
    devices: () => [],
    removeDevice: () => {},
    dedupeDevices: () => 0,
    layout: () => normalizeLayout(null),
    setLayout: () => {},
    snapshot: () => snap,
    sessions: () => ({ sessions: [], today: { turnsDone: 0, workSec: 0 } }) as any,
    lastRefreshAt: () => 0,
    refreshMinutes: () => 10,
    activeRefreshMinutes: () => 10,
    lang: () => "auto",
    setLang: () => {},
    theme: () => "auto",
    setTheme: () => {},
    setRefreshMinutes: () => {},
    refreshNow: async () => null,
    newPairCode: () => "123456",
    pairCodeLeftSec: () => 0,
    currentPairCode: () => "",
    quit: () => {},
    setEnabled: () => {},
    setKey: () => {},
    hasManualKey: () => false,
    isEnabled: () => true,
    update: () => null,
    updateEnabled: () => false,
    checkUpdate: async () => null,
    control: () => ({ tools }) as any,
    relay: () => ({ enabled: false, state: "off", detail: null, url: "https://relay.example" }),
    setRelay: () => {},
    autostartHintDismissed: () => dismissed,
    dismissAutostartHint: () => {},
  };
}
const svc = (st: ReturnType<typeof panelState>, id: string) => st.services.find((s) => s.id === id)!;

describe("面板上的服务", () => {
  test("Claude 有历史数据但登录过期（status ok、error 有值）也给修复按钮", () => {
    const st = panelState(host([{ id: "claude", name: "Claude Code", status: "ok", error: "Claude 的登录过期了" }]), "darwin");
    const c = svc(st, "claude");
    expect(c.ok).toBe(false);
    expect(c.fix).toBe(SERVICE_INFO.claude.fix!);
    expect(c.install).toBeNull();
  });
  test("好好的就不给修复按钮", () => {
    const st = panelState(host([{ id: "claude", name: "Claude Code", status: "ok" }]), "darwin");
    expect(svc(st, "claude").fix).toBeNull();
  });
  test("没装 Claude Code / Codex 时给安装方法，不给“在终端里登录”", () => {
    const st = panelState(
      host([{ id: "claude", name: "Claude Code", status: "notConfigured" }, { id: "codex", name: "Codex", status: "error", error: "x" }], { claude: { installed: false }, codex: { installed: false } }),
      "darwin",
    );
    for (const id of ["claude", "codex"]) {
      expect(svc(st, id).fix).toBeNull();
      expect(svc(st, id).install?.cmd).toBe(SERVICE_INFO[id].install!.cmd);
    }
    expect(svc(st, "claude").install?.cmd).toBe("npm install -g @anthropic-ai/claude-code");
    expect(svc(st, "codex").install?.cmd).toBe("npm install -g @openai/codex");
  });
  test("还没读完时显示正在读取，Mac 上的 Claude 先说钥匙串怎么点；不给修复按钮", () => {
    const mac = svc(panelState(host(null), "darwin"), "claude");
    expect(mac.problem).toBe("正在读取…");
    expect(mac.tip).toContain("始终允许");
    expect(mac.fix).toBeNull();
    expect(svc(panelState(host(null), "win32"), "claude").tip).toBeNull();
  });
  test("读过了但电脑上没有（快照里不发）：不再一直显示正在读取，给装法", () => {
    const h = { ...host([{ id: "codex", name: "Codex", status: "ok" }], { claude: { installed: false } }), providerStatus: () => "notConfigured" };
    const c = svc(panelState(h, "win32"), "claude");
    expect(c.problem).toBe(SERVICE_INFO.claude.setup!);
    expect(c.install?.cmd).toBe("npm install -g @anthropic-ai/claude-code");
    expect(svc(panelState(h, "win32"), "grok").problem).toBe(SERVICE_INFO.grok.setup!);
  });
  test("第一次启动时没检测到、被关掉的：面板上说电脑上没有、要用就打开，不给装法按钮（打开后才给）", () => {
    const h = { ...host([], { claude: { installed: false } }), isEnabled: (id: string) => id !== "claude", providerStatus: () => "notConfigured" };
    const c = svc(panelState(h, "win32"), "claude");
    expect(c.enabled).toBe(false);
    expect(c.missing).toBe(true);
    expect(c.problem).toContain("没检测到");
    expect(c.install).toBeNull();
    const k = svc(panelState({ ...h, isEnabled: () => false }, "win32"), "deepseek");
    expect(k.problem).toContain("Key");
  });
  test("钥匙串被拒时错误本身就是那句说明，不重复", () => {
    const c = svc(panelState(host([{ id: "claude", name: "Claude Code", status: "error", error: KEYCHAIN_DENIED }]), "darwin"), "claude");
    expect(c.problem).toBe(KEYCHAIN_DENIED);
    expect(c.tip).toBeNull();
  });
  test("要填 Key 的服务都带“去哪拿”；没配 Key 不算没读完", () => {
    const st = panelState(host([{ id: "claude", name: "Claude Code", status: "ok" }]), "darwin");
    for (const id of ["deepseek", "kimi", "kimi-code"]) {
      const v = svc(st, id);
      expect(v.keyLink?.label).toContain("拿 Key");
      expect(v.problem).toBe(SERVICE_INFO[id].setup!);
    }
    expect(svc(st, "deepseek").keyLink?.where).toBe("platform.deepseek.com → API keys");
  });
  test("状态里带局域网地址、平台、开机自启提示有没有关掉", () => {
    const st = panelState(host(null, undefined, true), "win32");
    expect(Array.isArray(st.lanAddrs)).toBe(true);
    expect(st.platform).toBe("win32");
    expect(st.autostartHintDismissed).toBe(true);
    expect(st.runningFromTemp).toBe(false);
  });
});

describe("没装 AI 工具时的装法", () => {
  test("三家都有装法，命令和手机端一致", () => {
    expect(Object.keys(TOOL_INSTALL).sort()).toEqual(["antigravity", "claude", "codex"]);
    expect(TOOL_INSTALL.claude.cmd).toBe("npm install -g @anthropic-ai/claude-code");
    expect(TOOL_INSTALL.codex.cmd).toBe("npm install -g @openai/codex");
    expect(TOOL_INSTALL.codex.login).toBe("codex login");
    // Antigravity 装的是桌面应用，没有 npm 命令，要写下载地址
    expect(TOOL_INSTALL.antigravity.cmd).toBeUndefined();
    expect(TOOL_INSTALL.antigravity.before).toContain("antigravity.google");
    expect(TOOL_INSTALL.antigravity.after).toContain("agy");
    expect(SERVICE_INFO.antigravity.setup).toContain("antigravity.google");
  });
  test("钩子关着时说清 Antigravity 不支持、手机要开着", () => {
    expect(HOOK_OFF_TIP).toContain("Antigravity 暂不支持");
    expect(HOOK_OFF_TIP).toContain("手机要开着 Tokling");
  });
});

describe("面板上的 Grok 和 Cursor", () => {
  test("服务页里有 Grok 和 Cursor", () => {
    const st = panelState(host([]), "darwin");
    expect(st.services.map((s) => s.id)).toEqual(expect.arrayContaining(["grok", "cursor"]));
  });
  test("Mac 上 Cursor 有“读取钥匙串里的登录”开关，Windows 上没有", () => {
    const h = { ...host([{ id: "cursor", name: "Cursor", status: "notConfigured" }]), cursorKeychain: () => false, cursorEncrypted: () => false };
    expect(svc(panelState(h, "darwin"), "cursor").keychain).toEqual({ on: false });
    expect(svc(panelState(h, "win32"), "cursor").keychain).toBeNull();
    expect(svc(panelState(h, "darwin"), "grok").keychain).toBeNull();
  });
  test("登录加了密、开关没开：告诉用户打开开关", () => {
    const h = { ...host([{ id: "cursor", name: "Cursor", status: "notConfigured" }]), cursorKeychain: () => false, cursorEncrypted: () => true };
    expect(svc(panelState(h, "darwin"), "cursor").problem).toContain("打开下面的开关");
  });
  test("点开关：存配置、刷新", async () => {
    const got: boolean[] = [];
    let refreshed = 0;
    const h = { ...host([]), refreshNow: async () => refreshed++, cursorKeychain: () => got.at(-1) ?? false, cursorEncrypted: () => true, setCursorKeychain: (on: boolean) => got.push(on) };
    const url = new URL("http://127.0.0.1:47615/local/service");
    const req = new Request(url, { method: "POST", headers: { host: "127.0.0.1:47615", "content-type": "application/json" }, body: JSON.stringify({ id: "cursor", keychain: true }) });
    const r = await panelRoute(h, req, url, "127.0.0.1");
    expect(r!.status).toBe(200);
    expect(got).toEqual([true]);
    expect(refreshed).toBe(1);
  });
});

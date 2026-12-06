// 电脑端面板首页三 Tab（额度 / 现场 / 省钱）：panelState 省钱数据、panelLive、GET /local/live、事件环与 /ui 检查
import { describe, expect, test } from "bun:test";
import { normalizeLayout } from "../src/config";
import { bilingual, tr, withLang } from "../src/i18n";
import { BRAND_COLORS, panelLive, panelRoute, panelState, type PanelHost } from "../src/panel";
import { PROVIDER_IDS } from "../src/snapshot";
import { SessionTracker } from "../src/sessions/tracker";
import type { ProjectBrief, ProviderSnapshot, SessionEvent, SessionsState, Snapshot } from "../src/types";

function makeHost(opts: {
  snapshot?: Snapshot | null;
  sessions?: SessionsState;
  topProjectsToday?: ProjectBrief[];
  recentEvents?: SessionEvent[];
} = {}): PanelHost {
  return {
    hostName: "测试电脑",
    port: 47615,
    devices: () => [],
    removeDevice: () => {},
    dedupeDevices: () => 0,
    layout: () => normalizeLayout(null),
    setLayout: () => {},
    snapshot: () => opts.snapshot ?? null,
    sessions: () =>
      opts.sessions ?? {
        version: 1,
        now: "2026-12-06T08:00:00.000Z",
        seq: 0,
        contentLevel: "detail",
        sessions: [],
        today: { turnsDone: 0, turnsAborted: 0, workSec: 0, longestTurnSec: 0 },
      },
    ...(opts.topProjectsToday ? { topProjectsToday: () => opts.topProjectsToday! } : {}),
    ...(opts.recentEvents ? { recentEvents: (limit = 15) => opts.recentEvents!.slice(0, limit) } : {}),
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
    control: () => ({ tools: { claude: { installed: true }, codex: { installed: true } } }) as any,
    relay: () => ({ enabled: false, state: "off", detail: null, url: "" }),
    setRelay: () => {},
    autostartHintDismissed: () => false,
    dismissAutostartHint: () => {},
  };
}

describe("panelState 省钱与用量数据", () => {
  test("快照为空时 totals 为 null，providers 为空数组", () => {
    const st = panelState(makeHost({ snapshot: null }));
    expect(st.totals).toBeNull();
    expect(st.providers).toEqual([]);
  });

  test("带出 totals、月费、30 天用量柱状图数据和余额明细（过滤掉 disabled / notConfigured）", () => {
    const claude: ProviderSnapshot = {
      id: "claude",
      name: "Claude Code",
      kind: "subscription",
      status: "ok",
      plan: "Max 5x",
      monthlyPriceUSD: 100,
      windows: [{ id: "five_hour", label: "5 小时", usedPercent: 25, resetsAt: null, windowMinutes: 300 }],
      usage: {
        today: { tokens: 120_000, inputTokens: 80_000, outputTokens: 40_000, cacheReadTokens: 0, cacheWriteTokens: 0, costUSD: 4.5 },
        last30d: { tokens: 9_800_000, inputTokens: 6_000_000, outputTokens: 3_800_000, cacheReadTokens: 0, cacheWriteTokens: 0, costUSD: 350.25 },
        daily: [
          { date: "2026-12-05", tokens: 300_000, costUSD: 12.1 },
          { date: "2026-12-06", tokens: 120_000, costUSD: 4.5 },
        ],
        topModels: [],
        unpricedModels: [],
      },
      updatedAt: "2026-12-06T08:00:00.000Z",
    };
    const deepseek: ProviderSnapshot = {
      id: "deepseek",
      name: "DeepSeek",
      kind: "balance",
      status: "ok",
      windows: [],
      balance: { amount: 88.5, currency: "CNY", detail: "充值 80 + 赠送 8.5", spentToday: 1.2, spent30d: 15.6, trackedDays: 10 },
      updatedAt: "2026-12-06T08:00:00.000Z",
    };
    const off: ProviderSnapshot = {
      id: "grok",
      name: "Grok",
      kind: "subscription",
      status: "disabled",
      windows: [],
      updatedAt: "2026-12-06T08:00:00.000Z",
    };
    const snap: Snapshot = {
      version: 1,
      generatedAt: "2026-12-06T08:00:00.000Z",
      host: { id: "h1", name: "测试电脑" },
      providers: [claude, deepseek, off],
      totals: { last30dCostUSD: 350.25, subscriptionUSD: 100, savedUSD: 250.25, todayTokens: 120_000, todayCostUSD: 4.5 },
    };

    const st = panelState(makeHost({ snapshot: snap }));
    expect(st.totals).toEqual(snap.totals);
    expect(st.providers.map((p) => p.id)).toEqual(["claude", "deepseek"]);
    expect(st.providers[0]).toMatchObject({
      id: "claude",
      kind: "subscription",
      monthlyPriceUSD: 100,
      usage: {
        today: { tokens: 120_000, costUSD: 4.5 },
        last30d: { tokens: 9_800_000, costUSD: 350.25 },
        daily: [
          { date: "2026-12-05", tokens: 300_000, costUSD: 12.1 },
          { date: "2026-12-06", tokens: 120_000, costUSD: 4.5 },
        ],
      },
    });
    expect(st.providers[1]).toMatchObject({
      id: "deepseek",
      kind: "balance",
      monthlyPriceUSD: null,
      balance: { amount: 88.5, currency: "CNY", detail: "充值 80 + 赠送 8.5", spentToday: 1.2, spent30d: 15.6, trackedDays: 10 },
      usage: null,
    });
  });
});

describe("panelLive 与 GET /local/live", () => {
  const sampleSessions: SessionsState = {
    version: 1,
    now: "2026-12-06T08:00:00.000Z",
    seq: 10,
    contentLevel: "detail",
    sessions: [
      { key: "claude:1", tool: "claude", project: "token-pet", state: "working", phase: "tool", confidence: "high", source: "log", action: { kind: "shell", name: "Bash", summary: "bun test", startedAt: "2026-12-06T07:59:50.000Z" }, updatedAt: "2026-12-06T08:00:00.000Z" },
      { key: "codex:2", tool: "codex", project: "api-srv", state: "stalled", confidence: "high", source: "log", updatedAt: "2026-12-06T07:55:00.000Z" },
      { key: "claude:3", tool: "claude", project: "web-app", state: "needsAction", need: "permission", confidence: "high", source: "log", action: { kind: "edit", name: "Edit", startedAt: "2026-12-06T07:59:00.000Z" }, updatedAt: "2026-12-06T07:59:30.000Z" },
      { key: "claude:4", tool: "claude", project: "done-proj", state: "idle", confidence: "high", source: "log", updatedAt: "2026-12-06T07:40:00.000Z" },
    ],
    today: { turnsDone: 12, turnsAborted: 1, workSec: 5400, longestTurnSec: 920 },
  };

  test("统计正在跑（working + stalled）、等你批准、今日统计、前 3 个最费项目与最近事件（含双语解析）", () => {
    const evs: SessionEvent[] = [
      {
        seq: 10,
        at: "2026-12-06T07:59:30.000Z",
        key: "claude:3",
        type: "needsAction",
        session: { ...sampleSessions.sessions[2]!, last: { outcome: "failed", endedAt: "2026-12-06T07:59:30.000Z", durationSec: 45, tokens: 1000, reason: bilingual(() => tr("额度用完", "Out of quota")) } },
      },
      {
        seq: 9,
        at: "2026-12-06T07:58:00.000Z",
        key: "claude:1",
        type: "started",
        session: sampleSessions.sessions[0]!,
      },
    ];
    const h = makeHost({
      sessions: sampleSessions,
      topProjectsToday: [
        { name: "token-pet", tokens: 500_000, costUSD: 12.34 },
        { name: "api-srv", tokens: 200_000, costUSD: 5.67 },
        { name: "web-app", tokens: 100_000, costUSD: 2.1 },
        { name: "extra-4th", tokens: 50_000, costUSD: 0.5 },
      ],
      recentEvents: evs,
    });

    const zh = withLang("zh", () => panelLive(h));
    expect(zh.running).toBe(2);
    expect(zh.waiting).toBe(1);
    expect(zh.today).toEqual({ turnsDone: 12, turnsAborted: 1, workSec: 5400, longestTurnSec: 920 });
    expect(zh.sessions.map((s) => s.project)).toEqual(["token-pet", "api-srv", "web-app"]);
    expect(zh.topProjects).toHaveLength(3);
    expect(zh.topProjects[0]).toEqual({ name: "token-pet", tokens: 500_000, costUSD: 12.34 });
    expect(zh.events).toHaveLength(2);
    expect(zh.events[0]).toMatchObject({ seq: 10, type: "needsAction", tool: "claude", project: "web-app", reason: "额度用完" });

    const en = withLang("en", () => panelLive(h));
    expect(en.events[0]?.reason).toBe("Out of quota");
  });

  test("没有实现 topProjectsToday 时回退到 snapshot.topProjectsToday", () => {
    const snap: Snapshot = {
      version: 1,
      generatedAt: "2026-12-06T08:00:00.000Z",
      host: { id: "h1", name: "测试电脑" },
      providers: [],
      topProjectsToday: [{ name: "fallback-proj", tokens: 1000, costUSD: 1.2 }],
      totals: { last30dCostUSD: 0, subscriptionUSD: 0, savedUSD: 0, todayTokens: 0, todayCostUSD: 0 },
    };
    const lv = panelLive(makeHost({ snapshot: snap }));
    expect(lv.topProjects).toEqual([{ name: "fallback-proj", tokens: 1000, costUSD: 1.2 }]);
  });

  test("GET /local/live 正常返回 200，非本机和坏 Host 返回 403，POST 返回 404", async () => {
    const h = makeHost({ sessions: sampleSessions });
    const url = new URL("http://127.0.0.1:47615/local/live");

    const ok = await panelRoute(h, new Request(url, { method: "GET", headers: { host: "127.0.0.1:47615" } }), url, "127.0.0.1");
    expect(ok?.status).toBe(200);
    const body = (await ok!.json()) as any;
    expect(body.running).toBe(2);
    expect(body.waiting).toBe(1);

    const lan = await panelRoute(h, new Request(url, { method: "GET", headers: { host: "127.0.0.1:47615" } }), url, "192.168.1.9");
    expect(lan?.status).toBe(403);

    const badHost = await panelRoute(h, new Request(url, { method: "GET", headers: { host: "evil.example:47615" } }), url, "127.0.0.1");
    expect(badHost?.status).toBe(403);

    const post = await panelRoute(h, new Request(url, { method: "POST", headers: { host: "127.0.0.1:47615" } }), url, "127.0.0.1");
    expect(post?.status).toBe(404);
  });
});

describe("SessionTracker.recentEvents", () => {
  test("按时间倒序返回非 progress 事件，并过滤隐藏会话、遵守条数上限", () => {
    const tracker = new SessionTracker({ level: () => "detail" });
    const mkEv = (seq: number, key: string, type: SessionEvent["type"]): SessionEvent => ({
      seq,
      at: new Date(1700000000000 + seq * 1000).toISOString(),
      key,
      type,
      session: { key, tool: "claude", project: "p", state: "working", confidence: "high", source: "log", updatedAt: new Date().toISOString() },
    });
    // 直接填充事件环验证筛选与倒序行为
    (tracker as any).ring = [
      mkEv(1, "claude:a", "started"),
      mkEv(2, "claude:a", "progress"),
      mkEv(3, "claude:hidden", "needsAction"),
      mkEv(4, "claude:a", "done"),
      mkEv(5, "codex:b", "started"),
    ];
    tracker.hideKeys((k) => k === "claude:hidden");

    expect(tracker.recentEvents(15).map((e) => e.seq)).toEqual([5, 4, 1]);
    expect(tracker.recentEvents(2).map((e) => e.seq)).toEqual([5, 4]);
  });
});

describe("/ui 首页三 Tab 页面检查", () => {
  test("内联脚本语法正确、包含三个 Tab 与 localStorage 记忆、不直接调 /v1/ 接口", async () => {
    const h = makeHost();
    const url = new URL("http://127.0.0.1:47615/ui");
    const r = await panelRoute(h, new Request(url, { method: "GET", headers: { host: "127.0.0.1:47615" } }), url, "127.0.0.1");
    expect(r?.status).toBe(200);
    const html = await r!.text();

    expect(html).toContain('data-tab="quota"');
    expect(html).toContain('data-tab="live"');
    expect(html).toContain('data-tab="savings"');
    expect(html).toContain("localStorage.getItem");
    expect(html).toContain("localStorage.setItem");
    expect(html).toContain("/local/live");
    expect(html).not.toContain("/v1/");

    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(m).toBeTruthy();
    // 用 Function 构造器检查页面内联 JS 语法无误
    expect(() => new Function(m![1]!)).not.toThrow();
  });

  test("各家主题色：浅色用加深版，深色（跟随系统和手动选）换品牌原色", async () => {
    const h = makeHost();
    const url = new URL("http://127.0.0.1:47615/ui");
    const html = await (await panelRoute(h, new Request(url, { method: "GET", headers: { host: "127.0.0.1:47615" } }), url, "127.0.0.1"))!.text();
    for (const [id, c] of Object.entries(BRAND_COLORS)) {
      expect(html).toContain(`.pv-${id}{--pc:${c.light}}`);
      expect(html).toContain(`:root:not([data-theme=light]) .pv-${id}{--pc:${c.dark}}`);
      expect(html).toContain(`:root[data-theme=dark] .pv-${id}{--pc:${c.dark}}`);
    }
    // 小助手认识的每家额度服务都有颜色
    for (const id of PROVIDER_IDS) expect(BRAND_COLORS[id]).toBeTruthy();
  });
});

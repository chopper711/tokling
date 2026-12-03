// 各家 AI 服务的官方状态页：出故障时手机上能看出"不是你的问题，是服务挂了"
// 只请求各家公开的状态页，不带任何凭据
import { bilingual, localized, resolveDeep, resolveText, tr } from "./i18n";

export type StatusLevel = "ok" | "minor" | "major" | "critical" | "maintenance" | "unknown";

export interface StatusIncident {
  name: string;
  impact: string; // none / minor / major / critical / maintenance
  status: string; // investigating / identified / monitoring / ...
  updatedAt: string;
  update?: string; // 最新一条进展，截 200 字
}

export interface ServiceStatus {
  id: string; // 对应 provider id：claude / codex / antigravity / kimi / deepseek
  name: string;
  level: StatusLevel;
  summary: string; // 给人看的一句话
  components: { name: string; status: string }[]; // 我们关心的组件
  incidents: StatusIncident[]; // 进行中、和我们相关的事件
  url: string;
  checkedAt: string;
  error?: string;
}

interface StatuspageTarget {
  kind: "statuspage";
  id: string;
  name: string;
  api: string;
  page: string;
  /** 关心的组件（名字包含任一关键词）；空表示全部 */
  components: string[];
  /** 事件名包含这些词才算相关；空表示全部 */
  incidentWords: string[];
}

interface GoogleTarget {
  kind: "google";
  id: string;
  name: string;
  api: string;
  page: string;
  products: string[];
}

type Target = StatuspageTarget | GoogleTarget;

export const TARGETS: Target[] = [
  {
    kind: "statuspage", id: "claude", name: "Claude", api: "https://status.claude.com/api/v2/summary.json", page: "https://status.claude.com",
    // 只算影响 Claude Code / API / 网页版的事件；Office 插件之类的不算
    components: ["Claude Code", "Claude API", "claude.ai"], incidentWords: ["claude code", "api", "claude.ai", "login", "elevated errors", "opus", "sonnet", "haiku"],
  },
  {
    kind: "statuspage", id: "codex", name: "Codex / OpenAI", api: "https://status.openai.com/api/v2/summary.json", page: "https://status.openai.com",
    components: ["Codex", "Responses", "Login", "Conversations"], incidentWords: ["codex", "responses", "login", "api"],
  },
  {
    kind: "google", id: "antigravity", name: "Gemini / Antigravity", api: "https://www.google.com/appsstatus/dashboard/incidents.json",
    page: "https://www.google.com/appsstatus/dashboard/", products: ["Gemini", "Antigravity"],
  },
  {
    kind: "statuspage", id: "kimi", name: "Kimi（月之暗面）" /* i18n-ok 状态里的服务名 */, api: "https://status.moonshot.cn/api/v2/summary.json", page: "https://status.moonshot.cn",
    components: [], incidentWords: [],
  },
  {
    kind: "statuspage", id: "deepseek", name: "DeepSeek", api: "https://status.deepseek.com/api/v2/summary.json", page: "https://status.deepseek.com",
    components: [], incidentWords: [],
  },
];

const RANK: Record<StatusLevel, number> = { ok: 0, maintenance: 1, unknown: 1, minor: 2, major: 3, critical: 4 };

const COMPONENT_LEVEL: Record<string, StatusLevel> = {
  operational: "ok",
  degraded_performance: "minor",
  partial_outage: "major",
  major_outage: "critical",
  under_maintenance: "maintenance",
};

const IMPACT_LEVEL: Record<string, StatusLevel> = { none: "ok", minor: "minor", major: "major", critical: "critical", maintenance: "maintenance" };

export const LEVEL_TEXT: Record<StatusLevel, string> = localized({
  ok: ["正常", "Operational"],
  minor: ["部分功能变慢或报错", "Degraded performance"],
  major: ["部分服务故障", "Partial outage"],
  critical: ["大面积故障", "Major outage"],
  maintenance: ["维护中", "Under maintenance"],
  unknown: ["查不到", "Unavailable"],
});

export const COMPONENT_TEXT: Record<string, string> = localized({
  operational: ["正常", "operational"],
  degraded_performance: ["变慢", "degraded"],
  partial_outage: ["部分故障", "partial outage"],
  major_outage: ["故障", "outage"],
  under_maintenance: ["维护中", "under maintenance"],
});

function worst(levels: StatusLevel[]): StatusLevel {
  return levels.reduce<StatusLevel>((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");
}

const clip = (s: string | undefined, n: number) => (s ? (s.length > n ? s.slice(0, n) + "…" : s) : undefined);

/** 解析 Statuspage 的 summary.json（导出给测试用） */
export function parseStatuspage(t: StatuspageTarget, j: any, now = new Date()): ServiceStatus {
  const has = (name: string, words: string[]) => words.length === 0 || words.some((w) => name.toLowerCase().includes(w.toLowerCase()));
  const comps = (Array.isArray(j?.components) ? j.components : [])
    .filter((c: any) => !c.group && typeof c.name === "string" && has(c.name, t.components))
    .map((c: any) => ({ name: String(c.name), status: String(c.status) }));
  const incidents: StatusIncident[] = (Array.isArray(j?.incidents) ? j.incidents : [])
    .filter((i: any) => i.status !== "resolved" && i.status !== "postmortem")
    .filter((i: any) => {
      if (t.incidentWords.length === 0) return true;
      const text = `${i.name} ${(i.components ?? []).map((c: any) => c.name).join(" ")}`;
      return has(text, t.incidentWords) || (i.components ?? []).some((c: any) => has(String(c.name), t.components));
    })
    .map((i: any) => ({
      name: String(i.name),
      impact: String(i.impact ?? "none"),
      status: String(i.status ?? ""),
      updatedAt: String(i.updated_at ?? i.created_at ?? now.toISOString()),
      update: clip(i.incident_updates?.[0]?.body, 200),
    }));
  const maint = (Array.isArray(j?.scheduled_maintenances) ? j.scheduled_maintenances : []).filter((m: any) => m.status === "in_progress");
  const level = worst([
    ...comps.map((c: { status: string }) => COMPONENT_LEVEL[c.status] ?? "unknown"),
    // 有组件可看时以组件状态为准（事件的影响等级常常是整页的，比如 Office 插件出事也标 major）
    // 有相关事件但组件都正常时，最多算"部分变慢或报错"
    ...(t.components.length && comps.length
      ? incidents.length ? (["minor"] as StatusLevel[]) : []
      : incidents.map((i) => IMPACT_LEVEL[i.impact] ?? "minor")),
    ...(maint.length ? (["maintenance"] as StatusLevel[]) : []),
  ]);
  const bad = comps.filter((c: { status: string }) => c.status !== "operational");
  let summary = LEVEL_TEXT[level];
  if (bad.length) summary += tr("：", ": ") + bad.map((c: { name: string; status: string }) => `${c.name}${tr("", " ")}${COMPONENT_TEXT[c.status] ?? c.status}`).join(tr("、", ", "));
  else if (incidents.length) summary += tr(`：${incidents.length} 个事件处理中`, `: ${incidents.length} active ${incidents.length === 1 ? "incident" : "incidents"}`);
  return { id: t.id, name: t.name, level, summary, components: comps, incidents, url: t.page, checkedAt: now.toISOString() };
}

/** 解析 Google 服务状态事件源：只看没结束、影响到 Gemini 的事件 */
export function parseGoogle(t: GoogleTarget, j: any, now = new Date()): ServiceStatus {
  const list = Array.isArray(j) ? j : [];
  const active = list.filter((i: any) => !i.end && (i.affected_products ?? []).some((p: any) => t.products.some((w) => String(p.title ?? "").includes(w))));
  const incidents: StatusIncident[] = active.map((i: any) => ({
    name: clip(String(i.external_desc ?? "").replace(/\*\*/g, "").split("\n").find((l: string) => l.trim() && !/^summary:?$/i.test(l.trim())), 160) ?? tr("Gemini 服务事件", "Gemini service incident"),
    impact: i.severity === "high" ? "major" : i.severity === "medium" ? "minor" : "minor",
    status: String(i.status_impact ?? ""),
    updatedAt: String(i.modified ?? i.begin),
    update: clip(String(i.most_recent_update?.text ?? "").replace(/\*\*/g, ""), 200),
  }));
  const level = worst(incidents.map((i) => IMPACT_LEVEL[i.impact] ?? "minor"));
  return {
    id: t.id, name: t.name, level,
    summary: incidents.length ? tr(`${LEVEL_TEXT[level]}：${incidents.length} 个事件处理中`, `${LEVEL_TEXT[level]}: ${incidents.length} active ${incidents.length === 1 ? "incident" : "incidents"}`) : LEVEL_TEXT.ok,
    components: [], incidents, url: t.page, checkedAt: now.toISOString(),
  };
}

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

async function check(t: Target): Promise<ServiceStatus> {
  const now = new Date();
  try {
    const r = await fetch(t.api, { signal: AbortSignal.timeout(12_000), headers: { Accept: "application/json", "User-Agent": "Tokling" } });
    if (!r.ok) throw new HttpStatusError(r.status);
    const j = await r.json();
    return t.kind === "google" ? parseGoogle(t, j, now) : parseStatuspage(t, j, now);
  } catch (e: any) {
    const msg =
      e?.name === "TimeoutError"
        ? tr("状态页 12 秒没响应", "Status page didn’t respond in 12 seconds")
        : e instanceof HttpStatusError
          ? tr(`状态页返回 ${e.status}`, `Status page returned ${e.status}`)
          : tr("连不上状态页（可能被网络拦了）", "Can’t reach the status page (the network may be blocking it)");
    return { id: t.id, name: t.name, level: "unknown", summary: LEVEL_TEXT.unknown, components: [], incidents: [], url: t.page, checkedAt: now.toISOString(), error: msg };
  }
}

/**
 * 只留电脑上用着的几家（providerIds 是发给手机的快照里的服务）：没用 Claude 时它出故障不该让手机亮黄灯。
 * Kimi 的状态页 kimi 同时管 Kimi 开放平台和 Kimi Code。快照还没读完（null）时先全发
 */
export function relevantStatus<T extends { id: string }>(list: T[], providerIds: string[] | null): T[] {
  if (!providerIds) return list;
  const ids = new Set(providerIds.map((id) => (id === "kimi-code" ? "kimi" : id)));
  return list.filter((s) => ids.has(s.id));
}

/** 并发查所有状态页，结果缓存，5 分钟内重复调用直接返回缓存 */
export class StatusChecker {
  private last: ServiceStatus[] = [];
  private at = 0;
  private running: Promise<ServiceStatus[]> | null = null;

  constructor(private ttlMs = 5 * 60_000) {}

  /** 缓存里是双语写的（见 get），读的时候按当前请求的语言挑 */
  get cached() {
    return resolveDeep(this.last);
  }

  async get(force = false): Promise<ServiceStatus[]> {
    if (!force && this.last.length && Date.now() - this.at < this.ttlMs) return this.cached;
    if (!this.running) {
      // 结果给所有手机共用：中英两份都写，免得某台手机切了语言要等缓存过期才变
      this.running = bilingual(() =>
        Promise.all(TARGETS.map(check)).then((list) => {
          this.last = list;
          this.at = Date.now();
          const bad = list.filter((s) => s.level !== "ok" && s.level !== "unknown");
          if (bad.length) console.log(resolveText(`⚠️ 服务状态：${bad.map((s) => `${s.name} ${s.summary}`).join("；")}`));
          return list;
        }),
      ).finally(() => (this.running = null));
    }
    await this.running;
    return this.cached;
  }
}

// 手机能选的模型和推理强度（对话第三版 contract-2.md 第 2 节）。
// 两家各问一次本机：Claude 起一个不发消息的 query 问 supportedModels，Codex 问 app-server 的 model/list 和 config/read。
// 结果缓存 10 分钟；手机传来的模型 / 强度只认这里列出来的（白名单），别的字符串一律不往命令行里塞
import { toolDef } from "./registry";
import { query as sdkQuery, resolveSettings as sdkResolveSettings } from "@anthropic-ai/claude-agent-sdk";
import type { ModelInfo, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { tmpdir } from "node:os";
import { TOOL_NAME, type Tool } from "../types";
import { looksLikeLoginError } from "./describe";
import { codexCall, type RpcPipe } from "./codex-driver";
import { connectAcp, type AcpConnect, type AcpToolConfig } from "./acp";
import { tr } from "../i18n";

export interface ModelEntry {
  id: string;
  name: string;
  description: string;
  efforts: string[];
  defaultEffort?: string;
  isDefault?: true;
}

export interface ModelList {
  models: ModelEntry[];
  default: { model: string; effort?: string } | null;
  /** 拿不到时给人看的原因；手机就只显示"跟电脑上一样" */
  error?: string;
}

export const MODELS_TTL_MS = 10 * 60_000;
/** 失败的结果只缓存这么久，免得没装、没登录时每个请求都去起进程 */
const FAIL_TTL_MS = 30_000;
export const MODELS_TIMEOUT_MS = 10_000;
/** SDK 没说支持哪些强度时用这一套 */
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const ID_MAX = 128;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 超时就当失败 */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(tr(`${what}没有及时回应`, `${what || "It "}didn’t respond in time`))), ms);
    (t as any).unref?.();
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** 只认看起来像模型 id / 强度名的字符串：不能有空白和控制字符，不能以 - 开头（免得被当成命令行参数） */
const safeId = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= ID_MAX && /^[A-Za-z0-9._:\[\]\/@+-]+$/.test(v) && !v.startsWith("-");

/** SDK 的 ModelInfo → 统一格式；用户设置里的模型（可能带 [1m] 之类的后缀）对上哪一项哪一项就是默认 */
export function claudeList(infos: ModelInfo[], settings: { model?: unknown; effortLevel?: unknown }): ModelList {
  const models: ModelEntry[] = [];
  for (const m of infos ?? []) {
    if (!m || !safeId(m.value)) continue;
    const efforts = m.supportsEffort === false ? [] : (m.supportedEffortLevels?.length ? m.supportedEffortLevels : CLAUDE_EFFORTS).filter(safeId);
    models.push({ id: m.value, name: str(m.displayName) || m.value, description: str(m.description), efforts });
  }
  const want = str(settings.model);
  const base = want.replace(/\[[^\]]*\]$/, "");
  const hit = (want && models.find((m) => m.id === want)) || (base && models.find((m) => m.id === base)) || models.find((m) => m.id === "default");
  const effort = str(settings.effortLevel);
  if (hit) {
    hit.isDefault = true;
    if (effort && hit.efforts.includes(effort)) hit.defaultEffort = effort;
  }
  return { models, default: hit ? { model: hit.id, ...(hit.defaultEffort ? { effort: hit.defaultEffort } : {}) } : null };
}

/** Codex 的 model/list 和 config/read 的返回 → 统一格式。默认以 config.toml 里的为准，没写就用 model/list 标的 isDefault */
export function codexList(list: any, config: any): ModelList {
  const models: ModelEntry[] = [];
  for (const m of Array.isArray(list?.data) ? list.data : []) {
    const id = str(m?.model) || str(m?.id);
    if (!safeId(id) || m?.hidden === true) continue;
    const efforts = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []).map((e: any) => str(e?.reasoningEffort)).filter(safeId);
    const entry: ModelEntry = { id, name: str(m.displayName) || id, description: str(m.description), efforts };
    const de = str(m.defaultReasoningEffort);
    if (de && efforts.includes(de)) entry.defaultEffort = de;
    if (m.isDefault === true) entry.isDefault = true;
    models.push(entry);
  }
  const cfg = config?.config ?? {};
  const cfgModel = str(cfg.model);
  const byCfg = cfgModel ? models.find((m) => m.id === cfgModel) : undefined;
  if (byCfg) {
    for (const m of models) {
      if (m === byCfg) m.isDefault = true;
      else delete m.isDefault;
    }
  }
  const def = byCfg ?? models.find((m) => m.isDefault);
  const cfgEffort = str(cfg.model_reasoning_effort);
  const effort = def && cfgEffort && def.efforts.includes(cfgEffort) ? cfgEffort : def?.defaultEffort;
  return { models, default: def ? { model: def.id, ...(effort ? { effort } : {}) } : null };
}

/** 问本机 Claude Code：起一个不发消息、不存会话的 query，问完就关 */
export function claudeFetcher(deps: {
  bin: () => string | null;
  env?: Record<string, string | undefined>;
  query?: typeof sdkQuery;
  resolveSettings?: typeof sdkResolveSettings;
  timeoutMs?: number;
}): () => Promise<ModelList> {
  const runQuery = deps.query ?? sdkQuery;
  const resolve = deps.resolveSettings ?? sdkResolveSettings;
  return async () => {
    const bin = deps.bin();
    if (!bin) throw new Error(tr("电脑上没找到 Claude Code", "Couldn’t find Claude Code on your computer"));
    const env: Record<string, string | undefined> = { ...(deps.env ?? process.env) };
    delete env.CLAUDE_CODE_CHILD_SESSION;
    env.TOKENPET_MANAGED = "1";
    // 一条消息都不发的输入流：只要进程起来回答控制请求
    let stop: () => void = () => {};
    const input: AsyncIterable<SDKUserMessage> = {
      async *[Symbol.asyncIterator]() {
        await new Promise<void>((r) => (stop = r));
      },
    };
    const q = runQuery({ prompt: input, options: { cwd: tmpdir(), pathToClaudeCodeExecutable: bin, persistSession: false, env } });
    try {
      const [infos, settings] = await withTimeout(
        Promise.all([q.supportedModels(), resolve({}).then((r) => (r?.effective ?? {}) as any).catch(() => ({}))]),
        deps.timeoutMs ?? MODELS_TIMEOUT_MS,
        "Claude Code ",
      );
      return claudeList(infos, settings);
    } finally {
      stop();
      try {
        q.close();
      } catch {}
    }
  };
}

/** 问本机 Codex：model/list（翻页）+ config/read */
export function codexFetcher(deps: {
  bin: () => string | null;
  env?: Record<string, string | undefined>;
  spawn?: (bin: string, env: Record<string, string | undefined>) => RpcPipe;
  timeoutMs?: number;
}): () => Promise<ModelList> {
  return async () => {
    const bin = deps.bin();
    if (!bin) throw new Error(tr("电脑上没找到 codex", "Couldn’t find codex on your computer"));
    const [list, config] = await codexCall(
      bin,
      deps.env ?? process.env,
      [
        { method: "model/list", params: { limit: 100 } },
        { method: "config/read", params: {} },
      ],
      { timeoutMs: deps.timeoutMs ?? MODELS_TIMEOUT_MS, ...(deps.spawn ? { spawn: deps.spawn } : {}) },
    );
    return codexList(list, config);
  };
}

/** configOptions 里一项 select 的选项，分组的摊平 */
export function acpChoices(opt: any): { value: string; name: string }[] {
  const out: { value: string; name: string }[] = [];
  for (const o of Array.isArray(opt?.options) ? opt.options : []) {
    if (Array.isArray(o?.options)) for (const g of o.options) out.push(g);
    else out.push(o);
  }
  return out.filter((o) => safeId(o?.value)).map((o) => ({ value: o.value, name: str(o.name) || o.value }));
}

/** ACP session/new 的返回 → 统一格式：configOptions 里的 model 是模型，thought_level 的全部值是每个模型的强度 */
export function acpModelList(newSession: any, ids: { model: string; effort: string } = { model: "model", effort: "thought_level" }): ModelList {
  const opts: any[] = Array.isArray(newSession?.configOptions) ? newSession.configOptions : [];
  // 先按 category 认（ACP 规定的用法，Grok 等用它），没有再按 id 认（Antigravity 的 "model"、"thought_level"）
  const model = opts.find((o) => o?.category === "model") ?? opts.find((o) => o?.id === ids.model);
  const level = opts.find((o) => o?.category === "thought_level") ?? opts.find((o) => o?.id === ids.effort);
  if (!model) return { models: [], default: null };
  // 没有强度这一项（Cursor 可能只给模型）：照样列模型，强度为空
  const efforts = level ? acpChoices(level).map((o) => o.value) : [];
  // 模型自己的 _meta 里可能写了能用哪些强度（T3 Code provider-grok probe.ts 的 reasoningEfforts / supportsReasoningEffort）
  const rawOpts: any[] = (Array.isArray(model.options) ? model.options : []).flatMap((o: any) => (Array.isArray(o?.options) ? o.options : [o]));
  const effortsOf = (id: string): string[] => {
    const meta = rawOpts.find((o) => o?.value === id)?._meta;
    if (meta?.supportsReasoningEffort === false) return [];
    if (Array.isArray(meta?.reasoningEfforts)) return meta.reasoningEfforts.filter((x: unknown) => typeof x === "string");
    return [...efforts];
  };
  const models: ModelEntry[] = acpChoices(model).map((o) => ({ id: o.value, name: o.name, description: "", efforts: effortsOf(o.value) }));
  const curModel = str(model.currentValue);
  const curEffort = str(level?.currentValue);
  const hit = models.find((m) => m.id === curModel);
  if (hit) {
    hit.isDefault = true;
    if (hit.efforts.includes(curEffort)) hit.defaultEffort = curEffort;
  }
  return { models, default: hit ? { model: hit.id, ...(hit.efforts.includes(curEffort) ? { effort: curEffort } : {}) } : null };
}

/** 问本机 Antigravity：起一个 agy acp，session/new 读 configOptions，读完 session/close。不发消息，不留会话 */
/** 读 ACP 工具模型清单的时限：起得慢的工具按登记表的 startupMs 放宽 */
export const modelsTimeout = (cfg: AcpToolConfig) => Math.max(MODELS_TIMEOUT_MS, cfg.startupMs ?? 0);

export function acpFetcher(cfg: AcpToolConfig, deps: { connect?: AcpConnect; timeoutMs?: number } = {}): () => Promise<ModelList> {
  const connect = deps.connect ?? connectAcp;
  return async () => {
    if (!cfg.bin()) throw new Error(tr(`电脑上没找到 ${TOOL_NAME[cfg.tool]}`, `Couldn’t find ${TOOL_NAME[cfg.tool]} on your computer`));
    let link: Awaited<ReturnType<AcpConnect>> | null = null;
    let over = false;
    try {
      return await withTimeout(
        (async () => {
          const l = await connect(cfg, tmpdir(), { onUpdate: () => {}, onPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
          link = l;
          // 超时之后才连上：马上关掉
          if (over) l.close();
          const r = await l.request<any>("session/new", { cwd: tmpdir(), mcpServers: [] });
          const list = acpModelList(r, { model: cfg.modelConfigId ?? "model", effort: cfg.effortConfigId ?? "thought_level" });
          if (typeof r?.sessionId === "string") await l.request("session/close", { sessionId: r.sessionId }).catch(() => {});
          return list;
        })(),
        deps.timeoutMs ?? modelsTimeout(cfg),
        `${TOOL_NAME[cfg.tool]} `,
      );
    } finally {
      over = true;
      (link as { close(): void } | null)?.close();
    }
  };
}

/** 把出错原因翻成人话，不带路径 */
function failText(tool: Tool, e: unknown): string {
  const msg = errText(e);
  if (looksLikeLoginError(msg)) {
    if (tool === "claude") return tr("Claude Code 没登录，在电脑的终端里运行 claude 登录", "Claude Code isn’t signed in. Run claude in a terminal on your computer to sign in.");
    if (tool === "codex") return tr("Codex 没登录，在电脑的终端里运行 codex login", "Codex isn’t signed in. Run codex login in a terminal on your computer.");
    const hint = toolDef(tool)?.loginHint();
    if (hint) return hint;
  }
  // 两种语言的说法都认：报错可能是在另一种语言下生成的
  if (/没找到|Couldn’t find/.test(msg)) return msg; // i18n-ok 认报错用
  if (/没有及时回应|didn’t respond in time/.test(msg)) return tr(`${TOOL_NAME[tool]} 没有及时回应，过一会儿再试`, `${TOOL_NAME[tool]} didn’t respond in time. Try again in a bit.`); // i18n-ok
  return tr(`电脑上的 ${TOOL_NAME[tool]} 没能列出模型`, `${TOOL_NAME[tool]} on your computer couldn’t list its models`);
}

const NO_MODEL = () => tr("这个模型电脑上用不了", "This model isn’t available on your computer");
const NO_EFFORT = () => tr("这个推理强度电脑上用不了", "This effort level isn’t available on your computer");

export class Models {
  private cache = new Map<Tool, { at: number; ok: boolean; list: ModelList }>();
  private inflight = new Map<Tool, Promise<ModelList>>();

  constructor(
    private readonly deps: {
      fetch: Partial<Record<Tool, () => Promise<ModelList>>>;
      now?: () => number;
      ttlMs?: number;
      timeoutMs?: number;
    },
  ) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** 缓存里有没过期且成功的清单就直接同步返回，否则 undefined（不触发子进程） */
  cached(tool: Tool): ModelList | undefined {
    const c = this.cache.get(tool);
    return c && c.ok && this.now() - c.at < (this.deps.ttlMs ?? MODELS_TTL_MS) ? c.list : undefined;
  }

  /** 缓存里有没过期的直接给；同一时间只问一次；失败回 { models: [], default: null, error } */
  async get(tool: Tool): Promise<ModelList> {
    const c = this.cache.get(tool);
    if (c && this.now() - c.at < (c.ok ? (this.deps.ttlMs ?? MODELS_TTL_MS) : FAIL_TTL_MS)) return c.list;
    const running = this.inflight.get(tool);
    if (running) return running;
    const p = this.load(tool).finally(() => this.inflight.delete(tool));
    this.inflight.set(tool, p);
    return p;
  }

  private async load(tool: Tool): Promise<ModelList> {
    const f = this.deps.fetch[tool];
    let list: ModelList;
    let ok = false;
    try {
      if (!f) throw new Error(tr(`电脑上没找到 ${tool}`, `Couldn’t find ${tool} on your computer`));
      list = await withTimeout(f(), this.deps.timeoutMs ?? MODELS_TIMEOUT_MS, "");
      ok = true;
    } catch (e) {
      list = { models: [], default: null, error: failText(tool, e) };
    }
    this.cache.set(tool, { at: this.now(), ok, list });
    return list;
  }

  /**
   * 白名单校验。model 必须是清单里的 id；effort 必须是目标模型（这次传的、当前会话的、电脑上默认的）支持的强度。
   * 都不传返回 null（不校验）。通过返回 null，不通过返回给人看的原因
   */
  async check(tool: Tool, model: unknown, effort: unknown, current?: string): Promise<string | null> {
    if (model === undefined && effort === undefined) return null;
    if (model !== undefined && (typeof model !== "string" || !model)) return NO_MODEL();
    if (effort !== undefined && (typeof effort !== "string" || !effort)) return NO_EFFORT();
    const list = await this.get(tool);
    const pick = (id: string | undefined) => (id ? list.models.find((m) => m.id === id) : undefined);
    if (model !== undefined && !pick(model as string)) return NO_MODEL();
    if (effort === undefined) return null;
    const target = pick(model as string | undefined) ?? pick(current) ?? pick(list.default?.model) ?? list.models.find((m) => m.isDefault);
    const ok = target ? target.efforts.includes(effort as string) : list.models.some((m) => m.efforts.includes(effort as string));
    return ok ? null : NO_EFFORT();
  }
}

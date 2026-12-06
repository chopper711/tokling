// 模拟手机：在终端里扮演一台手机，走一遍 配对 → 申请遥控 → 收待批准 → 同意或拒绝。
// chat 子命令还能像手机一样在电脑上发起 Claude Code / Codex 对话，接着聊、停下、批准。
// 也是 iOS 端的参考实现：信封怎么封、核对码怎么来、事件流怎么读，都照这里写。
// 用法：bun run scripts/fake-phone.ts [--port 47615] [--host 127.0.0.1] [--auto allow|deny]
//                                     [--code 配对码] [--state 路径] [--name 设备名]
//       bun run scripts/fake-phone.ts chat [--tool claude|codex|antigravity|grok|cursor] [--project 名字的一部分] [--mode ask|edits|bypass]
//                                          [--model 模型 id] [--effort 强度] [--resume] [其余选项同上]
//       bun run scripts/fake-phone.ts chat --adopt claude:<会话 id>|codex:<线程 id>|antigravity|grok|cursor:<会话 id> [--fork] [其余选项同上]
//       bun run scripts/fake-phone.ts models [--tool claude|codex|antigravity|grok|cursor]      列电脑上能选的模型
//       bun run scripts/fake-phone.ts history [--tool …] [--project …]  列某个项目下电脑上最近的会话
import { isTool } from "../src/control/registry";
import { TOOLS } from "../src/types";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { derive, newKeyPair, open, seal, type Envelope, type KeyPair } from "../src/control/secure";
import type { Approval, ChatItem, ChatMode, ControlErrorCode, ControlEvent, ControlScope, ManagedSession, Tool } from "../src/types";
import { TOOL_NAME } from "../src/types";

const USAGE = [
  "用法：bun run scripts/fake-phone.ts [--port 47615] [--host 127.0.0.1] [--auto allow|deny] [--code 配对码] [--state 路径] [--name 设备名] [--relay]",
  "      bun run scripts/fake-phone.ts chat [--tool claude|codex|antigravity|grok|cursor] [--project 名字的一部分] [--mode ask|edits|bypass] [--model 模型] [--effort 强度] [--resume] [其余选项同上]",
  "      bun run scripts/fake-phone.ts chat --adopt claude:<会话 id>|codex:<线程 id>|antigravity|grok|cursor:<会话 id> [--fork] [其余选项同上]   接着聊电脑上的会话（--fork 另开一份，原会话不动）",
  "      bun run scripts/fake-phone.ts models|history [--tool claude|codex|antigravity|grok|cursor] [--project 名字的一部分]",
  "      chat 里每输入一行就发一条消息；/stop 停当前这一轮，/quit 退出（会话留在电脑上，下次 --resume 接着聊）",
  "      --relay：像出门在外一样经中转连电脑（电脑面板里要打开“出门在外也能连”；没配对过先在局域网里配对）",
].join("\n");
const REASONS: Record<string, string> = {
  allowed: "已被同意",
  denied: "已被拒绝",
  timeout: "等太久作废了",
  withdrawn: "已经撤回了",
  elsewhere: "已经在电脑上处理了",
  offline: "手机都不在线，交回电脑处理了",
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function die(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// ───── 参数 ─────

const VALUE_OPTS = ["port", "host", "auto", "code", "state", "name"];
const CHAT_VALUE_OPTS = ["tool", "project", "mode", "model", "effort", "adopt"];
const opt: Record<string, string> = {};
let chatMode = false;
let resume = false;
let fork = false;
/** models / history：只查一下就退出 */
let listCmd: "models" | "history" | null = null;
/** 经中转连：先在局域网里读中转地址，之后的请求都发给中转 */
let viaRelay = false;
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]!;
  if (a === "-h" || a === "--help") {
    console.log(USAGE);
    process.exit(0);
  }
  if (a === "chat" && i === 2) {
    chatMode = true;
    continue;
  }
  if ((a === "models" || a === "history") && i === 2) {
    chatMode = true; // 和 chat 一样要完整授权
    listCmd = a;
    continue;
  }
  if (a === "--fork") {
    if (!chatMode) die(`--fork 只能跟在 chat 后面用\n${USAGE}`);
    fork = true;
    continue;
  }
  if (a === "--relay") {
    viaRelay = true;
    continue;
  }
  const name = a.slice(2);
  if (a === "--resume") {
    if (!chatMode) die(`--resume 只能跟在 chat 后面用\n${USAGE}`);
    resume = true;
    continue;
  }
  if (a.startsWith("--") && CHAT_VALUE_OPTS.includes(name) && !chatMode) die(`${a} 只能跟在 chat 后面用\n${USAGE}`);
  const v = process.argv[i + 1];
  if (!a.startsWith("--") || ![...VALUE_OPTS, ...CHAT_VALUE_OPTS].includes(name)) die(`不认识的参数：${a}\n${USAGE}`);
  if (v === undefined || v.startsWith("--")) die(`${a} 后面要跟一个值`);
  opt[name] = v;
  i++;
}
const host = opt.host ?? "127.0.0.1";
const port = Number(opt.port ?? 47615);
if (!Number.isInteger(port) || port <= 0 || port > 65535) die(`端口不对：${opt.port}`);
const auto = opt.auto as "allow" | "deny" | undefined;
if (auto && auto !== "allow" && auto !== "deny") die("--auto 只能是 allow 或 deny");
const deviceName = opt.name ?? "模拟手机";
const statePath = opt.state ?? join(process.env.TOKENPET_HOME ?? join(homedir(), ".tokenpet"), "fake-phone.json");
let base = `http://${host}:${port}`;
const chatTool = (opt.tool ?? "claude") as Tool;
if (!isTool(chatTool)) die(`--tool 只能是 ${TOOLS.join("、")}`);
const chatModeOpt = (opt.mode ?? "ask") as ChatMode;
if (chatModeOpt !== "ask" && chatModeOpt !== "edits" && chatModeOpt !== "bypass") die("--mode 只能是 ask、edits 或 bypass");
/** 选的模型、强度（第三版）；不带就跟电脑上一样 */
const pickOpt = { ...(opt.model ? { model: opt.model } : {}), ...(opt.effort ? { effort: opt.effort } : {}) };
/** 申请遥控时要的授权范围：不带子命令只要批准；chat 要能发起对话 */
const wantScope: ControlScope | undefined = chatMode ? "full" : undefined;

// Bun 的 fetch 会把回环地址也交给 HTTP_PROXY，先把目标加进 NO_PROXY（追加，不覆盖）
for (const k of ["NO_PROXY", "no_proxy"]) {
  const cur = process.env[k] ?? "";
  if (!cur.split(",").map((s) => s.trim()).includes(host)) process.env[k] = cur ? `${cur},${host}` : host;
}

// ───── 本地状态：令牌、手机密钥对、共享密钥 ─────

interface State {
  token?: string;
  keys?: KeyPair;
  key?: string;
}
let st: State = {};
if (existsSync(statePath)) {
  try {
    st = JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    die(`状态文件读不了：${statePath}，删掉它重新来`);
  }
}
function save() {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify(st, null, 2), { mode: 0o600 });
  chmodSync(statePath, 0o600); // 文件早就存在时 mode 不生效，再设一次
}

// ───── 网络 ─────

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(init.headers as Record<string, string>) };
  if (st.token) headers.authorization = `Bearer ${st.token}`;
  try {
    return await fetch(base + path, { ...init, headers });
  } catch (e) {
    die(`连不上小助手（${base}${path}）：${e instanceof Error ? e.message : e}。先在电脑上运行：cd helper && bun run src/cli.ts serve`);
  }
}
/**
 * 读错误回复。手机按 code 分辨该干什么，不看状态码：401 既可能是没配对，也可能是信封过期、重放。
 * 时间差超窗（expired）重新配对、重新申请都没用，提示对时间后直接退出，免得反复让电脑弹框
 */
async function errInfo(r: Response): Promise<{ error: string; code?: ControlErrorCode }> {
  const b = (await r.json().catch(() => ({}))) as { error?: string; code?: ControlErrorCode };
  if (b.code === "expired") die("手机和电脑的时间差太多，先对一下时间");
  return { error: b.error ?? `HTTP ${r.status}`, code: b.code };
}
const errOf = async (r: Response) => (await errInfo(r)).error;

/** GET 的信封放在 x-tp-env 头里，POST 的信封就是请求体；回复都是 res 方向的信封 */
function envHeader(path: string): string {
  return Buffer.from(JSON.stringify(seal(st.key!, "req", "GET", path, {}))).toString("base64url");
}
async function sealedGet<T>(path: string): Promise<Response | T> {
  const r = await call(path, { headers: { "x-tp-env": envHeader(path) } });
  return r.ok ? open<T>(st.key!, "res", "GET", path, (await r.json()) as Envelope) : r;
}
async function sealedPost<T>(path: string, body: unknown): Promise<Response | T> {
  const r = await call(path, { method: "POST", body: JSON.stringify(seal(st.key!, "req", "POST", path, body)) });
  return r.ok ? open<T>(st.key!, "res", "POST", path, (await r.json()) as Envelope) : r;
}

/**
 * 对话接口的公共请求：成功的回复是 res 信封，拆开返回明文；出错的回复是明文 { error, code } 加状态码，
 * 打印出来后返回 null。path 里的会话 key 要先 encodeURIComponent；信封的附加认证数据用不带查询串的路径。
 * 授权、配对、总开关出问题时聊不下去了，直接退出
 */
async function api<T>(method: "GET" | "POST", path: string, body: unknown = {}): Promise<T | null> {
  const bare = path.split("?")[0]!;
  const env = seal(st.key!, "req", method, bare, method === "GET" ? {} : body);
  const r =
    method === "GET"
      ? await call(path, { headers: { "x-tp-env": Buffer.from(JSON.stringify(env)).toString("base64url") } })
      : await call(path, { method, body: JSON.stringify(env) });
  if (r.ok) return open<T>(st.key!, "res", method, bare, (await r.json()) as Envelope);
  const e = await errInfo(r);
  console.error(`✗ ${e.code ?? `HTTP ${r.status}`}：${e.error}`);
  if (e.code === "unpaired") die("令牌失效了，重新运行会重新配对");
  if (e.code === "notGranted" || e.code === "scopeTooLow") die("遥控授权没了或不够，重新运行会重新申请");
  if (e.code === "notEnabled") die("电脑上的遥控总开关关着，先在 Tokling 面板里打开");
  return null;
}

// ───── 配对 ─────

async function pair(): Promise<void> {
  delete st.token;
  delete st.key;
  let token: string | undefined;
  if (opt.code) {
    const r = await call("/v1/pair", { method: "POST", body: JSON.stringify({ code: opt.code, deviceName }) });
    if (!r.ok) die(`配对失败：${await errOf(r)}`);
    token = ((await r.json()) as { token: string }).token;
  } else {
    const r = await call("/v1/pair/request", { method: "POST", body: JSON.stringify({ deviceName }) });
    if (!r.ok) die(`配对请求被拒：${await errOf(r)}`);
    const { id } = (await r.json()) as { id: string };
    console.log("已发出配对请求，在电脑上点“允许”…");
    for (;;) {
      await sleep(1000);
      const p = (await (await call(`/v1/pair/request/${id}`)).json()) as { status: string; token?: string };
      if (p.status === "pending") continue;
      if (p.status !== "allow" || !p.token) die(p.status === "deny" ? "电脑上拒绝了配对" : "配对请求没人确认，已作废");
      token = p.token;
      break;
    }
  }
  st.token = token;
  save();
  console.log(`✓ 已配对，令牌存在 ${statePath}`);
}

interface ControlInfo {
  enabled: boolean;
  granted: boolean;
  scope?: ControlScope | null;
  tools?: Partial<Record<Tool, { installed: boolean; version?: string }>>;
}

/** 问一下遥控状态；令牌失效（电脑上断开了这台设备）就重新配对一次 */
async function controlInfo(retry = true): Promise<ControlInfo> {
  if (!st.token) await pair();
  const r = await call("/v1/control");
  if (!r.ok) {
    const e = await errInfo(r);
    if (e.code === "unpaired" && retry) {
      console.log("保存的令牌失效了，重新配对");
      await pair();
      return controlInfo(false);
    }
    die(`查询遥控状态失败：${e.error}`);
  }
  return (await r.json()) as ControlInfo;
}

// ───── 申请遥控 ─────

async function enroll(): Promise<void> {
  st.keys ??= newKeyPair();
  delete st.key;
  const r = await call("/v1/control/enroll", { method: "POST", body: JSON.stringify({ pub: st.keys.pub, ...(wantScope ? { scope: wantScope } : {}) }) });
  if (r.status === 409) die("电脑上还没打开遥控，先在 Tokling 面板里打开“遥控”总开关");
  if (r.status === 429) die(`暂时不能申请：${await errOf(r)}`);
  if (!r.ok) die(`申请遥控失败：${await errOf(r)}`);
  const { id, pub } = (await r.json()) as { id: string; pub: string };
  // 手机这边：自己的私钥 + 小助手的公钥；盐里的顺序固定是 手机公钥、小助手公钥
  const { key, code } = derive(st.keys.priv, pub, st.keys.pub, pub);
  console.log(`已申请遥控${wantScope === "full" ? "（含发起对话）" : ""}，核对码 ${code}：确认电脑弹框里的数字一样，再点“允许”…`);
  for (;;) {
    await sleep(1000);
    const s = await call(`/v1/control/enroll/${id}`);
    const status = s.ok ? ((await s.json()) as { status: string }).status : "timeout";
    if (status === "pending") continue;
    if (status === "allow") break;
    die(status === "deny" ? "电脑上拒绝了遥控申请，一分钟后才能再申请" : "遥控申请没人确认，已作废，一分钟后才能再申请");
  }
  st.key = key;
  save();
  console.log("✓ 已获准遥控");
}

// ───── 待批准 ─────

const queue: Approval[] = [];
const seen = new Set<string>(); // 加过队列的
const decided = new Set<string>(); // 自己答过的，回来的 remove 不必再提
let waiting: { id: string; resolve: (d: "allow" | "deny" | null) => void } | null = null;
let busy = false;

// chat 模式的输入走下面的行队列，这里只管不带子命令时的 y/n
const rl = auto || chatMode ? null : createInterface({ input: process.stdin });
rl?.on("line", (line) => {
  if (!waiting) return;
  const a = line.trim().toLowerCase();
  if (a === "y" || a === "n") waiting.resolve(a === "y" ? "allow" : "deny");
  else process.stdout.write("输入 y 或 n：");
});

function show(a: Approval) {
  console.log(`\n── 待批准 ──\n${a.title}\n项目：${a.project ?? "（不知道）"}`);
  for (const line of a.detail.split("\n")) console.log(`  ${line}`);
}

function ask(a: Approval): Promise<"allow" | "deny" | null> {
  if (auto) {
    console.log(`自动${auto === "allow" ? "同意" : "拒绝"}`);
    return Promise.resolve(auto);
  }
  process.stdout.write("同意(y) / 拒绝(n)：");
  return new Promise((resolve) => {
    waiting = { id: a.id, resolve: (d) => ((waiting = null), resolve(d)) };
  });
}

function enqueue(a: Approval) {
  if (seen.has(a.id)) return;
  seen.add(a.id);
  queue.push(a);
  void drain();
}

/** 一条一条地问，问的时候别的先排着 */
async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const a = queue.shift()!;
    show(a);
    const d = await ask(a);
    if (!d) continue; // 别处先处理了，remove 那边已经说过
    decided.add(a.id);
    const path = `/v1/control/approvals/${a.id}`;
    const r = await sealedPost<{ ok: boolean; error?: string }>(path, { decision: d });
    if (r instanceof Response) console.log(`✗ 没发出去：${await errOf(r)}`);
    else console.log(r.ok ? `✓ 已${d === "allow" ? "同意" : "拒绝"}` : `✗ 没成功：${r.error}`);
  }
  busy = false;
}

function removed(id: string, reason: string) {
  if (decided.has(id)) return;
  const why = REASONS[reason] ?? reason;
  if (waiting?.id === id) {
    console.log(`\n这条${why}，跳过`);
    waiting.resolve(null);
    return;
  }
  const i = queue.findIndex((a) => a.id === id);
  if (i >= 0) {
    queue.splice(i, 1);
    console.log(`（排着的一条${why}，跳过）`);
  }
}

/** 拉一遍当前的待批准：补上没见过的，去掉已经没了的 */
async function refresh() {
  const r = await sealedGet<{ approvals: Approval[] }>("/v1/control/approvals");
  if (r instanceof Response) die(`拉待批准失败：${await errOf(r)}`);
  const live = new Set(r.approvals.map((a) => a.id));
  for (const a of [...queue]) if (!live.has(a.id)) removed(a.id, "withdrawn");
  if (waiting && !live.has(waiting.id)) removed(waiting.id, "withdrawn");
  r.approvals.forEach(enqueue);
}

// ───── 事件流 ─────

async function connect(retry = true): Promise<Response> {
  const path = "/v1/control/events";
  const r = await call(path, { headers: { "x-tp-env": envHeader(path), accept: "text/event-stream" } });
  if (r.ok) return r;
  const e = await errInfo(r);
  if (e.code === "notEnabled") die("电脑上的遥控总开关关着，先在 Tokling 面板里打开");
  if (e.code === "notGranted" && retry) {
    // 授权没了（比如电脑那边收回过），重新申请一次
    console.log(`连事件流被拒（${e.error}），重新申请遥控`);
    await enroll();
    return connect(false);
  }
  if (e.code === "unpaired" && retry) {
    console.log("保存的令牌失效了，重新配对、重新申请遥控");
    await pair();
    await enroll();
    return connect(false);
  }
  die(`连事件流失败：${e.error}`);
}

/** 流断了，问一下是为什么 */
async function whyEnded(): Promise<never> {
  let r: Response;
  try {
    r = await fetch(`${base}/v1/control`, { headers: { authorization: `Bearer ${st.token}` } });
  } catch {
    die("小助手退出了，事件流断开");
  }
  if (!r.ok && (await errInfo(r)).code === "unpaired") die("电脑上断开了这台模拟手机的配对，重新运行会重新配对");
  const c = (await r.json().catch(() => ({}))) as { enabled?: boolean; granted?: boolean };
  if (c.enabled === false) die("电脑上关掉了遥控总开关");
  if (c.granted === false) die("电脑上收回了这台手机的遥控授权，重新运行会重新申请");
  die("事件流断开了");
}

/** 连上事件流并拉一遍待批准（先连流再拉列表，中间来的不会漏），返回流 */
async function openStream(): Promise<Response> {
  const r = await connect();
  console.log(chatMode ? "✓ 已连上事件流" : "✓ 已连上事件流，等待待批准…（Ctrl+C 退出）");
  await refresh();
  return r;
}

/**
 * 一直读事件流，直到断开。
 * 这个脚本不带 since、不重连，流断了就退出；iOS 端要带 since 重连，见设计 15.3
 */
async function readStream(r: Response): Promise<never> {
  const path = "/v1/control/events";
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch {
      break;
    }
    if (chunk.done) break;
    buf += dec.decode(chunk.value, { stream: true });
    let i: number;
    // SSE：空行分隔一条消息，只看 data: 行；id、retry、心跳注释都不用管
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of block.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const e = open<ControlEvent | { type: "resync" }>(st.key!, "evt", "GET", path, JSON.parse(line.slice(6)) as Envelope);
        if (e.type === "resync") {
          await refresh();
          if (chatMode) await catchUp();
        } else if (e.type === "approval") e.op === "add" ? enqueue(e.approval) : removed(e.id, e.reason);
        else if (e.type === "control" && !e.granted) die("电脑上收回了这台手机的遥控授权，重新运行会重新申请");
        else if (e.type === "control" && !e.enabled) die("电脑上关掉了遥控总开关");
        else if (e.type === "chat" || e.type === "chatState") chatEvent(e);
      }
    }
  }
  return whyEnded();
}

async function listen(): Promise<never> {
  return readStream(await openStream());
}

// ───── 对话（chat 子命令）─────

/** 正在聊的会话；发起前是 null，那时来的对话事件先攒着 */
let chatKey: string | null = null;
type ChatEvent = Extract<ControlEvent, { type: "chat" | "chatState" }>;
const pending: ChatEvent[] = [];
/** 这一轮还在跑。发消息前先置 true，事件流里的 chatState 再改回 false */
let running = false;
const mine = new Set<string>(); // 自己发的消息的 clientMsgId
const printed = new Map<number, string>(); // n → 打印过的状态（非 activity 是空串）
let lastN = 0;

const ACT_MARK: Record<string, string> = { ok: "✓", error: "✗", denied: "⊘" };
/** 逐字回复：n → 已经打到终端上的文字；openLine 是正在往后接字的那一行 */
const shownText = new Map<number, string>();
let openLine: number | null = null;
/** 工具详情：n → 已经打到终端上的 detail 前缀（只打整行，最后一截等结束再打） */
const shownDetail = new Map<number, string>();
const DETAIL_LINES = 60;

/** 别的行要打印之前，先把正在接字的那行收掉 */
function closeLine() {
  if (openLine === null) return;
  process.stdout.write("\n");
  openLine = null;
}

function out(line: string) {
  closeLine();
  console.log(line);
}

/** 把 detail 新增的部分按行打出来；done 为假时只打到最后一个换行 */
function printDetail(it: ChatItem, done: boolean) {
  const d = it.detail ?? "";
  const prev = shownDetail.get(it.n) ?? "";
  let add: string;
  if (d.startsWith(prev)) add = d.slice(prev.length);
  else {
    // 截断过或者被整个替换（命令结束时给的是全量）：从头再打一遍
    if (prev) out(`      ┄┄ 完整${it.detailKind === "diff" ? " diff" : "输出"} ┄┄`);
    add = d;
  }
  const cut = done ? add.length : add.lastIndexOf("\n") + 1;
  if (cut <= 0) return;
  const chunk = add.slice(0, cut);
  shownDetail.set(it.n, (d.startsWith(prev) ? prev : "") + chunk);
  const lines = chunk.replace(/\n$/, "").split("\n");
  const shown = lines.length > DETAIL_LINES ? [...lines.slice(0, DETAIL_LINES), `…（还有 ${lines.length - DETAIL_LINES} 行）`] : lines;
  for (const l of shown) out(`      │ ${l}`);
}

/** 按规则打印一条聊天记录；history 为真时自己发的也打印（翻旧记录） */
function printItem(it: ChatItem, history = false) {
  lastN = Math.max(lastN, it.n);
  const prev = printed.get(it.n);
  if (it.role === "activity") {
    const s = it.status ?? "running";
    const done = s !== "running";
    if (prev !== s && (prev === undefined || ACT_MARK[s])) {
      printed.set(it.n, s);
      out(`    ${ACT_MARK[s] ?? "·"} ${it.text}`);
    }
    if (it.detail) printDetail(it, done);
    if (done && prev !== s) {
      const tail = [
        it.detailKind ? `[${it.detailKind}${it.detailTruncated ? "，截过" : ""}]` : "",
        it.exitCode !== undefined ? `退出码 ${it.exitCode}` : "",
        it.durationMs !== undefined ? `${it.durationMs} 毫秒` : "",
      ].filter(Boolean);
      if (tail.length) out(`      └ ${tail.join("，")}`);
    }
    return;
  }
  if (it.role === "assistant") {
    const had = shownText.get(it.n);
    if (had === undefined) {
      closeLine();
      process.stdout.write(`AI：${it.text}`);
      shownText.set(it.n, it.text);
      openLine = it.n;
    } else if (it.text.startsWith(had)) {
      const add = it.text.slice(had.length);
      if (add) {
        if (openLine !== it.n) {
          closeLine();
          process.stdout.write("AI（接上）：");
          openLine = it.n;
        }
        process.stdout.write(add);
      }
      shownText.set(it.n, it.text);
    } else {
      out(`AI（最终版）：${it.text}`);
      shownText.set(it.n, it.text);
    }
    if (!it.streaming && openLine === it.n) closeLine();
    printed.set(it.n, "");
    return;
  }
  if (prev !== undefined) return;
  printed.set(it.n, "");
  if (it.role === "user") {
    if (history) out(`我：${it.text}`);
    else if (!(it.clientMsgId && mine.has(it.clientMsgId))) out(`（别处发来）${it.text}`);
  } else out(`[${it.text}]`);
}

function chatEvent(e: ChatEvent) {
  if (chatKey === null) {
    pending.push(e);
    return;
  }
  if (e.key !== chatKey) return;
  // FAKE_PHONE_TRACE=1：每条对话事件在标准错误里记一行，看逐字推送的节奏
  if (e.type === "chat" && process.env.FAKE_PHONE_TRACE === "1") {
    const it = e.item;
    console.error(`[事件 ${new Date().toISOString().slice(17, 23)}] n=${it.n} ${it.role}${it.streaming ? " streaming" : ""}${it.status ? ` ${it.status}` : ""} 文字 ${it.text.length} 字${it.detail !== undefined ? `，detail ${it.detail.length} 字` : ""}`);
  }
  if (e.type === "chat") printItem(e.item);
  else running = e.running;
}

/** 事件流重连过：把漏掉的聊天记录补上 */
async function catchUp() {
  if (!chatKey) return;
  for (;;) {
    const r = await api<{ items: ChatItem[]; last: number }>("GET", `${sessionPath(chatKey)}/messages?after=${lastN}&limit=200`);
    if (!r || !r.items.length) return;
    r.items.forEach((it) => printItem(it));
    if (r.items.length < 200) return;
  }
}

const sessionPath = (key: string) => `/v1/control/sessions/${encodeURIComponent(key)}`;

// 输入：一行一行排队，读完是 null
const lines: (string | null)[] = [];
let lineWaiter: ((l: string | null) => void) | null = null;
function pushLine(l: string | null) {
  if (lineWaiter) {
    const w = lineWaiter;
    lineWaiter = null;
    w(l);
  } else lines.push(l);
}
function nextLine(): Promise<string | null> {
  if (lines.length) return Promise.resolve(lines.shift()!);
  return new Promise((r) => (lineWaiter = r));
}
const interactive = !!process.stdin.isTTY;

/** 等这一轮跑完；orAsk 为真时有待批准等人回答也算等到了（下一行就是回答）。超时返回 false */
async function waitIdle(maxMs: number, orAsk: boolean): Promise<boolean> {
  const until = Date.now() + maxMs;
  while (running && !(orAsk && waiting)) {
    if (Date.now() > until) return false;
    await sleep(100);
  }
  return true;
}

/** 读一行非空的；读完了就退出 */
async function readChoice(prompt: string, max: number): Promise<number> {
  for (;;) {
    process.stdout.write(prompt);
    const l = await nextLine();
    if (l === null) die("没有输入，退出");
    if (!interactive) console.log(l); // 管道喂的不回显，补一下，输出才看得懂
    const n = Number(l.trim());
    if (Number.isInteger(n) && n >= 1 && n <= max) return n - 1;
    console.log(`输入 1 到 ${max} 的序号`);
  }
}

async function pickProject(): Promise<{ id: string; name: string }> {
  // 第三版：只列这个工具用过的 + 手动加的
  const r = await api<{ projects: { id: string; name: string; lastUsedAt?: string; tools?: Tool[]; manual?: boolean }[] }>(
    "GET",
    `/v1/control/projects?tool=${chatTool}`,
  );
  if (!r) die("拉项目列表失败");
  const all = r.projects;
  if (!all.length) die("电脑上还没有可用的项目，先在 Tokling 面板的“遥控”里加一个");
  let cands = all;
  if (opt.project) {
    const q = opt.project.toLowerCase();
    cands = all.filter((p) => p.name.toLowerCase().includes(q));
    const exact = cands.filter((p) => p.name.toLowerCase() === q);
    if (exact.length === 1) cands = exact;
    if (!cands.length) die(`没有名字里带“${opt.project}”的项目，现有：${all.map((p) => p.name).join("、")}`);
    if (cands.length === 1) return cands[0]!;
  }
  console.log("项目：");
  cands.forEach((p, i) => console.log(`  ${i + 1}. ${p.name}${p.lastUsedAt ? `（最近用过 ${p.lastUsedAt.slice(0, 16).replace("T", " ")}）` : ""}`));
  return cands[await readChoice("选一个项目的序号：", cands.length)]!;
}

async function pickSession(): Promise<ManagedSession> {
  const r = await api<{ sessions: ManagedSession[] }>("GET", "/v1/control/sessions");
  if (!r) die("拉会话列表失败");
  if (!r.sessions.length) die("电脑上还没有手机发起的会话，去掉 --resume 发起一个");
  console.log("会话：");
  r.sessions.forEach((s, i) =>
    console.log(`  ${i + 1}. [${s.tool}] ${s.project} · ${s.title}${s.running ? "（在跑）" : ""}  ${s.updatedAt.slice(0, 16).replace("T", " ")}`),
  );
  return r.sessions[await readChoice("选一个会话的序号：", r.sessions.length)]!;
}

/** 接着聊之前先把最近 20 条打印出来 */
async function printHistory(key: string) {
  const all: ChatItem[] = [];
  let after = 0;
  for (;;) {
    const r = await api<{ items: ChatItem[]; last: number }>("GET", `${sessionPath(key)}/messages?after=${after}&limit=200`);
    if (!r) die("拉聊天记录失败");
    all.push(...r.items);
    if (r.items.length < 200) break;
    after = r.last;
  }
  const recent = all.slice(-20);
  console.log(recent.length ? `── 最近 ${recent.length} 条 ──` : "── 还没有聊天记录 ──");
  // 没打印的老记录也记下来，免得事件流补发时又冒出来
  for (const it of all.slice(0, -20)) {
    printed.set(it.n, it.role === "activity" ? (it.status ?? "running") : "");
    lastN = Math.max(lastN, it.n);
  }
  recent.forEach((it) => printItem(it, true));
  console.log("──────");
}

/** 发一条消息；给了 project 就是用这句话发起新会话 */
async function say(text: string, project?: { id: string }): Promise<void> {
  const clientMsgId = randomUUID();
  mine.add(clientMsgId);
  running = true; // 先置上：回复可能比事件流里的"跑完了"来得还晚
  if (!chatKey && opt.adopt) {
    const r = await api<{ session: ManagedSession }>("POST", "/v1/control/sessions/adopt", {
      key: opt.adopt,
      text,
      clientMsgId,
      mode: chatModeOpt,
      ...(fork ? { fork: true } : {}),
      ...pickOpt,
    });
    if (!r) die("没能接着聊（Codex 在电脑上正开着这个对话的话，先在电脑上退出它，或者加 --fork 另开一份）");
    chatKey = r.session.key;
    running = r.session.running;
    console.log(`✓ 已接着聊（${r.session.tool} · ${r.session.project} · ${r.session.key}${r.session.forked ? " · 另开了一份" : ""}）`);
    // 开头是电脑上的上文
    await printHistory(chatKey);
    for (const e of pending.splice(0)) chatEvent(e);
    return;
  }
  if (project) {
    const r = await api<{ session: ManagedSession }>("POST", "/v1/control/sessions", {
      tool: chatTool,
      projectId: project.id,
      mode: chatModeOpt,
      text,
      clientMsgId,
      ...pickOpt,
    });
    if (!r) die("没能发起对话");
    chatKey = r.session.key;
    running = r.session.running;
    console.log(`✓ 已发起对话（${r.session.tool} · ${r.session.project}）`);
    for (const e of pending.splice(0)) chatEvent(e);
    return;
  }
  const r = await api<{ ok: boolean }>("POST", `${sessionPath(chatKey!)}/messages`, { text, clientMsgId, ...pickOpt });
  if (!r) running = false;
}

/** 回答等着的待批准；不是 y/n 就再问一遍 */
function answer(line: string) {
  const a = line.trim().toLowerCase();
  if (!interactive) console.log(a);
  if (a === "y" || a === "n") waiting!.resolve(a === "y" ? "allow" : "deny");
  else process.stdout.write("输入 y 或 n：");
}

async function chat(): Promise<never> {
  // 批准提示等别处打印的行也先把正在接字的那行收掉
  const log = console.log.bind(console);
  console.log = (...a: unknown[]) => {
    closeLine();
    log(...a);
  };
  const info = await controlInfo();
  if (!info.enabled) die("电脑上还没打开遥控，先在 Tokling 面板里打开“遥控”总开关");
  if (!info.granted || !st.key || info.scope !== "full") {
    if (info.granted && info.scope !== "full") console.log("这台手机只获准批准操作，聊天要再申请一次完整授权");
    await enroll();
  }

  const ri = createInterface({ input: process.stdin });
  ri.on("line", (l) => pushLine(l));
  ri.on("close", () => pushLine(null));

  let project: { id: string; name: string } | undefined;
  let resumed: ManagedSession | undefined;
  if (listCmd === "models") {
    const r = await api<{ models: { id: string; name: string; efforts: string[]; isDefault?: boolean }[]; default: unknown; error?: string }>(
      "GET",
      `/v1/control/models?tool=${chatTool}`,
    );
    if (!r) die("拉模型清单失败");
    if (r.error) console.log(`（${r.error}）`);
    for (const m of r.models) console.log(`  ${m.isDefault ? "*" : " "} ${m.id}  ${m.name}  [${m.efforts.join(" ")}]`);
    console.log(`默认：${JSON.stringify(r.default)}`);
    process.exit(0);
  }
  if (listCmd === "history") {
    const p = await pickProject();
    const r = await api<{ sessions: { key: string; title: string; updatedAt: string; open: boolean }[] }>(
      "GET",
      `/v1/control/history?tool=${chatTool}&projectId=${p.id}`,
    );
    if (!r) die("拉电脑上的会话失败");
    for (const s of r.sessions) console.log(`  ${s.key}  ${s.updatedAt.slice(0, 16).replace("T", " ")}${s.open ? "（窗口开着）" : ""}  ${s.title}`);
    process.exit(0);
  }
  if (resume) resumed = await pickSession();
  else if (opt.adopt) {
    // 接着聊：第一行话跟着 adopt 一起发
  } else {
    if (info.tools && info.tools[chatTool]?.installed === false) die(`电脑上没装 ${TOOL_NAME[chatTool]}`);
    project = await pickProject();
  }

  const stream = await openStream();
  void readStream(stream);

  if (resumed) {
    console.log(`接着聊：[${resumed.tool}] ${resumed.project} · ${resumed.title}`);
    // 先翻记录再认领事件：翻的时候来的事件攒着，翻完补上，重复的按 n 去掉
    await printHistory(resumed.key);
    chatKey = resumed.key;
    running = resumed.running;
    for (const e of pending.splice(0)) chatEvent(e);
  } else if (opt.adopt) console.log(`接着聊电脑上的会话：${opt.adopt}${fork ? "（另开一份）" : ""}`);
  else console.log(`项目：${project!.name}，工具：${chatTool}，模式：${chatModeOpt === "ask" ? "每一步都问我" : "改文件不用问"}`);
  console.log("每输入一行发一条消息；/stop 停下这一轮，/quit 退出");

  for (;;) {
    // 不是终端（管道喂进来的）：等这一轮跑完再读下一行，有待批准时下一行就是回答
    if (!interactive && chatKey) {
      if (!(await waitIdle(120_000, !auto))) console.log("（等了 120 秒这一轮还没跑完，接着往下）");
    }
    const l = await nextLine();
    if (l === null) {
      // 没有 --auto 时，待批准只能靠输入回答；输入已经没了，再等也没人答
      const noAnswer = () => {
        console.log("没有输入了，待批准没人答，先退出；会话留在电脑上");
        process.exit(1);
      };
      if (waiting && !auto) noAnswer();
      if (running) {
        console.log("（输入结束，等这一轮跑完再退出…）");
        const idle = await waitIdle(120_000, !auto);
        if (waiting && !auto) noAnswer();
        if (!idle) {
          console.log("等了 120 秒这一轮还没跑完，先退出（退出码 124）；会话留在电脑上");
          process.exit(124);
        }
      }
      process.exit(0);
    }
    const t = l.trim();
    if (t === "/quit") process.exit(0);
    if (t === "/stop") {
      if (!chatKey) console.log("还没有对话");
      else if (await api("POST", `${sessionPath(chatKey)}/interrupt`, {})) console.log("✓ 已让电脑停下这一轮");
      continue;
    }
    if (waiting && !auto) {
      answer(t);
      continue;
    }
    if (!t) continue;
    if (!chatKey) await say(t, project);
    else await say(t);
  }
}

// ───── 开始 ─────

if (viaRelay) {
  // 配对只能在局域网里做；配好后问电脑的中转地址，之后全走中转
  if (!st.token) await pair();
  const r = await call("/v1/relay");
  if (!r.ok) die(`读中转地址失败：${await errOf(r)}`);
  const info = (await r.json()) as { enabled: boolean; url?: string; id?: string };
  if (!info.enabled || !info.url || !info.id) die("电脑上没打开“出门在外也能连”，先在 Tokling 面板里打开");
  base = `${info.url.replace(/\/+$/, "")}/h/${info.id}`;
}
console.log(`模拟手机“${deviceName}” → ${base}`);
if (chatMode) await chat();
const info = await controlInfo();
if (!info.enabled) die("电脑上还没打开遥控，先在 Tokling 面板里打开“遥控”总开关");
if (!info.granted || !st.key) await enroll();
await listen();

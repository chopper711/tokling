// 连中转服务器：小助手主动连出去一条 WebSocket，手机在外网发来的请求经它转进来，交给本机的接口处理。
// 协议见 relay/src/relay.ts 开头。这里有两条底线：
// 1. 转进来的请求一律当作“不是本机发的”（来源 IP 记为 relay），面板、钩子、开关这些只许本机用的接口进不来；
// 2. 配对接口不经中转（必须在同一个局域网里配对），只放行 /v1/ 下面的其余接口，鉴权照旧靠设备令牌和遥控信封。
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** 打包时由 desktop/build.sh 从仓库根目录的 relay.local.json 编进来（bun build --define）；源码直接跑时没有这个常量 */
declare const TOKLING_RELAY_URL: string | undefined;

/** 源码直接跑（开发）时读仓库根目录的 relay.local.json；读不到返回空 */
function localRelayUrl(): string {
  try {
    const p = join(import.meta.dir, "..", "..", "relay.local.json");
    if (!existsSync(p)) return "";
    const u = JSON.parse(readFileSync(p, "utf8"))?.relayUrl;
    return typeof u === "string" && /^https?:\/\//.test(u) ? u : "";
  } catch {
    return "";
  }
}

/**
 * 内置的中转服务器地址。服务器信息不进代码仓库：打包时编进来，开发时读本机配置。
 * 都没有就是空：这台电脑用不了中转（面板上会说明）。环境变量 TOKENPET_RELAY_URL、配置里的 relay.url 优先
 */
export const DEFAULT_RELAY_URL: string = typeof TOKLING_RELAY_URL === "string" && TOKLING_RELAY_URL ? TOKLING_RELAY_URL : localRelayUrl();

/** 经中转进来的请求在小助手眼里的来源 IP：不是回环地址，localOnly 会拦下 */
export const RELAY_IP = "relay";

export interface RelayConfig {
  /** 打开了“在外网也能连”。默认开（2026-12-03 起，之前默认关） */
  enabled: boolean;
  /** 已经按“默认开”打开过一次：老配置升级时打开一次，之后用户关了就不再动 */
  defaultOn?: boolean;
  /** 在中转上的编号（不是秘密，手机靠它找到这台电脑） */
  id: string;
  /** 向中转证明“我是这台电脑”的密钥，只存本机 */
  secret: string;
  /** 不填用 DEFAULT_RELAY_URL */
  url?: string;
}

export function newRelayConfig(): RelayConfig {
  return { enabled: true, defaultOn: true, id: randomBytes(16).toString("base64url"), secret: randomBytes(32).toString("base64url") };
}

/** 手机能经中转访问的路径，和中转那边的规则一致 */
export function relayAllowed(p: string): boolean {
  if (!p.startsWith("/v1/")) return false;
  if (p === "/v1/pair" || p.startsWith("/v1/pair/")) return false;
  return true;
}

export type RelayState = "off" | "connecting" | "online";

export interface RelayAgentOptions {
  /** 中转地址，http(s)://… */
  url: string;
  id: string;
  secret: string;
  /** 处理一个转进来的请求（小助手里就是 server.fetch，来源 IP 记为 RELAY_IP） */
  handle: (req: Request) => Promise<Response>;
  onState?: (s: RelayState, detail?: string) => void;
  log?: (msg: string) => void;
}

interface Inflight {
  abort: AbortController;
}

/** 一段回复体最大多少字节再切一刀，免得一条消息太大 */
const CHUNK = 256 * 1024;

export class RelayAgent {
  private ws: WebSocket | null = null;
  private stopped = true;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastMsgAt = 0;
  private readonly inflight = new Map<string, Inflight>();
  private _state: RelayState = "off";
  private _detail: string | undefined;

  constructor(private readonly opts: RelayAgentOptions) {}

  get state(): RelayState {
    return this._state;
  }
  get detail(): string | undefined {
    return this._detail;
  }

  private setState(s: RelayState, detail?: string) {
    if (this._state === s && this._detail === detail) return;
    this._state = s;
    this._detail = detail;
    this.opts.onState?.(s, detail);
  }

  private log(m: string) {
    (this.opts.log ?? ((x: string) => console.log(`[${new Date().toLocaleTimeString()}] ${x}`)))(m);
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.abortAll();
    try {
      this.ws?.close(1000, "stop");
    } catch {}
    this.ws = null;
    this.setState("off");
  }

  private abortAll() {
    for (const f of this.inflight.values()) f.abort.abort();
    this.inflight.clear();
  }

  private connect() {
    if (this.stopped) return;
    this.setState("connecting");
    const base = this.opts.url.replace(/\/+$/, "").replace(/^http/, "ws");
    let ws: WebSocket;
    try {
      // Bun 的 WebSocket 客户端可以带请求头
      ws = new WebSocket(`${base}/agent?id=${encodeURIComponent(this.opts.id)}`, {
        headers: { authorization: `Bearer ${this.opts.secret}` },
      } as any);
    } catch (e) {
      this.scheduleRetry(String(e));
      return;
    }
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.retry = 0;
      this.lastMsgAt = Date.now();
    };
    // 每 30 秒发一次心跳，中转回 pong；90 秒什么都没收到就当连接半死，断开重连
    ws.onmessage = (ev) => {
      this.lastMsgAt = Date.now();
      let msg: any;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString("utf8"));
      } catch {
        return;
      }
      if (msg?.t === "hello") {
        this.setState("online");
        this.log("已连上中转，手机在外网也能连到这台电脑");
      } else if (msg?.t === "req") void this.onRequest(msg);
      else if (msg?.t === "cancel") {
        this.inflight.get(msg.id)?.abort.abort();
        this.inflight.delete(msg.id);
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.abortAll();
      if (this.stopped) return;
      // 握手被拒（密钥不对）时 Bun 报 1002 / 1006，靠 opened 区分：没打开过就当连不上，照常重试，但标记出来
      this.scheduleRetry(opened ? `断开（${ev.code}）` : "连不上中转");
    };
    ws.onerror = () => {};
    if (!this.watchdog) {
      this.watchdog = setInterval(() => {
        if (!this.ws || this._state !== "online") return;
        if (Date.now() - this.lastMsgAt > 90_000) {
          try {
            this.ws.close(4001, "idle");
          } catch {}
          return;
        }
        this.sendMsg({ t: "ping" });
      }, 30_000);
    }
  }

  private scheduleRetry(why: string) {
    if (this.stopped) return;
    this.retry++;
    const delay = Math.min(60_000, 1000 * 2 ** Math.min(this.retry, 6)) * (0.75 + Math.random() * 0.5);
    this.setState("connecting", why);
    if (this.retry === 1 || this.retry % 10 === 0) this.log(`中转${why}，${Math.round(delay / 1000)} 秒后重连`);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private sendMsg(msg: unknown): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  private async onRequest(msg: { id: string; m: string; p: string; h?: Record<string, string>; b?: string }) {
    const id = String(msg.id);
    const path = typeof msg.p === "string" ? msg.p : "";
    const pathOnly = path.split("?")[0] ?? "";
    if (!path.startsWith("/") || !relayAllowed(pathOnly)) {
      this.sendMsg({ t: "res", id, s: 404, h: { "content-type": "application/json" } });
      this.sendMsg({ t: "data", id, b: Buffer.from(JSON.stringify({ error: "not found" })).toString("base64") });
      this.sendMsg({ t: "end", id });
      return;
    }
    const abort = new AbortController();
    this.inflight.set(id, { abort });
    try {
      const method = typeof msg.m === "string" ? msg.m.toUpperCase() : "GET";
      const headers = new Headers();
      for (const [k, v] of Object.entries(msg.h ?? {})) if (typeof v === "string") headers.set(k, v);
      // Host 故意写成假的：本机接口的 Host 白名单认不出它
      const req = new Request(`http://relay.invalid${path}`, {
        method,
        headers,
        body: msg.b && method !== "GET" && method !== "HEAD" ? Buffer.from(msg.b, "base64") : undefined,
        signal: abort.signal,
      });
      const res = await this.opts.handle(req);
      if (abort.signal.aborted) return;
      const h: Record<string, string> = {};
      res.headers.forEach((v, k) => (h[k] = v));
      if (!h["date"]) h["date"] = new Date().toUTCString();
      this.sendMsg({ t: "res", id, s: res.status, h });
      if (res.body) {
        const reader = res.body.getReader();
        abort.signal.addEventListener("abort", () => void reader.cancel().catch(() => {}));
        while (true) {
          const { value, done } = await reader.read();
          if (done || abort.signal.aborted) break;
          if (!value?.length) continue;
          for (let i = 0; i < value.length; i += CHUNK) {
            if (!this.sendMsg({ t: "data", id, b: Buffer.from(value.subarray(i, i + CHUNK)).toString("base64") })) {
              abort.abort();
              void reader.cancel().catch(() => {});
              break;
            }
          }
        }
      }
      if (!abort.signal.aborted) this.sendMsg({ t: "end", id });
    } catch (e) {
      if (!abort.signal.aborted) this.sendMsg({ t: "err", id, e: String(e).slice(0, 200) });
    } finally {
      this.inflight.delete(id);
    }
  }
}

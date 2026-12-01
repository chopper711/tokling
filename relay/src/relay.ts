// 中转服务：电脑上的小助手主动连上来（WebSocket），手机的 HTTP 请求经这里原样转给它。
// 中转只认路径和长度，不解内容：遥控接口本身是端到端加密的（见 helper/src/control/secure.ts），
// 普通接口靠手机的设备令牌鉴权，令牌和数据在手机↔中转、中转↔电脑两段都走 HTTPS / WSS。
//
// 电脑这一侧的协议（文本帧，JSON）：
//   连上：GET /agent?id=<编号>，头 Authorization: Bearer <密钥>。第一次用这个编号的电脑认领它，以后只认同一把密钥。
//   中转 → 电脑：{t:"req", id, m, p, h, b?}  转来一个请求；b 是 base64 的请求体
//               {t:"cancel", id}            手机断开了，这个请求不用再回
//   电脑 → 中转：{t:"res", id, s, h}         回复的状态码和头
//               {t:"data", id, b}           回复体的一段（base64）
//               {t:"end", id}               回复结束
//               {t:"err", id, e}            没法回复（中转回 502）
//               {t:"ping"}                  心跳，中转回 {t:"pong"}（协议层的 ping 电脑那边的代码看不到，所以在消息里再做一层）
// 手机这一侧：https://中转/h/<编号>/v1/...，路径、方法、头、体都原样带到电脑上。
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Server, ServerWebSocket } from "bun";

export const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MIN_SECRET = 32;
/** 请求体上限 */
export const MAX_BODY = 4 * 1024 * 1024;
/** 电脑多久没回状态码就算超时。长轮询最多等 25 秒，留足余量 */
export const HEAD_TIMEOUT_MS = 90_000;
/** 一台电脑同时挂着的请求数上限（事件长连接也算） */
export const MAX_INFLIGHT = 64;
/** 每个 IP 每分钟最多发多少请求 */
export const RATE_PER_MIN = 600;
/** 电脑那条 WebSocket 积压超过这么多就不再往里塞，免得内存涨上去 */
const MAX_WS_BUFFER = 8 * 1024 * 1024;

/** 转给电脑的请求头；其余的（Cookie、代理加的头）一律不带 */
const FORWARD_REQ_HEADERS = ["authorization", "accept", "accept-language", "content-type", "last-event-id", "x-tp-env"];
/** 回给手机的回复头 */
const FORWARD_RES_HEADERS = ["content-type", "cache-control", "date", "retry-after"];

export interface RelayOptions {
  /** 电脑编号和密钥摘要存在哪个文件 */
  storePath: string;
  now?: () => number;
  log?: (msg: string) => void;
}

interface AgentData {
  kind: "agent";
  hostId: string;
}

interface Pending {
  hostId: string;
  /** 电脑回了状态码就 resolve 成 Response */
  resolveHead: (r: Response) => void;
  headTimer: ReturnType<typeof setTimeout>;
  /** 回复体的流；还没回状态码时是 null */
  ctrl: ReadableStreamDefaultController<Uint8Array> | null;
  done: boolean;
}

interface Store {
  /** 编号 → 密钥的 sha256（hex） */
  hosts: Record<string, { h: string; at: string }>;
}

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** 手机能经中转访问的路径：只有 /v1/ 下面的，配对接口除外（配对必须在同一个局域网里做） */
export function allowedPath(p: string): boolean {
  if (!p.startsWith("/v1/")) return false;
  if (p === "/v1/pair" || p.startsWith("/v1/pair/")) return false;
  if (p.includes("/../") || p.endsWith("/..")) return false;
  return true;
}

export class Relay {
  private readonly agents = new Map<string, ServerWebSocket<AgentData>>();
  private readonly pending = new Map<string, Pending>();
  private readonly rate = new Map<string, { n: number; reset: number }>();
  private store: Store;
  private seq = 0;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: RelayOptions) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.log(`[${new Date().toISOString()}] ${m}`));
    this.store = this.load();
  }

  private load(): Store {
    try {
      if (existsSync(this.opts.storePath)) {
        const s = JSON.parse(readFileSync(this.opts.storePath, "utf8")) as Store;
        if (s && typeof s.hosts === "object") return s;
      }
    } catch (e) {
      this.log(`读编号表失败，按空表处理：${e}`);
    }
    return { hosts: {} };
  }

  private persist() {
    mkdirSync(dirname(this.opts.storePath), { recursive: true });
    const tmp = `${this.opts.storePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.store, null, 1), { mode: 0o600 });
    renameSync(tmp, this.opts.storePath);
  }

  /** 在线电脑数、挂着的请求数，给 /healthz 用 */
  stats() {
    return { agents: this.agents.size, inflight: this.pending.size, known: Object.keys(this.store.hosts).length };
  }

  /** 每分钟一个窗口的简单计数 */
  private limited(ip: string): boolean {
    const t = this.now();
    let r = this.rate.get(ip);
    if (!r || t >= r.reset) {
      r = { n: 0, reset: t + 60_000 };
      this.rate.set(ip, r);
      if (this.rate.size > 50_000) for (const [k, v] of this.rate) if (t >= v.reset) this.rate.delete(k);
    }
    r.n++;
    return r.n > RATE_PER_MIN;
  }

  async fetch(req: Request, srv: Server<AgentData>): Promise<Response | undefined> {
    const url = new URL(req.url);
    const ip = req.headers.get("x-real-ip") ?? srv.requestIP(req)?.address ?? "";

    if (url.pathname === "/healthz") return json({ ok: true, ...this.stats() }, 200);

    if (url.pathname === "/agent") return this.upgrade(req, url, srv);

    const m = url.pathname.match(/^\/h\/([^/]+)(\/.*)$/);
    if (!m) return json({ error: "not found" }, 404);
    if (this.limited(ip)) return json({ error: "too many requests", code: "relayRateLimited" }, 429);
    const hostId = m[1]!;
    const path = m[2]!;
    if (!ID_RE.test(hostId) || !allowedPath(path)) return json({ error: "not found" }, 404);
    // 长连接（事件流、长轮询）不能被空闲超时掐断：电脑那边 15 秒一个心跳
    srv.timeout(req, 0);
    return this.forward(req, hostId, path + url.search);
  }

  private upgrade(req: Request, url: URL, srv: Server<AgentData>): Response | undefined {
    const hostId = url.searchParams.get("id") ?? "";
    const auth = req.headers.get("authorization") ?? "";
    const secret = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!ID_RE.test(hostId) || secret.length < MIN_SECRET) return json({ error: "bad id or secret" }, 400);
    const known = this.store.hosts[hostId];
    const digest = sha(secret);
    if (known && !sameHex(known.h, digest)) {
      this.log(`拒绝：编号 ${hostId.slice(0, 6)}… 的密钥不对`);
      return json({ error: "secret mismatch", code: "relaySecretMismatch" }, 403);
    }
    if (!known) {
      this.store.hosts[hostId] = { h: digest, at: new Date(this.now()).toISOString() };
      this.persist();
      this.log(`新电脑认领编号 ${hostId.slice(0, 6)}…`);
    }
    if (srv.upgrade(req, { data: { kind: "agent", hostId } as AgentData })) return undefined;
    return json({ error: "websocket upgrade required" }, 426);
  }

  private forward(req: Request, hostId: string, path: string): Promise<Response> | Response {
    const ws = this.agents.get(hostId);
    if (!ws) return json({ error: "computer offline", code: "relayOffline" }, 503);
    let inflight = 0;
    for (const p of this.pending.values()) if (p.hostId === hostId) inflight++;
    if (inflight >= MAX_INFLIGHT) return json({ error: "too many requests", code: "relayBusy" }, 429);
    const len = Number(req.headers.get("content-length") ?? "0");
    if (len > MAX_BODY) return json({ error: "body too large" }, 413);

    return (async () => {
      let body: string | undefined;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const buf = Buffer.from(await req.arrayBuffer());
        if (buf.length > MAX_BODY) return json({ error: "body too large" }, 413);
        if (buf.length) body = buf.toString("base64");
      }
      const h: Record<string, string> = {};
      for (const k of FORWARD_REQ_HEADERS) {
        const v = req.headers.get(k);
        if (v !== null) h[k] = v;
      }
      const id = `${(++this.seq).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      const head = new Promise<Response>((resolveHead) => {
        const headTimer = setTimeout(() => this.finish(id, json({ error: "computer timed out", code: "relayTimeout" }, 504)), HEAD_TIMEOUT_MS);
        this.pending.set(id, { hostId, resolveHead, headTimer, ctrl: null, done: false });
      });
      // 手机断开：告诉电脑不用回了，流也收掉
      req.signal.addEventListener("abort", () => {
        if (!this.pending.has(id)) return;
        this.send(hostId, { t: "cancel", id });
        this.finish(id);
      });
      if (!this.send(hostId, { t: "req", id, m: req.method, p: path, h, b: body })) {
        this.finish(id, json({ error: "computer offline", code: "relayOffline" }, 503));
      }
      return head;
    })();
  }

  private send(hostId: string, msg: unknown): boolean {
    const ws = this.agents.get(hostId);
    if (!ws) return false;
    if (ws.getBufferedAmount() > MAX_WS_BUFFER) return false;
    return ws.send(JSON.stringify(msg)) > 0;
  }

  /** 收掉一个请求：还没回状态码就用 fallback 回（默认 502），已经在流就关流 */
  private finish(id: string, fallback?: Response) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    p.done = true;
    clearTimeout(p.headTimer);
    if (p.ctrl) {
      try {
        p.ctrl.close();
      } catch {}
    } else {
      p.resolveHead(fallback ?? json({ error: "bad gateway", code: "relayOffline" }, 502));
    }
  }

  // ───── 电脑那条 WebSocket ─────

  readonly websocket = {
    idleTimeout: 120,
    maxPayloadLength: 16 * 1024 * 1024,
    sendPings: true,
    open: (ws: ServerWebSocket<AgentData>) => {
      const { hostId } = ws.data;
      const old = this.agents.get(hostId);
      this.agents.set(hostId, ws);
      // 同一台电脑重连：旧连接上挂着的请求都作废
      if (old && old !== ws) {
        this.dropAll(hostId);
        try {
          old.close(4000, "replaced");
        } catch {}
      }
      ws.send(JSON.stringify({ t: "hello", ok: true }));
      this.log(`电脑上线 ${hostId.slice(0, 6)}…（在线 ${this.agents.size}）`);
    },
    message: (ws: ServerWebSocket<AgentData>, raw: string | Buffer) => {
      let msg: any;
      try {
        msg = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
      } catch {
        return;
      }
      if (msg?.t === "ping") {
        ws.send(JSON.stringify({ t: "pong" }));
        return;
      }
      const p = typeof msg?.id === "string" ? this.pending.get(msg.id) : undefined;
      if (!p || p.hostId !== ws.data.hostId) return;
      switch (msg.t) {
        case "res": {
          if (p.ctrl) return;
          clearTimeout(p.headTimer);
          const headers = new Headers();
          const h = msg.h && typeof msg.h === "object" ? msg.h : {};
          for (const k of FORWARD_RES_HEADERS) if (typeof h[k] === "string") headers.set(k, h[k]);
          if ((headers.get("content-type") ?? "").startsWith("text/event-stream")) headers.set("x-accel-buffering", "no");
          const status = Number(msg.s) >= 200 && Number(msg.s) <= 599 ? Number(msg.s) : 502;
          const id = msg.id as string;
          const stream = new ReadableStream<Uint8Array>({
            start: (ctrl) => {
              p.ctrl = ctrl;
            },
            cancel: () => {
              if (!this.pending.has(id)) return;
              this.send(p.hostId, { t: "cancel", id });
              this.finish(id);
            },
          });
          p.resolveHead(new Response(status === 204 || status === 304 ? null : stream, { status, headers }));
          return;
        }
        case "data": {
          if (!p.ctrl || typeof msg.b !== "string") return;
          try {
            p.ctrl.enqueue(new Uint8Array(Buffer.from(msg.b, "base64")));
          } catch {
            this.finish(msg.id);
          }
          return;
        }
        case "end":
          this.finish(msg.id);
          return;
        case "err":
          this.finish(msg.id, json({ error: "computer error", code: "relayAgentError" }, 502));
          return;
      }
    },
    close: (ws: ServerWebSocket<AgentData>) => {
      const { hostId } = ws.data;
      if (this.agents.get(hostId) !== ws) return;
      this.agents.delete(hostId);
      this.dropAll(hostId);
      this.log(`电脑下线 ${hostId.slice(0, 6)}…（在线 ${this.agents.size}）`);
    },
  };

  private dropAll(hostId: string) {
    for (const [id, p] of this.pending) if (p.hostId === hostId) this.finish(id, json({ error: "computer offline", code: "relayOffline" }, 503));
  }
}

export function serve(opts: RelayOptions & { port: number; hostname?: string }) {
  const relay = new Relay(opts);
  const server = Bun.serve<AgentData, never>({
    port: opts.port,
    hostname: opts.hostname ?? "127.0.0.1",
    idleTimeout: 120,
    maxRequestBodySize: MAX_BODY + 1024,
    fetch: (req, srv) => relay.fetch(req, srv),
    websocket: relay.websocket,
  });
  return { relay, server };
}

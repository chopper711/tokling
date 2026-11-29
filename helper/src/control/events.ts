// 遥控事件流：环形缓冲和序号、SSE 长连接、长轮询、"哪台手机正连着"。
// 只管发和连，不碰配置：设备当前的密钥、怎么加密、有人掉线后怎么办，都由调用方传进来。
import type { Envelope } from "./secure";
import type { ControlEvent, ControlScope } from "../types";

/** 调过 events/poll 的手机 60 秒内算"正连着" */
export const POLL_GRACE_MS = 60_000;
// 逐字推送一条长回复就要几十条事件，留宽一点，免得手机断线一下就要整页重拉
const RING_SIZE = 1000;
const HEARTBEAT_MS = 15_000;

export type NoSeq<T> = T extends unknown ? Omit<T, "seq"> : never;
export type Resync = { type: "resync"; seq: number };

/** 这几种事件带着 AI 的回复原文，只给授权范围是 full 的设备。手机发起的对话里的待批准（source managed）也只给 full，见 fullOnly */
const FULL_ONLY = new Set<ControlEvent["type"]>(["chat", "chatState"]);

export interface EventHubDeps {
  now: () => number;
  /** 配置里这台设备当前的密钥；没有或变了，旧连接就作废 */
  keyOf: (deviceId: string) => string | undefined;
  /** 配置里这台设备当前的授权范围；没获准是 undefined */
  scopeOf: (deviceId: string) => ControlScope | undefined;
  /** 把一条事件封成 evt 方向的信封 */
  seal: (key: string, path: string, e: ControlEvent | Resync) => Envelope;
  /** 有连接断开、或轮询宽限到期：调用方看看是不是已经没有手机在线了 */
  onDisconnect: () => void;
  /** 这台设备当前这次授权的时间（毫秒）；早于它的事件不补发给它，免得重新获准后补收到收回期间的命令原文 */
  grantedAt?: (deviceId: string) => number | undefined;
}

/** 一条开着的事件长连接，或一个正在等的长轮询 */
interface Conn {
  deviceId: string;
  /** 连接建立时这台设备的密钥；配置里的密钥变了（收回、取消配对、重新申请）这条连接就作废 */
  key: string;
  send?: (e: ControlEvent | Resync) => void;
  close: () => void;
}

export class EventHub {
  /** 序号从启动时刻的毫秒数起：重启前手机记着的 since 一定比新环的起点小，续传时会拿到 resync，不会悄悄漏事件 */
  private _seq: number;
  /** to 为空是发给所有设备的，否则只给那一台；at 是推送时间；full 为真只给授权范围是 full 的设备 */
  private ring: { to?: string; at: number; full: boolean; ev: ControlEvent }[] = [];
  /** 还没撤掉的 managed 待批准 id：它的 remove 事件不带 source，靠这里认出来 */
  private managed = new Set<string>();
  private streams = new Set<Conn>();
  private waiters = new Set<Conn>();
  private lastPoll = new Map<string, number>();
  private pollTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: EventHubDeps) {
    this._seq = deps.now();
  }

  get seq(): number {
    return this._seq;
  }

  push(e: NoSeq<ControlEvent>, to?: string): void {
    const ev = { seq: ++this._seq, ...e } as ControlEvent;
    const full = this.fullOnly(ev);
    this.ring.push({ to, at: this.deps.now(), full, ev });
    if (this.ring.length > RING_SIZE) this.ring.shift();
    for (const c of [...this.streams]) {
      if (to && c.deviceId !== to) continue;
      // 设备被取消配对、收回或换了密钥，这条连接就不该再收到任何东西
      if (this.deps.keyOf(c.deviceId) !== c.key) c.close();
      else if (this.canSee(c.deviceId, full)) c.send?.(ev);
    }
    // 长轮询醒来后会再核对一次密钥，对不上回 403。它看不到的事件不叫醒它，免得白白回一个空列表
    for (const w of [...this.waiters]) if ((!to || w.deviceId === to) && this.canSee(w.deviceId, full)) w.close();
  }

  /** 这条事件是不是只给 full：对话类的，和手机发起的对话里的待批准（add 和它的 remove） */
  private fullOnly(ev: ControlEvent): boolean {
    if (FULL_ONLY.has(ev.type)) return true;
    if (ev.type !== "approval") return false;
    if (ev.op === "add") {
      if (ev.approval.source !== "managed") return false;
      this.managed.add(ev.approval.id);
      return true;
    }
    return this.managed.delete(ev.id);
  }

  /** 这台设备能不能收这条事件 */
  private canSee(deviceId: string, full: boolean): boolean {
    return !full || this.deps.scopeOf(deviceId) === "full";
  }

  /**
   * 语义同 SessionTracker.eventsSince：续不上返回 null。
   * 要补的事件里有这台设备当前授权之前推的（它那时没获准或用的是旧授权），也返回 null 让它 resync：
   * 不补发那段的原文，手机重新拉一遍列表就行
   */
  private eventsSince(since: number, deviceId: string): ControlEvent[] | null {
    if (!Number.isFinite(since) || since < 0 || since > this._seq) return null;
    if (since === this._seq) return [];
    const first = this.ring[0]?.ev.seq;
    if (first === undefined || since < first - 1) return null;
    const mine = this.ring.filter((x) => x.ev.seq > since && (!x.to || x.to === deviceId) && this.canSee(deviceId, x.full));
    const grantedAt = this.deps.grantedAt?.(deviceId);
    if (grantedAt !== undefined && mine.some((x) => x.at < grantedAt)) return null;
    return mine.map((x) => x.ev);
  }

  sse(req: Request, url: URL, deviceId: string, key: string): Response {
    const path = url.pathname;
    const since = url.searchParams.get("since") ?? req.headers.get("last-event-id");
    const enc = new TextEncoder();
    let conn: Conn | undefined;
    const body = new ReadableStream({
      start: (ctrl) => {
        let closed = false;
        let hb: ReturnType<typeof setInterval> | undefined;
        const write = (chunk: string) => {
          if (closed) return;
          try {
            ctrl.enqueue(enc.encode(chunk));
          } catch {
            conn?.close();
          }
        };
        const send = (e: ControlEvent | Resync) => {
          const id = e.type === "resync" ? "" : `id: ${e.seq}\n`;
          write(`${id}data: ${JSON.stringify(this.deps.seal(key, path, e))}\n\n`);
        };
        const c: Conn = {
          deviceId,
          key,
          send,
          close: () => {
            if (closed) return;
            closed = true;
            clearInterval(hb);
            this.streams.delete(c);
            try {
              ctrl.close();
            } catch {}
            this.deps.onDisconnect();
          },
        };
        conn = c;
        write("retry: 3000\n\n");
        if (since !== null) {
          const backlog = this.eventsSince(Number(since), deviceId);
          if (backlog === null) send({ type: "resync", seq: this._seq });
          else backlog.forEach(send);
        }
        this.streams.add(c);
        hb = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS);
        req.signal.addEventListener("abort", () => c.close());
      },
      cancel: () => conn?.close(),
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" },
    });
  }

  /** 语义照搬 /v1/events/poll。返回要加密回复的明文；等的时候密钥变了（被收回）返回 null */
  async poll(url: URL, deviceId: string, key: string, signal: AbortSignal): Promise<unknown | null> {
    this.touchPoll(deviceId);
    const sinceRaw = url.searchParams.get("since");
    if (sinceRaw === null) return { seq: this._seq, events: [] };
    const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 25) || 0, 0), 50);
    const evs = await this.waitEvents(Number(sinceRaw), deviceId, key, wait * 1000, signal);
    this.touchPoll(deviceId);
    if (this.deps.keyOf(deviceId) !== key) return null;
    return evs === null ? { type: "resync", seq: this._seq } : { seq: this._seq, events: evs };
  }

  private waitEvents(since: number, deviceId: string, key: string, ms: number, signal: AbortSignal): Promise<ControlEvent[] | null> {
    const ready = this.eventsSince(since, deviceId);
    if (ready === null || ready.length || ms <= 0) return Promise.resolve(ready);
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.waiters.delete(w);
        signal.removeEventListener("abort", finish);
        resolve(this.eventsSince(since, deviceId));
      };
      const w: Conn = { deviceId, key, close: () => queueMicrotask(finish) };
      const timer = setTimeout(finish, ms);
      this.waiters.add(w);
      signal.addEventListener("abort", finish);
    });
  }

  /** 记下轮询时间；宽限期过了通知调用方再看一眼 */
  private touchPoll(deviceId: string): void {
    this.lastPoll.set(deviceId, this.deps.now());
    clearTimeout(this.pollTimers.get(deviceId));
    this.pollTimers.set(
      deviceId,
      setTimeout(() => {
        this.pollTimers.delete(deviceId);
        this.deps.onDisconnect();
      }, POLL_GRACE_MS + 1000),
    );
  }

  /** 这台设备此刻是否正连着：有用当前密钥开着的长连接、正在等的长轮询，或 60 秒内轮询过 */
  online(deviceId: string): boolean {
    const key = this.deps.keyOf(deviceId);
    if (!key) return false;
    for (const c of this.streams) if (c.deviceId === deviceId && c.key === key) return true;
    for (const w of this.waiters) if (w.deviceId === deviceId && w.key === key) return true;
    const t = this.lastPoll.get(deviceId);
    return t !== undefined && this.deps.now() - t < POLL_GRACE_MS;
  }

  /** 断开某台设备的事件流，正在等的长轮询立刻返回 */
  closeDevice(deviceId: string): void {
    for (const c of [...this.streams]) if (c.deviceId === deviceId) c.close();
    for (const w of [...this.waiters]) if (w.deviceId === deviceId) w.close();
  }

  /** 断开所有连接 */
  closeAll(): void {
    for (const c of [...this.streams]) c.close();
    for (const w of [...this.waiters]) w.close();
  }

  /** 设备被取消配对：断开它的连接，忘掉它的轮询记录 */
  forget(deviceId: string): void {
    this.closeDevice(deviceId);
    this.lastPoll.delete(deviceId);
    clearTimeout(this.pollTimers.get(deviceId));
    this.pollTimers.delete(deviceId);
  }

  stop(): void {
    this.closeAll();
    for (const t of this.pollTimers.values()) clearTimeout(t);
    this.pollTimers.clear();
  }
}

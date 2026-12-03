// 遥控核心：授权、信封鉴权、钩子决策、事件续传、本机接口。全部用假的 deps，不弹框、不碰真实目录
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Audit } from "../src/control/audit";
import type { HookState } from "../src/control/hook";
import { Control, type ControlDeps } from "../src/control/index";
import { derive, newKeyPair, open, seal, type Envelope } from "../src/control/secure";
import type { Config, PairedDevice } from "../src/config";
import type { ControlEvent, SessionEvent } from "../src/types";

const T0 = 1_800_000_000_000;

function device(id: string, name = `手机${id}`): PairedDevice {
  return { id, token: `tok-${id}`, name, pairedAt: new Date(T0).toISOString() };
}

function grant(d: PairedDevice): PairedDevice {
  d.control = { pub: randomBytes(32).toString("base64url"), key: randomBytes(32).toString("base64url"), grantedAt: new Date(T0).toISOString(), scope: "approve" };
  return d;
}

function config(devices: PairedDevice[], enabled = true): Config {
  return {
    hostId: "h",
    hostName: "测试电脑",
    port: 0,
    devices,
    apiKeys: {},
    monthlyPriceUSD: {},
    plans: {},
    enabled: {},
    refreshMinutes: 10,
    contentLevel: "project",
    control: { enabled, hook: false, extraProjects: [], hiddenProjects: [] },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 带超时地等一个 Promise，超时返回 "pending" */
async function settle<T>(p: Promise<T>, ms = 100): Promise<T | "pending"> {
  return Promise.race([p, sleep(ms).then(() => "pending" as const)]);
}

interface Harness {
  c: Control;
  cfg: Config;
  t: { now: number };
  idle: { ms: number };
  saves: number[];
  confirmCalls: { name: string; host: string; code: string; scope: string }[];
  /** 每次弹框时传的 enables（总开关关着、点允许会顺带打开） */
  confirmEnables: boolean[];
  confirmWith: (r: "allow" | "deny" | "timeout") => void;
  emitSession: (e: Partial<SessionEvent> & { key: string; type: SessionEvent["type"] }) => void;
  hookCalls: string[];
  hookInstalled: { v: boolean };
  hookFail: { msg: string | null };
  audit: Audit;
}

let dir: string;
let harnesses: Harness[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tp-core-"));
  harnesses = [];
});
afterEach(() => {
  for (const h of harnesses) h.c.stop();
  rmSync(dir, { recursive: true, force: true });
});

function make(devices: PairedDevice[], enabled = true, over: Partial<ControlDeps> = {}): Harness {
  const cfg = config(devices, enabled);
  const t = { now: T0 };
  const idle = { ms: 999_999 };
  const saves: number[] = [];
  const confirmCalls: Harness["confirmCalls"] = [];
  const confirmEnables: boolean[] = [];
  let resolveConfirm: ((r: "allow" | "deny" | "timeout") => void) | null = null;
  const listeners = new Set<(e: SessionEvent) => void>();
  const hookCalls: string[] = [];
  const hookInstalled = { v: false };
  const hookFail = { msg: null as string | null };
  const audit = new Audit(join(dir, `control-${harnesses.length}.log`));
  const c = new Control({
    cfg,
    save: () => saves.push(t.now),
    hostName: cfg.hostName,
    now: () => t.now,
    idleMs: () => idle.ms,
    confirm: (name, host, code, scope, enables) => {
      confirmCalls.push({ name, host, code, scope });
      confirmEnables.push(enables);
      return new Promise((r) => (resolveConfirm = r));
    },
    onSessionEvent: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    audit,
    hook: {
      state: (): HookState => ({ installed: hookInstalled.v }),
      install: () => {
        hookCalls.push("install");
        if (hookFail.msg) return hookFail.msg;
        hookInstalled.v = true;
        return null;
      },
      uninstall: () => {
        hookCalls.push("uninstall");
        hookInstalled.v = false;
        return null;
      },
    },
    ...over,
  });
  const h: Harness = {
    c,
    cfg,
    t,
    idle,
    saves,
    confirmCalls,
    confirmEnables,
    confirmWith: (r) => {
      const f = resolveConfirm;
      resolveConfirm = null;
      f?.(r);
    },
    emitSession: (e) => {
      const full = { seq: 1, at: new Date(t.now).toISOString(), session: {} as any, ...e } as SessionEvent;
      for (const fn of listeners) fn(full);
    },
    hookCalls,
    hookInstalled,
    hookFail,
    audit,
  };
  harnesses.push(h);
  return h;
}

/** 模拟一台手机：带令牌（调用方已认出设备）+ 信封地调接口、读事件流 */
function phone(h: Harness, dev: PairedDevice) {
  const key = () => dev.control!.key;
  const call = (method: string, path: string, init: RequestInit = {}) => {
    const url = new URL(`http://192.168.1.5:47615${path}`);
    return h.c.handle(new Request(url, { method, ...init }), url, dev);
  };
  const envHeader = (path: string, opts: { key?: string; ts?: number } = {}) => {
    const env = seal(opts.key ?? key(), "req", "GET", path, {}, opts.ts ?? h.t.now);
    return Buffer.from(JSON.stringify(env)).toString("base64url");
  };
  const unseal = async <T>(r: Response | null, method: string, path: string): Promise<T> => {
    expect(r).not.toBeNull();
    expect(r!.status).toBe(200);
    return open<T>(key(), "res", method, path.split("?")[0]!, (await r!.json()) as Envelope, h.t.now);
  };
  return {
    call,
    envHeader,
    unseal,
    /** 不加密的 GET（只要令牌的接口） */
    async plainGet(path: string) {
      return call("GET", path);
    },
    async plainPost(path: string, body: unknown) {
      return call("POST", path, { body: JSON.stringify(body) });
    },
    /** 带信封的 GET，返回原始 Response */
    async rawGet(path: string, opts: { key?: string; ts?: number; header?: string; signal?: AbortSignal } = {}) {
      return call("GET", path, { headers: { "x-tp-env": opts.header ?? envHeader(path.split("?")[0]!, opts) }, signal: opts.signal });
    },
    async rawPost(path: string, body: unknown, opts: { key?: string; ts?: number; env?: Envelope } = {}) {
      const env = opts.env ?? seal(opts.key ?? key(), "req", "POST", path, body, opts.ts ?? h.t.now);
      return call("POST", path, { body: JSON.stringify(env) });
    },
    async get<T>(path: string): Promise<T> {
      return unseal<T>(await this.rawGet(path), "GET", path);
    },
    async post<T>(path: string, body: unknown): Promise<T> {
      return unseal<T>(await this.rawPost(path, body), "POST", path);
    },
    async approvals() {
      return (await this.get<{ approvals: any[] }>("/v1/control/approvals")).approvals;
    },
    async decide(id: string, decision: string) {
      return this.post<{ ok: boolean; error?: string }>(`/v1/control/approvals/${id}`, { decision });
    },
    /** 连上事件流 */
    async stream(since?: number) {
      const ac = new AbortController();
      const path = "/v1/control/events" + (since !== undefined ? `?since=${since}` : "");
      const r = await this.rawGet(path, { signal: ac.signal });
      expect(r!.status).toBe(200);
      expect(r!.headers.get("content-type")).toContain("text/event-stream");
      const k = key(); // 收回授权后 dev.control 没了，事件流还要用连上时的密钥解
      const reader = r!.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let ended = false;
      const queue: any[] = [];
      const pump = (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += dec.decode(value, { stream: true });
            let i: number;
            while ((i = buf.indexOf("\n\n")) >= 0) {
              const block = buf.slice(0, i);
              buf = buf.slice(i + 2);
              for (const line of block.split("\n")) {
                if (!line.startsWith("data: ")) continue;
                const env = JSON.parse(line.slice(6)) as Envelope;
                queue.push(open(k, "evt", "GET", "/v1/control/events", env, h.t.now));
              }
            }
          }
        } catch {}
        ended = true;
      })();
      return {
        async next(ms = 500): Promise<any> {
          const until = Date.now() + ms;
          while (queue.length === 0 && !ended && Date.now() < until) await sleep(5);
          return queue.shift() ?? null;
        },
        queue,
        get ended() {
          return ended;
        },
        async close() {
          ac.abort();
          try {
            await reader.cancel();
          } catch {}
          await pump;
        },
        pump,
      };
    },
  };
}

const BASH = { session_id: "s1", cwd: "/Users/x/proj", tool_name: "Bash", tool_input: { command: "ls -la" } };

function hookCall(h: Harness, input: unknown, signal?: AbortSignal) {
  const url = new URL("http://127.0.0.1:47615/local/hook/permission");
  const body = typeof input === "string" ? input : JSON.stringify(input);
  return h.c.handleLocal(new Request(url, { method: "POST", body, signal }), url).then(async (r) => {
    expect(r).not.toBeNull();
    expect(r!.status).toBe(200);
    return r!.json();
  });
}

function local(h: Harness, path: string, body: unknown) {
  const url = new URL(`http://127.0.0.1:47615${path}`);
  return h.c.handleLocal(new Request(url, { method: "POST", body: JSON.stringify(body) }), url);
}

// ───────── 授权 ─────────

describe("授权", () => {
  test("总开关没开也照常弹框，框里说明点允许会打开遥控；允许 → 开关打开、设备获准，审计先 enable 再 enroll", async () => {
    const d = device("a");
    const h = make([d], false);
    const p = phone(h, d);
    const r = await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub, scope: "full" });
    expect(r!.status).toBe(200);
    const { id } = await r!.json();
    await sleep(0);
    expect(h.confirmEnables).toEqual([true]);
    expect(h.c.panelState().enrolling).toBe("手机a");
    // 还没点之前开关仍关着
    expect(h.cfg.control.enabled).toBe(false);
    h.confirmWith("allow");
    await sleep(0);
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "allow" });
    expect(h.cfg.control.enabled).toBe(true);
    expect(h.cfg.devices[0]!.control?.scope).toBe("full");
    expect(h.audit.recent().map((l) => l.action)).toEqual(["enroll", "enable"]);
    // 不自动装钩子
    expect(h.hookCalls).toEqual([]);
    expect(h.cfg.control.hook).toBe(false);
    expect(h.c.panelState().enrolling).toBeNull();
    // 获准后能连事件、status 报开关已开
    expect(await (await p.plainGet("/v1/control"))!.json()).toMatchObject({ enabled: true, granted: true });
    expect(await p.approvals()).toEqual([]);
  });

  test("开关开着时申请，框里不提打开遥控", async () => {
    const d = device("a");
    const h = make([d]);
    await phone(h, d).plainPost("/v1/control/enroll", { pub: newKeyPair().pub });
    await sleep(0);
    expect(h.confirmEnables).toEqual([false]);
    h.confirmWith("timeout");
  });

  for (const r of ["deny", "timeout"] as const) {
    test(`总开关没开时申请，${r} → 开关仍关、没授权、没写审计，照样冷却`, async () => {
      const d = device("a");
      const h = make([d], false);
      const p = phone(h, d);
      const { id } = await (await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.json();
      h.confirmWith(r);
      await sleep(0);
      expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: r });
      expect(h.cfg.control.enabled).toBe(false);
      expect(h.cfg.devices[0]!.control).toBeUndefined();
      expect(h.audit.recent()).toEqual([]);
      expect(h.saves).toHaveLength(0);
      expect((await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(429);
    });
  }

  test("总开关没开时申请，确认框抛错 → 当超时，开关仍关", async () => {
    const d = device("a");
    const h = make([d], false, { confirm: async () => { throw new Error("弹不出来"); } });
    const p = phone(h, d);
    const { id } = await (await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.json();
    await sleep(0);
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "timeout" });
    expect(h.cfg.control.enabled).toBe(false);
    expect(h.cfg.devices[0]!.control).toBeUndefined();
  });

  test("总开关没开时申请，保存授权出错 → 不授权，顺带打开的开关也关回去", async () => {
    const d = device("a");
    let calls = 0;
    const h = make([d], false, {
      save: () => {
        // 第一次是打开开关，第二次是写授权
        if (++calls === 2) throw new Error("磁盘满了");
      },
    });
    const p = phone(h, d);
    const { id } = await (await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.json();
    h.confirmWith("allow");
    await sleep(0);
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "timeout" });
    expect(h.cfg.control.enabled).toBe(false);
    expect(h.cfg.devices[0]!.control).toBeUndefined();
  });

  test("总开关没开时也只能有一个申请在确认", async () => {
    const a = device("a");
    const b = device("b");
    const h = make([a, b], false);
    expect((await phone(h, a).plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(200);
    expect((await phone(h, b).plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(429);
    h.confirmWith("timeout");
  });

  test("pub 不是 32 字节 → 400", async () => {
    const d = device("a");
    const h = make([d]);
    const r = await phone(h, d).plainPost("/v1/control/enroll", { pub: "abc" });
    expect(r!.status).toBe(400);
    const r2 = await phone(h, d).plainPost("/v1/control/enroll", {});
    expect(r2!.status).toBe(400);
  });

  test("开了 → enroll 回小助手公钥；confirm 收到的核对码等于手机自己 derive 出来的", async () => {
    const d = device("a", "小明的 iPhone");
    const h = make([d]);
    const kp = newKeyPair();
    const r = await phone(h, d).plainPost("/v1/control/enroll", { pub: kp.pub });
    expect(r!.status).toBe(200);
    const { id, pub } = await r!.json();
    expect(typeof id).toBe("string");
    expect(Buffer.from(pub, "base64url")).toHaveLength(32);
    await sleep(0);
    const mine = derive(kp.priv, pub, kp.pub, pub);
    expect(h.confirmCalls).toEqual([{ name: "小明的 iPhone", host: "测试电脑", code: mine.code, scope: "approve" }]);
    h.confirmWith("timeout");
  });

  test("confirm 允许 → 轮询得到 allow，配置里这台设备有 control，save 被调过", async () => {
    const d = device("a");
    const h = make([d]);
    const p = phone(h, d);
    const kp = newKeyPair();
    const { id, pub } = await (await p.plainPost("/v1/control/enroll", { pub: kp.pub }))!.json();
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "pending" });
    h.confirmWith("allow");
    await sleep(0);
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "allow" });
    const mine = derive(kp.priv, pub, kp.pub, pub);
    expect(h.cfg.devices[0]!.control?.pub).toBe(kp.pub);
    expect(h.cfg.devices[0]!.control?.key).toBe(mine.key);
    expect(h.saves.length).toBeGreaterThan(0);
    expect(h.audit.recent()[0]).toMatchObject({ action: "enroll", device: "a" });
    // 拿到授权后能用自己派生的密钥调信封接口
    expect(await p.approvals()).toEqual([]);
    const st = await (await p.plainGet("/v1/control"))!.json();
    expect(st).toMatchObject({ enabled: true, granted: true, hook: false });
    expect(typeof st.claude.installed).toBe("boolean");
  });

  test("confirm 拒绝 → deny，配置没变；60 秒内再申请是 429", async () => {
    const d = device("a");
    const h = make([d]);
    const p = phone(h, d);
    const { id } = await (await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.json();
    h.confirmWith("deny");
    await sleep(0);
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "deny" });
    expect(h.cfg.devices[0]!.control).toBeUndefined();
    expect(h.saves).toHaveLength(0);
    h.t.now += 30_000;
    expect((await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(429);
    h.t.now += 31_000;
    expect((await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(200);
    h.confirmWith("timeout");
  });

  test("等确认期间总开关被关了 → 点了允许也不授权", async () => {
    const d = device("a");
    const h = make([d]);
    const p = phone(h, d);
    const { id } = await (await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.json();
    await local(h, "/local/control/enable", { on: false });
    h.confirmWith("allow");
    await sleep(0);
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "timeout" });
    expect(h.cfg.devices[0]!.control).toBeUndefined();
  });

  test("confirm 超时也冷却 60 秒", async () => {
    const d = device("a");
    const h = make([d]);
    const p = phone(h, d);
    const { id } = await (await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.json();
    h.confirmWith("timeout");
    await sleep(0);
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "timeout" });
    h.t.now += 59_000;
    expect((await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(429);
    expect(h.confirmCalls).toHaveLength(1);
    h.t.now += 2_000;
    expect((await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(200);
    h.confirmWith("timeout");
  });

  test("重新申请成功 → 新密钥能用，旧密钥 401，旧连接断开", async () => {
    const d = grant(device("a"));
    const oldKey = d.control!.key;
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const kp = newKeyPair();
    const { pub } = await (await p.plainPost("/v1/control/enroll", { pub: kp.pub }))!.json();
    h.confirmWith("allow");
    await sleep(0);
    await s.pump;
    expect(s.ended).toBe(true);
    expect(d.control!.key).toBe(derive(kp.priv, pub, kp.pub, pub).key);
    expect(await p.approvals()).toEqual([]);
    expect((await p.rawGet("/v1/control/approvals", { key: oldKey }))!.status).toBe(401);
  });

  test("配置里找不到这台设备 → 403", async () => {
    const h = make([device("a")]);
    const ghost = grant(device("ghost"));
    const p = phone(h, ghost);
    expect((await p.plainGet("/v1/control"))!.status).toBe(403);
    expect((await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(403);
    expect((await p.rawGet("/v1/control/approvals"))!.status).toBe(403);
    expect(h.confirmCalls).toHaveLength(0);
  });

  test("同一时间只弹一个框：第二个申请是 429", async () => {
    const a = device("a");
    const b = device("b");
    const h = make([a, b]);
    expect((await phone(h, a).plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(200);
    const r = await phone(h, b).plainPost("/v1/control/enroll", { pub: newKeyPair().pub });
    expect(r!.status).toBe(429);
    expect((await r!.json()).error).toBeTruthy();
    h.confirmWith("timeout");
    await sleep(0);
    expect((await phone(h, b).plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(200);
    h.confirmWith("timeout");
  });

  test("别的设备查这个申请 id 是 404", async () => {
    const a = device("a");
    const b = device("b");
    const h = make([a, b]);
    const { id } = await (await phone(h, a).plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.json();
    expect((await phone(h, b).plainGet(`/v1/control/enroll/${id}`))!.status).toBe(404);
    expect((await phone(h, a).plainGet(`/v1/control/enroll/nope`))!.status).toBe(404);
    h.confirmWith("timeout");
  });

  test("不归它管的路径返回 null", async () => {
    const d = device("a");
    const h = make([d]);
    expect(await phone(h, d).plainGet("/v1/hello")).toBeNull();
    const url = new URL("http://127.0.0.1/local/state");
    expect(await h.c.handleLocal(new Request(url), url)).toBeNull();
  });
});

// ───────── 鉴权 ─────────

describe("鉴权", () => {
  test("没获准的设备调 approvals 是 403", async () => {
    const d = device("a");
    const h = make([d]);
    const r = await phone(h, d).call("GET", "/v1/control/approvals", {
      headers: { "x-tp-env": Buffer.from(JSON.stringify(seal(randomBytes(32).toString("base64url"), "req", "GET", "/v1/control/approvals", {}, T0))).toString("base64url") },
    });
    expect(r!.status).toBe(403);
  });

  test("信封用错密钥 → 401", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const r = await phone(h, d).rawGet("/v1/control/approvals", { key: randomBytes(32).toString("base64url") });
    expect(r!.status).toBe(401);
    expect(typeof (await r!.json()).error).toBe("string");
  });

  test("没带信封或信封是乱码 → 401", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    expect((await phone(h, d).call("GET", "/v1/control/approvals"))!.status).toBe(401);
    expect((await phone(h, d).rawGet("/v1/control/approvals", { header: "!!!" }))!.status).toBe(401);
    expect((await phone(h, d).call("POST", "/v1/control/approvals/x", { body: "not json" }))!.status).toBe(401);
  });

  test("同一个信封发两次 → 第二次 401", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const header = p.envHeader("/v1/control/approvals");
    expect((await p.rawGet("/v1/control/approvals", { header }))!.status).toBe(200);
    expect((await p.rawGet("/v1/control/approvals", { header }))!.status).toBe(401);
  });

  test("时间差 3 分钟 → 401", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const r = await phone(h, d).rawGet("/v1/control/approvals", { ts: T0 - 180_000 });
    expect(r!.status).toBe(401);
  });

  test("时间戳偏未来的信封不能重放", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const header = p.envHeader("/v1/control/approvals", { ts: T0 + 119_000 });
    expect((await p.rawGet("/v1/control/approvals", { header }))!.status).toBe(200);
    expect((await p.rawGet("/v1/control/approvals", { header }))!.status).toBe(401);
    h.t.now += 126_000; // 信封还在时间窗里
    expect((await p.rawGet("/v1/control/approvals", { header }))!.status).toBe(401);
  });

  test("回复能用同一把密钥按 res 方向解开", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const r = await phone(h, d).rawGet("/v1/control/approvals");
    const env = (await r!.json()) as Envelope;
    expect(open(d.control!.key, "res", "GET", "/v1/control/approvals", env, T0)).toEqual({ approvals: [] });
    expect(() => open(d.control!.key, "req", "GET", "/v1/control/approvals", env, T0)).toThrow();
  });
});

// ───────── 钩子决策 ─────────

describe("钩子决策", () => {
  test("总开关没开 → none", async () => {
    const d = grant(device("a"));
    const h = make([d], false);
    expect(await hookCall(h, BASH)).toEqual({ decision: "none" });
  });

  test("没有设备在线 → none，并且没有登记任何待批准", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    expect(await hookCall(h, BASH)).toEqual({ decision: "none" });
    expect(h.c.approvals.list()).toEqual([]);
  });

  test("有设备在线 → add；手机同意 → 钩子得到 allow，事件流收到 remove/allowed，日志多一条 allow", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const hp = hookCall(h, BASH);
    const add = await s.next();
    expect(add).toMatchObject({ type: "approval", op: "add", approval: { tool: "Bash", detail: "ls -la", source: "hook", project: "proj" } });
    expect(add.seq).toBeGreaterThan(0);
    expect((await p.approvals()).map((a) => a.id)).toEqual([add.approval.id]);
    expect(await p.decide(add.approval.id, "allow")).toEqual({ ok: true });
    expect(await hp).toEqual({ decision: "allow" });
    expect(await s.next()).toMatchObject({ type: "approval", op: "remove", id: add.approval.id, reason: "allowed" });
    expect(h.audit.recent()[0]).toMatchObject({ action: "allow", device: "a", tool: "Bash", session: "claude:s1" });
    await s.close();
  });

  test("手机拒绝 → 钩子得到 deny 和那句 message", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const hp = hookCall(h, BASH);
    const add = await s.next();
    expect(await p.decide(add.approval.id, "deny")).toEqual({ ok: true });
    expect(await hp).toEqual({ decision: "deny", message: "用户在手机上拒绝了" });
    expect(h.audit.recent()[0]).toMatchObject({ action: "deny" });
    await s.close();
  });

  test("allowSession → 钩子得到 allow", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const hp = hookCall(h, BASH);
    const add = await s.next();
    expect(await p.decide(add.approval.id, "allowSession")).toEqual({ ok: true });
    expect(await hp).toEqual({ decision: "allow" });
    await s.close();
  });

  test("决定不认识 → ok:false，待批准还在", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const hp = hookCall(h, BASH);
    const add = await s.next();
    const r = await p.decide(add.approval.id, "yes");
    expect(r.ok).toBe(false);
    expect(h.c.approvals.list()).toHaveLength(1);
    await s.close();
    expect(await hp).toEqual({ decision: "none" });
  });

  test("idleMs 返回 5000 → quiet；返回 60000 → 没有 quiet", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    h.idle.ms = 5000;
    const h1 = hookCall(h, BASH);
    const a1 = await s.next();
    expect(a1.approval.quiet).toBe(true);
    h.idle.ms = 60_000;
    const h2 = hookCall(h, { ...BASH, session_id: "s2" });
    const a2 = await s.next();
    expect("quiet" in a2.approval).toBe(false);
    await p.decide(a1.approval.id, "deny");
    await p.decide(a2.approval.id, "deny");
    await Promise.all([h1, h2]);
    await s.close();
  });

  test("等待中同会话的 resolved 不撤（可能是上一条刚处理完）；done 才撤 → 钩子得到 none，事件流收到 remove/elsewhere", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const s = await phone(h, d).stream();
    const hp = hookCall(h, BASH);
    const add = await s.next();
    h.emitSession({ key: "claude:other", type: "done" });
    h.emitSession({ key: "claude:s1", type: "progress" });
    h.emitSession({ key: "claude:s1", type: "resolved" });
    expect(await settle(hp, 30)).toBe("pending");
    expect(h.c.approvals.list().map((a) => a.id)).toEqual([add.approval.id]);
    h.emitSession({ key: "claude:s1", type: "done" });
    expect(await hp).toEqual({ decision: "none" });
    expect(await s.next()).toMatchObject({ op: "remove", id: add.approval.id, reason: "elsewhere" });
    await s.close();
  });

  test("等待中 abort 请求 → 待批准被撤掉", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const s = await phone(h, d).stream();
    const ac = new AbortController();
    const hp = hookCall(h, BASH, ac.signal).catch(() => null);
    const add = await s.next();
    ac.abort();
    expect(await s.next()).toMatchObject({ op: "remove", id: add.approval.id, reason: "elsewhere" });
    expect(h.c.approvals.list()).toEqual([]);
    await hp;
    await s.close();
  });

  /** 假的日志监视：记下每次调用的参数，停止函数被调过几次 */
  function fakeWatch() {
    const calls: { opts: Parameters<NonNullable<ControlDeps["watchTool"]>>[0]; stopped: number }[] = [];
    const watchTool: NonNullable<ControlDeps["watchTool"]> = (opts) => {
      const c = { opts, stopped: 0 };
      calls.push(c);
      return () => c.stopped++;
    };
    return { calls, watchTool };
  }

  test("带 transcript_path 的钩子：日志里出了结果（终端先处理了）→ 钩子得到 none，事件流收到 remove/elsewhere", async () => {
    const d = grant(device("a"));
    const w = fakeWatch();
    const h = make([d], true, { watchTool: w.watchTool });
    const s = await phone(h, d).stream();
    const hp = hookCall(h, { ...BASH, transcript_path: "/tmp/x/s1.jsonl" });
    const add = await s.next();
    expect(w.calls).toHaveLength(1);
    expect(w.calls[0]!.opts).toMatchObject({ transcriptPath: "/tmp/x/s1.jsonl", toolName: "Bash", toolInput: { command: "ls -la" } });
    expect(await settle(hp, 30)).toBe("pending");
    w.calls[0]!.opts.onResolved();
    expect(await hp).toEqual({ decision: "none" });
    expect(await s.next()).toMatchObject({ type: "approval", op: "remove", id: add.approval.id, reason: "elsewhere" });
    expect(w.calls[0]!.stopped).toBeGreaterThan(0);
    await s.close();
  });

  test("带 transcript_path 的钩子因手机同意而结束 → 监视被停掉", async () => {
    const d = grant(device("a"));
    const w = fakeWatch();
    const h = make([d], true, { watchTool: w.watchTool });
    const p = phone(h, d);
    const s = await p.stream();
    const hp = hookCall(h, { ...BASH, transcript_path: "/tmp/x/s1.jsonl" });
    const add = await s.next();
    expect(w.calls[0]!.stopped).toBe(0);
    await p.decide(add.approval.id, "allow");
    expect(await hp).toEqual({ decision: "allow" });
    expect(w.calls[0]!.stopped).toBe(1);
    // 停了之后迟到的回调不影响任何东西
    w.calls[0]!.opts.onResolved();
    await s.close();
  });

  test("没有 transcript_path → 不启动监视；监视本身抛错 → 照常等手机", async () => {
    const d = grant(device("a"));
    const w = fakeWatch();
    const h = make([d], true, { watchTool: w.watchTool });
    const p = phone(h, d);
    const s = await p.stream();
    const h1 = hookCall(h, BASH);
    const a1 = await s.next();
    expect(w.calls).toHaveLength(0);
    await p.decide(a1.approval.id, "deny");
    expect(await h1).toMatchObject({ decision: "deny" });
    await s.close();

    const h2 = make([grant(device("b"))], true, {
      watchTool: () => {
        throw new Error("炸了");
      },
    });
    const p2 = phone(h2, h2.cfg.devices[0]!);
    const s2 = await p2.stream();
    const hp = hookCall(h2, { ...BASH, transcript_path: "/tmp/x/s1.jsonl" });
    const a2 = await s2.next();
    expect(a2).toMatchObject({ op: "add" });
    await p2.decide(a2.approval.id, "allow");
    expect(await hp).toEqual({ decision: "allow" });
    await s2.close();
  });

  test("等待中唯一在线的手机断开事件流 → 钩子很快得到 none", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const s = await phone(h, d).stream();
    const hp = hookCall(h, BASH);
    await s.next();
    await s.close();
    expect(await settle(hp, 200)).toEqual({ decision: "none" });
    expect(h.c.approvals.list()).toEqual([]);
  });

  test("还有别的手机在线时一台断开不放手", async () => {
    const a = grant(device("a"));
    const b = grant(device("b"));
    const h = make([a, b]);
    const sa = await phone(h, a).stream();
    const sb = await phone(h, b).stream();
    const hp = hookCall(h, BASH);
    const add = await sb.next();
    await sa.close();
    expect(await settle(hp, 50)).toBe("pending");
    await phone(h, b).decide(add.approval.id, "allow");
    expect(await hp).toEqual({ decision: "allow" });
    await sb.close();
  });

  test("两台手机几乎同时处理 → 一个 ok:true 一个 ok:false，钩子只得到第一个的结果", async () => {
    const a = grant(device("a"));
    const b = grant(device("b"));
    const h = make([a, b]);
    const s = await phone(h, a).stream();
    const hp = hookCall(h, BASH);
    const add = await s.next();
    const [ra, rb] = await Promise.all([phone(h, a).decide(add.approval.id, "allow"), phone(h, b).decide(add.approval.id, "deny")]);
    expect(ra).toEqual({ ok: true });
    expect(rb).toEqual({ ok: false, error: "已经处理过了" });
    expect(await hp).toEqual({ decision: "allow" });
    await s.close();
  });

  test("输入是乱七八糟的东西 → none，不抛", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const s = await phone(h, d).stream();
    expect(await hookCall(h, "{{{not json")).toEqual({ decision: "none" });
    expect(await hookCall(h, [1, 2, 3])).toEqual({ decision: "none" });
    expect(await hookCall(h, { tool_name: "Bash" })).toEqual({ decision: "none" });
    expect(h.c.approvals.list()).toEqual([]);
    await s.close();
  });

  test("轮询过的手机 60 秒内算在线，过了不算", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    await p.get("/v1/control/events/poll");
    h.t.now += 59_000;
    const hp = hookCall(h, BASH);
    expect(await settle(hp, 30)).toBe("pending");
    expect(h.c.panelState().devices[0]).toMatchObject({ granted: true, online: true });
    h.c.approvals.releaseHooks();
    await hp;
    h.t.now += 2_000;
    expect(await hookCall(h, BASH)).toEqual({ decision: "none" });
    expect(h.c.panelState().devices[0]!.online).toBe(false);
  });
});

// ───────── 事件 ─────────

describe("事件", () => {
  test("since 续传：断开期间发生的 add 重连后补发", async () => {
    const a = grant(device("a"));
    const b = grant(device("b"));
    const h = make([a, b]);
    const sb = await phone(h, b).stream(); // b 一直在线，保证钩子会登记
    const s1 = await phone(h, a).stream();
    const h1 = hookCall(h, BASH);
    const first = await s1.next();
    await s1.close();
    const h2 = hookCall(h, { ...BASH, session_id: "s2" });
    await sb.next();
    await sb.next();
    const s2 = await phone(h, a).stream(first.seq);
    const missed = await s2.next();
    expect(missed).toMatchObject({ op: "add", approval: { sessionKey: "claude:s2" } });
    expect(missed.seq).toBeGreaterThan(first.seq);
    h.c.approvals.releaseHooks();
    await Promise.all([h1, h2]);
    await s2.close();
    await sb.close();
  });

  test("since 太老 → 收到 resync", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    for (let i = 0; i < 510; i++) {
      const { approval } = h.c.approvals.add({ sessionKey: `k${i}`, source: "hook", tool: "Bash", kind: "shell", title: "t", detail: "", canAllowForSession: false });
      h.c.approvals.withdraw(approval.id, "withdrawn");
    }
    // 序号从启动时刻的毫秒数起
    const s = await phone(h, d).stream(T0 + 1);
    expect(await s.next()).toEqual({ type: "resync", seq: T0 + 1020 });
    await s.close();
    const s2 = await phone(h, d).stream(T0 + 15);
    expect(await s2.next()).toEqual({ type: "resync", seq: T0 + 1020 });
    await s2.close();
    // 不太老的照常补发
    const s3 = await phone(h, d).stream(T0 + 1018);
    expect((await s3.next()).seq).toBe(T0 + 1019);
    expect((await s3.next()).seq).toBe(T0 + 1020);
    await s3.close();
  });

  test("poll 在有事件时立刻返回，没事件时等到 wait 再返回空", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    // 序号从启动时刻的毫秒数起
    const S = T0;
    expect(await p.get("/v1/control/events/poll")).toEqual({ seq: S, events: [] });
    const t0 = Date.now();
    expect(await p.get(`/v1/control/events/poll?since=${S}&wait=0.2`)).toEqual({ seq: S, events: [] });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(150);

    const waiting = p.get<{ seq: number; events: ControlEvent[] }>(`/v1/control/events/poll?since=${S}&wait=5`);
    await sleep(10);
    const hp = hookCall(h, BASH);
    const t1 = Date.now();
    const r = await waiting;
    expect(Date.now() - t1).toBeLessThan(1000);
    expect(r.seq).toBe(S + 1);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ seq: S + 1, op: "add" });
    // 有事件时立刻返回
    const again = await p.get<{ seq: number; events: ControlEvent[] }>(`/v1/control/events/poll?since=${S}&wait=5`);
    expect(again.events).toHaveLength(1);
    expect(await p.get(`/v1/control/events/poll?since=${S + 50}`)).toEqual({ type: "resync", seq: S + 1 });
    h.c.approvals.releaseHooks();
    await hp;
  });
});

// ───────── 本机接口 ─────────

describe("本机接口", () => {
  test("revoke 一台在线设备 → 它的事件流结束，再调 approvals 是 403；另一台设备仍能处理同一条待批准", async () => {
    const a = grant(device("a"));
    const b = grant(device("b"));
    const h = make([a, b]);
    const sa = await phone(h, a).stream();
    const sb = await phone(h, b).stream();
    const hp = hookCall(h, BASH);
    const add = await sa.next();
    await sb.next();
    const r = await local(h, "/local/control/revoke", { id: "a" });
    expect(r!.status).toBe(200);
    expect((await r!.json()).devices.find((x: any) => x.id === "a")).toMatchObject({ granted: false, online: false });
    expect(await sa.next()).toEqual(expect.objectContaining({ type: "control", enabled: true, granted: false }));
    await sa.pump;
    expect(sa.ended).toBe(true);
    expect(h.cfg.devices[0]!.control).toBeUndefined();
    expect(h.saves.length).toBeGreaterThan(0);
    const keyA = randomBytes(32).toString("base64url");
    const r403 = await phone(h, a).call("GET", "/v1/control/approvals", {
      headers: { "x-tp-env": Buffer.from(JSON.stringify(seal(keyA, "req", "GET", "/v1/control/approvals", {}, T0))).toString("base64url") },
    });
    expect(r403!.status).toBe(403);
    expect(await settle(hp, 30)).toBe("pending");
    expect(await phone(h, b).decide(add.approval.id, "allow")).toEqual({ ok: true });
    expect(await hp).toEqual({ decision: "allow" });
    expect(h.audit.recent().map((l) => l.action)).toContain("revoke");
    await sb.close();
  });

  test("设备从配置里被删掉 → 它的流收不到新的待批准并且已结束；长轮询回 403", async () => {
    const a = grant(device("a"));
    const b = grant(device("b"));
    const h = make([a, b]);
    const sa = await phone(h, a).stream();
    const sb = await phone(h, b).stream();
    const pollB = phone(h, b).rawGet(`/v1/control/events/poll?since=${T0}&wait=5`); // 序号从启动时刻起
    await sleep(10);
    h.cfg.devices.splice(1, 1); // 取消配对只动配置，Control 不知道
    const hp = hookCall(h, BASH);
    expect(await sa.next()).toMatchObject({ op: "add" });
    await sb.pump;
    expect(sb.ended).toBe(true);
    expect(sb.queue).toEqual([]);
    expect((await pollB)!.status).toBe(403);
    expect(h.c.panelState().devices.map((d) => d.id)).toEqual(["a"]);
    h.c.approvals.releaseHooks();
    await hp;
    await sa.close();
  });

  test("forget → 断开这台的事件流；它是唯一在线的就放手", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const s = await phone(h, d).stream();
    const hp = hookCall(h, BASH);
    await s.next();
    h.cfg.devices.splice(0, 1);
    h.c.forget("a");
    await s.pump;
    expect(s.ended).toBe(true);
    expect(await settle(hp, 200)).toEqual({ decision: "none" });
  });

  test("revoke 不存在的设备 → 404", async () => {
    const h = make([device("a")]);
    expect((await local(h, "/local/control/revoke", { id: "zzz" }))!.status).toBe(404);
  });

  test("关总开关 → hook.uninstall 被调，等待中的钩子得到 none，事件流断开", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    h.hookInstalled.v = true;
    h.cfg.control.hook = true;
    const s = await phone(h, d).stream();
    const hp = hookCall(h, BASH);
    await s.next();
    const r = await local(h, "/local/control/enable", { on: false });
    expect(r!.status).toBe(200);
    const st = await r!.json();
    expect(st.enabled).toBe(false);
    expect(st.hook).toEqual({ installed: false, on: false });
    expect(h.hookCalls).toContain("uninstall");
    expect(h.cfg.control).toMatchObject({ enabled: false, hook: false });
    expect(await hp).toEqual({ decision: "none" });
    await s.pump;
    expect(s.queue.some((e) => e.type === "control" && e.enabled === false && e.granted === true)).toBe(true);
    expect(h.audit.recent().map((l) => l.action)).toContain("disable");
    // 再打开
    const r2 = await local(h, "/local/control/enable", { on: true });
    expect((await r2!.json()).enabled).toBe(true);
    expect(h.cfg.control.enabled).toBe(true);
  });

  test("enable 的参数不对 → 400", async () => {
    const h = make([], false);
    expect((await local(h, "/local/control/enable", { on: "yes" }))!.status).toBe(400);
    expect(h.cfg.control.enabled).toBe(false);
  });

  test("总开关没开时装钩子 → 400", async () => {
    const h = make([], false);
    const r = await local(h, "/local/control/hook", { on: true });
    expect(r!.status).toBe(400);
    expect(h.hookCalls).toEqual([]);
  });

  test("装钩子成功 / 失败把报错原样带回 / 卸钩子", async () => {
    const h = make([]);
    const ok = await local(h, "/local/control/hook", { on: true });
    expect(ok!.status).toBe(200);
    expect((await ok!.json()).hook).toEqual({ installed: true, on: true });
    expect(h.cfg.control.hook).toBe(true);
    await local(h, "/local/control/hook", { on: false });
    expect(h.cfg.control.hook).toBe(false);
    h.hookFail.msg = "settings.json 不是合法的 JSON";
    const bad = await local(h, "/local/control/hook", { on: true });
    expect(bad!.status).toBe(500);
    expect((await bad!.json()).error).toBe("settings.json 不是合法的 JSON");
    expect(h.cfg.control.hook).toBe(false);
  });

  test("panelState 列出设备和日志", async () => {
    const a = grant(device("a", "甲"));
    const h = make([a, device("b", "乙")]);
    const st = h.c.panelState();
    expect(st.enabled).toBe(true);
    expect(st.devices).toEqual([
      { id: "a", name: "甲", granted: true, online: false, scope: "approve" },
      { id: "b", name: "乙", granted: false, online: false, scope: null },
    ]);
    expect(st.log).toEqual([]);
    expect(st.enrolling).toBeNull();
    expect(st.tools.claude).toEqual({ installed: expect.any(Boolean) });
  });

  test("panelState.tools 来自 bins，不带路径；bins 抛错按没装算", async () => {
    const h = make([device("a")], true, {
      bins: (t) => {
        if (t === "codex") throw new Error("坏了");
        return { installed: true, path: "/Users/me/.local/bin/claude", version: "2.1.0" };
      },
    });
    expect(h.c.panelState().tools).toEqual({ claude: { installed: true, version: "2.1.0" }, codex: { installed: false }, antigravity: { installed: true, version: "2.1.0" }, grok: { installed: true, version: "2.1.0" }, cursor: { installed: true, version: "2.1.0" } });
  });

  test("panelState.enrolling：申请等确认时是手机名字，点完就没了", async () => {
    const d = device("a", "小明的 iPhone");
    const h = make([d]);
    await phone(h, d).plainPost("/v1/control/enroll", { pub: newKeyPair().pub });
    expect(h.c.panelState().enrolling).toBe("小明的 iPhone");
    h.confirmWith("deny");
    await sleep(0);
    expect(h.c.panelState().enrolling).toBeNull();
  });
});

// ───────── 最终审阅的修复 ─────────

describe("事件序号跨重启", () => {
  test("小助手重启后（新的 EventHub，now 更大）用旧 since 续传 → resync，不会漏掉新纪元的事件", async () => {
    const d = grant(device("a"));
    const h1 = make([d]);
    const p1 = phone(h1, d);
    const s1 = await p1.stream();
    for (let i = 0; i < 2; i++) {
      const { approval } = h1.c.approvals.add({ sessionKey: `k${i}`, source: "hook", tool: "Bash", kind: "shell", title: "t", detail: "", canAllowForSession: false });
      h1.c.approvals.withdraw(approval.id, "withdrawn");
    }
    await s1.next();
    await s1.next();
    await s1.next();
    const last = await s1.next();
    await s1.close();
    const K = last.seq as number;

    // "重启"：新的 Control，时钟往前走了
    const d2 = grant(device("a"));
    const h2b = make([d2], true, { now: () => T0 + 60_000 });
    // 环为空时也要 resync
    const empty = await phone(h2b, d2).stream(K);
    expect(await empty.next()).toMatchObject({ type: "resync" });
    await empty.close();
    for (let i = 0; i < 6; i++) {
      const { approval } = h2b.c.approvals.add({ sessionKey: `n${i}`, source: "hook", tool: "Bash", kind: "shell", title: "t", detail: "", canAllowForSession: false });
      h2b.c.approvals.withdraw(approval.id, "withdrawn");
    }
    const s2 = await phone(h2b, d2).stream(K);
    expect(await s2.next()).toMatchObject({ type: "resync" });
    await s2.close();
    expect(await phone(h2b, d2).get(`/v1/control/events/poll?since=${K}`)).toMatchObject({ type: "resync" });
  });
});

describe("重复的钩子请求", () => {
  test("两个相同的钩子请求并发 → 手机只收到一条 add；同意后两个都得到 allow", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const h1 = hookCall(h, BASH);
    const h2 = hookCall(h, { ...BASH, tool_input: { command: "ls -la" } });
    const add = await s.next();
    expect(add).toMatchObject({ op: "add" });
    expect(await s.next(100)).toBeNull();
    expect(h.c.approvals.list()).toHaveLength(1);
    expect(await p.decide(add.approval.id, "allow")).toEqual({ ok: true });
    expect(await h1).toEqual({ decision: "allow" });
    expect(await h2).toEqual({ decision: "allow" });
    await s.close();
  });

  test("tool_input 键的顺序不同也算同一个；不同会话、不同参数各算各的", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const s = await phone(h, d).stream();
    const input = { session_id: "s1", tool_name: "Edit", tool_input: { file_path: "/a", old_string: "x", new_string: "y" } };
    const h1 = hookCall(h, input);
    const h2 = hookCall(h, { ...input, tool_input: { new_string: "y", old_string: "x", file_path: "/a" } });
    const h3 = hookCall(h, { ...input, session_id: "s2" });
    const h4 = hookCall(h, { ...input, tool_input: { file_path: "/b", old_string: "x", new_string: "y" } });
    await s.next();
    await s.next();
    await s.next();
    expect(await s.next(100)).toBeNull();
    expect(h.c.approvals.list()).toHaveLength(3);
    h.c.approvals.releaseHooks();
    expect(await Promise.all([h1, h2, h3, h4])).toEqual(Array(4).fill({ decision: "none" }));
    await s.close();
  });

  test("一个被 abort 不影响另一个；最后一个也走了才撤掉", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const h1 = hookCall(h, BASH, ac1.signal).catch(() => null);
    const h2 = hookCall(h, BASH, ac2.signal).catch(() => null);
    const add = await s.next();
    ac1.abort();
    expect(await s.next(100)).toBeNull();
    expect(h.c.approvals.list().map((a) => a.id)).toEqual([add.approval.id]);
    ac2.abort();
    expect(await s.next()).toMatchObject({ op: "remove", id: add.approval.id, reason: "elsewhere" });
    expect(h.c.approvals.list()).toEqual([]);
    await Promise.all([h1, h2]);
    await s.close();
  });

  test("上一条已经处理完，再来一个相同的 → 重新登记，不沿用上一条的同意", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const h1 = hookCall(h, BASH);
    const a1 = await s.next();
    await p.decide(a1.approval.id, "allow");
    expect(await h1).toEqual({ decision: "allow" });
    await s.next(); // remove
    const h2 = hookCall(h, BASH);
    const a2 = await s.next();
    expect(a2).toMatchObject({ op: "add" });
    expect(a2.approval.id).not.toBe(a1.approval.id);
    expect(await settle(h2, 30)).toBe("pending");
    await p.decide(a2.approval.id, "deny");
    expect(await h2).toMatchObject({ decision: "deny" });
    await s.close();
  });
});

describe("选择类工具不进手机", () => {
  for (const tool of ["AskUserQuestion", "ExitPlanMode"]) {
    test(`${tool} → none，手机没收到 add`, async () => {
      const d = grant(device("a"));
      const h = make([d]);
      const s = await phone(h, d).stream();
      expect(await hookCall(h, { session_id: "s1", tool_name: tool, tool_input: { questions: [] } })).toEqual({ decision: "none" });
      expect(h.c.approvals.list()).toEqual([]);
      expect(await s.next(50)).toBeNull();
      await s.close();
    });
  }
});

describe("托管会话不走钩子", () => {
  test("托管会话的 session_id 打到 /local/hook/permission → none，没有登记待批准", async () => {
    const d = grant(device("a"));
    const managed = new Set(["claude:s1"]);
    const h = make([d], true, { chats: { has: (k: string) => managed.has(k), stop() {} } as any });
    const s = await phone(h, d).stream();
    expect(await hookCall(h, BASH)).toEqual({ decision: "none" });
    expect(h.c.approvals.list()).toEqual([]);
    expect(await s.next(50)).toBeNull();
    // 别的会话照常进手机
    const other = hookCall(h, { ...BASH, session_id: "s2" });
    expect(await s.next()).toMatchObject({ type: "approval", op: "add", approval: { sessionKey: "claude:s2" } });
    h.c.approvals.releaseHooks();
    expect(await other).toEqual({ decision: "none" });
    await s.close();
  });
});

describe("Codex 的终端钩子（?tool=codex）", () => {
  /** Codex 0.169 实测发给 PermissionRequest 钩子的输入（字段和 Claude Code 一样，多了 turn_id、model） */
  const CODEX_BASH = {
    session_id: "01a21d0e-5362-73b2-8cc8-9eecacc27f1f",
    turn_id: "01a21d0e-53d7-7ca1-94c0-d2db080bad42",
    transcript_path: "/Users/x/.codex/sessions/2026/11/27/rollout-x.jsonl",
    cwd: "/Users/x/proj",
    hook_event_name: "PermissionRequest",
    model: "gpt-6.2-sol",
    permission_mode: "default",
    tool_name: "Bash",
    tool_input: { command: "touch hello.txt", description: "May I run touch hello.txt?" },
  };

  function codexCall(h: Harness, input: unknown, signal?: AbortSignal) {
    const url = new URL("http://127.0.0.1:47615/local/hook/permission?tool=codex");
    const body = typeof input === "string" ? input : JSON.stringify(input);
    return h.c.handleLocal(new Request(url, { method: "POST", body, signal }), url).then(async (r) => {
      expect(r!.status).toBe(200);
      return r!.json();
    });
  }

  test("会话键是 codex:<线程 id>，同意 → allow；Codex 的会话日志不交给 Claude 的日志监视", async () => {
    const d = grant(device("a"));
    const watched: string[] = [];
    const h = make([d], true, { watchTool: (o) => (watched.push(o.transcriptPath), () => {}) });
    const p = phone(h, d);
    const s = await p.stream();
    const hp = codexCall(h, CODEX_BASH);
    const add = await s.next();
    expect(add).toMatchObject({
      op: "add",
      approval: { sessionKey: `codex:${CODEX_BASH.session_id}`, tool: "Bash", title: "要运行命令", detail: "touch hello.txt", source: "hook", project: "proj" },
    });
    expect(watched).toEqual([]);
    await p.decide(add.approval.id, "allow");
    expect(await hp).toEqual({ decision: "allow" });
    await s.close();
  });

  test("拒绝 → deny；不带 ?tool 的同一个 session_id 算 Claude 的，不和 Codex 的混在一起", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    const s = await p.stream();
    const c = codexCall(h, BASH);
    const a1 = await s.next();
    const cl = hookCall(h, BASH);
    const a2 = await s.next();
    expect(a1.approval.sessionKey).toBe("codex:s1");
    expect(a2.approval.sessionKey).toBe("claude:s1");
    expect(a1.approval.id).not.toBe(a2.approval.id);
    await p.decide(a1.approval.id, "deny");
    await p.decide(a2.approval.id, "allow");
    expect(await c).toEqual({ decision: "deny", message: "用户在手机上拒绝了" });
    expect(await cl).toEqual({ decision: "allow" });
    await s.close();
  });

  test("手机发起的 Codex 对话（codex:<id> 在 Chats 里）→ none，不登记", async () => {
    const d = grant(device("a"));
    const managed = new Set(["codex:s1"]);
    const h = make([d], true, { chats: { has: (k: string) => managed.has(k), stop() {} } as any });
    const s = await phone(h, d).stream();
    expect(await codexCall(h, BASH)).toEqual({ decision: "none" });
    expect(h.c.approvals.list()).toEqual([]);
    expect(await s.next(50)).toBeNull();
    await s.close();
  });

  test("人在电脑前（30 秒内动过）→ Codex 的直接 none（它要等钩子回了才在终端里问）；Claude 的照常登记、只是不震", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const s = await phone(h, d).stream();
    h.idle.ms = 5000;
    expect(await codexCall(h, BASH)).toEqual({ decision: "none" });
    expect(h.c.approvals.list()).toEqual([]);
    const cl = hookCall(h, BASH);
    expect((await s.next()).approval.quiet).toBe(true);
    h.c.approvals.releaseHooks();
    expect(await cl).toEqual({ decision: "none" });
    await s.close();
  });

  test("查不了人在不在（idleMs 抛错）→ 当不在，照常发到手机", async () => {
    const d = grant(device("a"));
    const h = make([d], true, {
      idleMs: () => {
        throw new Error("炸了");
      },
    });
    const s = await phone(h, d).stream();
    const hp = codexCall(h, BASH);
    expect(await s.next()).toMatchObject({ op: "add", approval: { sessionKey: "codex:s1" } });
    h.c.approvals.releaseHooks();
    expect(await hp).toEqual({ decision: "none" });
    await s.close();
  });

  test("输入不是 JSON、缺字段、没人在线、总开关关着 → 都是 none", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    expect(await codexCall(h, "不是 JSON")).toEqual({ decision: "none" });
    expect(await codexCall(h, { session_id: "s1" })).toEqual({ decision: "none" });
    expect(await codexCall(h, BASH)).toEqual({ decision: "none" }); // 没有手机在线
    const off = make([grant(device("b"))], false);
    expect(await codexCall(off, BASH)).toEqual({ decision: "none" });
  });

  test("apply_patch → 要改文件，内容是涉及的文件和改动行", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const s = await phone(h, d).stream();
    const hp = codexCall(h, { ...BASH, tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Add File: notes.txt\n+hi\n*** End Patch" } });
    expect(await s.next()).toMatchObject({ approval: { kind: "edit", title: "要改文件", detail: "新建 notes.txt\n+ hi" } });
    h.c.approvals.releaseHooks();
    expect(await hp).toEqual({ decision: "none" });
    await s.close();
  });
});

describe("钩子开关（异步的装卸）", () => {
  test("install / uninstall 返回 Promise 也行；抛错 → 500 带原因，开关不变", async () => {
    let fail: Error | null = null;
    const h = make([], true, {
      hook: {
        state: () => ({ installed: false }),
        install: async () => {
          if (fail) throw fail;
          return null;
        },
        uninstall: async () => null,
      },
    });
    expect((await local(h, "/local/control/hook", { on: true }))!.status).toBe(200);
    expect(h.cfg.control.hook).toBe(true);
    expect((await local(h, "/local/control/hook", { on: false }))!.status).toBe(200);
    expect(h.cfg.control.hook).toBe(false);
    fail = new Error("codex 炸了");
    const r = await local(h, "/local/control/hook", { on: true });
    expect(r!.status).toBe(500);
    expect((await r!.json()).error).toBe("codex 炸了");
    expect(h.cfg.control.hook).toBe(false);
  });

  test("关总开关时卸载抛错 → 总开关照样关上，报错带回面板", async () => {
    const h = make([], true, {
      hook: {
        state: () => ({ installed: true }),
        install: () => null,
        uninstall: async () => {
          throw new Error("写不了");
        },
      },
    });
    h.cfg.control.hook = true;
    const r = await local(h, "/local/control/enable", { on: false });
    const st = await r!.json();
    expect(st.enabled).toBe(false);
    expect(st.error).toBe("写不了");
    expect(h.cfg.control.hook).toBe(true);
  });
});

describe("错误码", () => {
  const codeOf = async (r: Response | null) => {
    expect(r).not.toBeNull();
    return { status: r!.status, ...((await r!.json()) as { error: string; code: string }) };
  };

  test("notGranted / notEnabled / badRequest / busy / cooldown / notFound", async () => {
    const a = device("a");
    const b = device("b");
    const h = make([a, b]);
    const pa = phone(h, a);
    const ng = await codeOf(await pa.call("GET", "/v1/control/approvals", { headers: { "x-tp-env": "x" } }));
    expect(ng).toMatchObject({ status: 403, code: "notGranted" });
    expect(typeof ng.error).toBe("string");
    expect(await codeOf(await pa.plainPost("/v1/control/enroll", { pub: "abc" }))).toMatchObject({ status: 400, code: "badRequest" });
    expect(await codeOf(await pa.plainGet("/v1/control/nope"))).toMatchObject({ status: 404, code: "notFound" });
    expect(await codeOf(await pa.plainGet("/v1/control/enroll/nope"))).toMatchObject({ status: 404, code: "notFound" });
    expect((await pa.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.status).toBe(200);
    expect(await codeOf(await phone(h, b).plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))).toMatchObject({ status: 429, code: "busy" });
    h.confirmWith("deny");
    await sleep(0);
    expect(await codeOf(await pa.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))).toMatchObject({ status: 429, code: "cooldown" });
    h.cfg.control.enabled = false;
    const g = grant(device("g"));
    h.cfg.devices.push(g);
    expect(await codeOf(await phone(h, g).rawGet("/v1/control/events/poll"))).toMatchObject({ status: 409, code: "notEnabled" });
  });

  test("badEnvelope / expired / replay", async () => {
    const d = grant(device("a"));
    const h = make([d]);
    const p = phone(h, d);
    expect(await codeOf(await p.call("GET", "/v1/control/approvals"))).toMatchObject({ status: 401, code: "badEnvelope" });
    expect(await codeOf(await p.rawGet("/v1/control/approvals", { key: randomBytes(32).toString("base64url") }))).toMatchObject({ status: 401, code: "badEnvelope" });
    expect(await codeOf(await p.rawGet("/v1/control/approvals", { ts: T0 - 180_000 }))).toMatchObject({ status: 401, code: "expired" });
    const header = p.envHeader("/v1/control/approvals");
    expect((await p.rawGet("/v1/control/approvals", { header }))!.status).toBe(200);
    expect(await codeOf(await p.rawGet("/v1/control/approvals", { header }))).toMatchObject({ status: 401, code: "replay" });
  });

  test("配置里已经没有这台设备 → unpaired", async () => {
    const h = make([device("a")]);
    expect(await codeOf(await phone(h, grant(device("ghost"))).plainGet("/v1/control"))).toMatchObject({ code: "unpaired" });
  });
});

describe("重新获准不补发收回期间的事件", () => {
  test("A 被收回 → 期间来了一条 add → A 重新获准后用旧 since 连上 → 收不到那条 add，而是 resync", async () => {
    const a = grant(device("a"));
    const b = grant(device("b"));
    const h = make([a, b]);
    const sb = await phone(h, b).stream(); // b 一直在线，保证钩子会登记
    const since = ((await phone(h, a).get<{ seq: number }>("/v1/control/events/poll")) as { seq: number }).seq;
    await local(h, "/local/control/revoke", { id: "a" });
    h.t.now += 1000;
    const hp = hookCall(h, { ...BASH, tool_input: { command: "cat ~/.ssh/id_rsa" } });
    expect(await sb.next()).toMatchObject({ op: "add" });
    h.t.now += 1000;
    a.control = { pub: randomBytes(32).toString("base64url"), key: randomBytes(32).toString("base64url"), grantedAt: new Date(h.t.now).toISOString(), scope: "approve" };
    const sa = await phone(h, a).stream(since);
    const first = await sa.next();
    expect(first).toMatchObject({ type: "resync" });
    expect(sa.queue.some((e) => e.type === "approval" && e.op === "add")).toBe(false);
    await sa.close();
    const polled = await phone(h, a).get<any>(`/v1/control/events/poll?since=${since}`);
    expect(polled).toMatchObject({ type: "resync" });
    h.c.approvals.releaseHooks();
    await hp;
    await sb.close();
  });
});

describe("授权保存失败", () => {
  test("已获准的设备重新申请，save 抛错 → 旧密钥仍可用", async () => {
    const d = grant(device("a"));
    const oldKey = d.control!.key;
    let fail = false;
    const h = make([d], true, {
      save: () => {
        if (fail) throw new Error("磁盘满了");
      },
    });
    const p = phone(h, d);
    const { id } = await (await p.plainPost("/v1/control/enroll", { pub: newKeyPair().pub }))!.json();
    fail = true;
    const err = console.error;
    console.error = () => {};
    try {
      h.confirmWith("allow");
      await sleep(0);
    } finally {
      console.error = err;
    }
    expect(await (await p.plainGet(`/v1/control/enroll/${id}`))!.json()).toEqual({ status: "timeout" });
    expect(d.control?.key).toBe(oldKey);
    expect(await p.approvals()).toEqual([]);
  });
});

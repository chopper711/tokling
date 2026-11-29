// 授权范围：老配置补 approve、申请时带 scope、chat / chatState 事件只给 full 的设备。全部用假的 deps，不弹框、不碰真实目录
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Audit } from "../src/control/audit";
import { EventHub } from "../src/control/events";
import { Control } from "../src/control/index";
import { derive, newKeyPair, open, seal, type Envelope } from "../src/control/secure";
import type { Config, PairedDevice } from "../src/config";
import type { Approval, ControlScope } from "../src/types";

const T0 = 1_800_000_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dir = "";
let n = 0;
const oldHome = process.env.TOKENPET_HOME;
const cleanups: (() => void)[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tp-scope-"));
});
afterEach(() => {
  for (const f of cleanups.splice(0)) f();
});
afterAll(() => {
  if (oldHome === undefined) delete process.env.TOKENPET_HOME;
  else process.env.TOKENPET_HOME = oldHome;
  rmSync(dir, { recursive: true, force: true });
});

function device(id: string, scope?: ControlScope): PairedDevice {
  const d: PairedDevice = { id, token: `tok-${id}`, name: `手机${id}`, pairedAt: new Date(T0).toISOString() };
  if (scope) d.control = { pub: randomBytes(32).toString("base64url"), key: randomBytes(32).toString("base64url"), grantedAt: new Date(T0).toISOString(), scope };
  return d;
}

const APPROVAL: Approval = {
  id: "ap1",
  sessionKey: "claude:s1",
  source: "hook",
  tool: "Bash",
  kind: "shell",
  title: "跑命令",
  detail: "ls",
  canAllowForSession: false,
  createdAt: new Date(T0).toISOString(),
};
/** 手机发起的对话里的待批准：只属于 full 的设备 */
const MANAGED: Approval = { ...APPROVAL, id: "ap-m", sessionKey: "claude:m1", source: "managed" };
const CHAT = { type: "chat" as const, key: "claude:s1", item: { n: 1, at: new Date(T0).toISOString(), role: "assistant" as const, text: "你好" } };
const CHAT_STATE = { type: "chatState" as const, key: "claude:s1", running: true, title: "看看" };

// ───────── 配置 ─────────

describe("配置里的授权范围", () => {
  test("老配置里的 control 没有 scope → 读出来是 approve；有 full 的保持 full", async () => {
    process.env.TOKENPET_HOME = dir;
    const ctl = { pub: "p", key: "k", grantedAt: "2026-11-01T00:00:00.000Z" };
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        devices: [
          { id: "a", token: "t1", name: "甲", pairedAt: "x", control: ctl },
          { id: "b", token: "t2", name: "乙", pairedAt: "y", control: { ...ctl, scope: "full" } },
          { id: "c", token: "t3", name: "丙", pairedAt: "z", control: { ...ctl, scope: "乱写的" } },
          { id: "d", token: "t4", name: "丁", pairedAt: "w" },
        ],
      }),
    );
    const m = (await import(`../src/config?scope=${n++}`)) as typeof import("../src/config");
    const devs = m.loadConfig().devices;
    expect(devs[0]!.control).toEqual({ ...ctl, scope: "approve" });
    expect(devs[1]!.control?.scope).toBe("full");
    expect(devs[2]!.control?.scope).toBe("approve");
    expect(devs[3]!.control).toBeUndefined();
  });
});

// ───────── 通过 Control 申请 ─────────

function make(devices: PairedDevice[]) {
  const cfg: Config = {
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
    control: { enabled: true, hook: false, extraProjects: [], hiddenProjects: [] },
  };
  const t = { now: T0 };
  const calls: { code: string; scope: unknown }[] = [];
  let resolve: ((r: "allow" | "deny" | "timeout") => void) | null = null;
  const c = new Control({
    cfg,
    save: () => {},
    hostName: cfg.hostName,
    now: () => t.now,
    idleMs: () => 999_999,
    confirm: (_name, _host, code, scope) => {
      calls.push({ code, scope });
      return new Promise((r) => (resolve = r));
    },
    audit: new Audit(join(dir, `audit-${n++}.log`)),
    hook: { state: () => ({ installed: false }), install: () => null, uninstall: () => null },
  });
  cleanups.push(() => c.stop());
  const call = (dev: PairedDevice, method: string, path: string, init: RequestInit = {}) => {
    const url = new URL(`http://192.168.1.5:47615${path}`);
    return c.handle(new Request(url, { method, ...init }), url, dev);
  };
  return {
    c,
    cfg,
    t,
    calls,
    answer(r: "allow" | "deny" | "timeout") {
      const f = resolve;
      resolve = null;
      f?.(r);
    },
    call,
    async enroll(dev: PairedDevice, body: Record<string, unknown>) {
      const kp = newKeyPair();
      const r = await call(dev, "POST", "/v1/control/enroll", { body: JSON.stringify({ pub: kp.pub, ...body }) });
      return { r: r!, kp };
    },
    /** 带信封的 GET，返回原始 Response */
    rawGet(dev: PairedDevice, path: string, key = dev.control!.key, signal?: AbortSignal) {
      const env = seal(key, "req", "GET", path.split("?")[0]!, {}, t.now);
      return call(dev, "GET", path, { headers: { "x-tp-env": Buffer.from(JSON.stringify(env)).toString("base64url") }, signal });
    },
    /** 对话事件走 Chats 用的正式通路；待批准走待批准表 */
    chat(e: Parameters<Control["chatEvent"]>[0]) {
      c.chatEvent(e);
    },
    approval() {
      const { id: _id, createdAt: _at, ...rest } = APPROVAL;
      c.approvals.add(rest);
    },
  };
}

/** 读一条 SSE 事件流，解开每条 data */
function reader(res: Response, key: string, now: () => number, ac: AbortController) {
  const rd = res.body!.getReader();
  const dec = new TextDecoder();
  const queue: any[] = [];
  let buf = "";
  let ended = false;
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of block.split("\n"))
            if (line.startsWith("data: ")) queue.push(open(key, "evt", "GET", "/v1/control/events", JSON.parse(line.slice(6)) as Envelope, now()));
        }
      }
    } catch {}
    ended = true;
  })();
  return {
    queue,
    get ended() {
      return ended;
    },
    async close() {
      ac.abort();
      try {
        await rd.cancel();
      } catch {}
      await pump;
    },
  };
}

describe("申请时带授权范围", () => {
  test("GET /v1/control：没获准 scope 是 null", async () => {
    const d = device("a");
    const h = make([d]);
    const st = await (await h.call(d, "GET", "/v1/control"))!.json();
    expect(st.granted).toBe(false);
    expect(st.scope).toBeNull();
  });

  test("不带 scope → confirm 第四个参数是 approve，授权后是 approve", async () => {
    const d = device("a");
    const h = make([d]);
    const { r } = await h.enroll(d, {});
    expect(r.status).toBe(200);
    await sleep(0);
    expect(h.calls[0]!.scope).toBe("approve");
    h.answer("allow");
    await sleep(0);
    expect(d.control?.scope).toBe("approve");
    expect((await (await h.call(d, "GET", "/v1/control"))!.json()).scope).toBe("approve");
  });

  test("带 full → confirm 收到 full，授权后是 full", async () => {
    const d = device("a");
    const h = make([d]);
    const { r } = await h.enroll(d, { scope: "full" });
    expect(r.status).toBe(200);
    await sleep(0);
    expect(h.calls[0]!.scope).toBe("full");
    h.answer("allow");
    await sleep(0);
    expect(d.control?.scope).toBe("full");
    expect((await (await h.call(d, "GET", "/v1/control"))!.json()).scope).toBe("full");
  });

  test("带别的值 → 400 badRequest，不弹框", async () => {
    const d = device("a");
    const h = make([d]);
    for (const scope of ["admin", "", 1, null]) {
      const { r } = await h.enroll(d, { scope });
      expect(r.status).toBe(400);
      expect((await r.json()).code).toBe("badRequest");
    }
    expect(h.calls).toHaveLength(0);
  });

  test("已经是 approve 的设备再申请 full → 换成新密钥，scope 变 full，旧密钥失效", async () => {
    const d = device("a", "approve");
    const oldKey = d.control!.key;
    const h = make([d]);
    const { r, kp } = await h.enroll(d, { scope: "full" });
    const { pub } = await r.json();
    await sleep(0);
    expect(h.calls[0]!.scope).toBe("full");
    h.answer("allow");
    await sleep(0);
    expect(d.control!.scope).toBe("full");
    expect(d.control!.key).toBe(derive(kp.priv, pub, kp.pub, pub).key);
    expect(d.control!.key).not.toBe(oldKey);
    expect((await h.rawGet(d, "/v1/control/approvals"))!.status).toBe(200);
    expect((await h.rawGet(d, "/v1/control/approvals", oldKey))!.status).toBe(401);
  });

  test("申请 full 被拒 → 原来的 approve 授权不变", async () => {
    const d = device("a", "approve");
    const old = { ...d.control! };
    const h = make([d]);
    await h.enroll(d, { scope: "full" });
    await sleep(0);
    h.answer("deny");
    await sleep(0);
    expect(d.control).toEqual(old);
  });

  test("设备从 full 重新申请成 approve 后，新来的 chat 收不到，approval 照收", async () => {
    const d = device("a", "full");
    const h = make([d]);
    const { r } = await h.enroll(d, { scope: "approve" });
    await r.json();
    await sleep(0);
    h.answer("allow");
    await sleep(0);
    expect(d.control!.scope).toBe("approve");
    const ac = new AbortController();
    const res = (await h.rawGet(d, "/v1/control/events", d.control!.key, ac.signal))!;
    expect(res.status).toBe(200);
    const s = reader(res, d.control!.key, () => h.t.now, ac);
    h.chat(CHAT);
    h.chat(CHAT_STATE);
    h.approval();
    await sleep(30);
    expect(s.queue.map((e) => e.type)).toEqual(["approval"]);
    await s.close();
  });
});

// ───────── EventHub 直接测 ─────────

function hub() {
  const t = { now: T0 };
  const keys = new Map<string, string>();
  const scopes = new Map<string, ControlScope>();
  const add = (id: string, scope: ControlScope) => {
    keys.set(id, randomBytes(32).toString("base64url"));
    scopes.set(id, scope);
  };
  add("full", "full");
  add("appr", "approve");
  const h = new EventHub({
    now: () => t.now,
    keyOf: (id) => keys.get(id),
    scopeOf: (id) => scopes.get(id),
    seal: (key, path, e) => seal(key, "evt", "GET", path, e, t.now),
    onDisconnect: () => {},
  });
  cleanups.push(() => h.stop());
  const stream = (id: string, since?: number) => {
    const ac = new AbortController();
    const q = since === undefined ? "" : `?since=${since}`;
    const url = new URL(`http://x/v1/control/events${q}`);
    const res = h.sse(new Request(url, { signal: ac.signal }), url, id, keys.get(id)!);
    return reader(res, keys.get(id)!, () => t.now, ac);
  };
  const poll = (id: string, since: number, wait = 0) => {
    const url = new URL(`http://x/v1/control/events/poll?since=${since}&wait=${wait}`);
    return h.poll(url, id, keys.get(id)!, new AbortController().signal) as Promise<any>;
  };
  return { h, t, stream, poll };
}

describe("chat 事件只给 full 的设备", () => {
  test("实时推送：full 收到 chat 和 chatState，approve 收不到；钩子来源的 approval 两台都收到", async () => {
    const { h, stream } = hub();
    const sf = stream("full");
    const sa = stream("appr");
    h.push(CHAT);
    h.push(CHAT_STATE);
    h.push({ type: "approval", op: "add", approval: APPROVAL });
    await sleep(30);
    expect(sf.queue.map((e) => e.type)).toEqual(["chat", "chatState", "approval"]);
    expect(sf.queue[0]).toMatchObject({ key: "claude:s1", item: { n: 1, text: "你好" } });
    expect(sa.queue.map((e) => e.type)).toEqual(["approval"]);
    await sf.close();
    await sa.close();
  });

  test("approve 的设备用 since 续传（事件流和长轮询），补发里没有 chat", async () => {
    const { h, stream, poll } = hub();
    const since = h.seq;
    h.push(CHAT);
    h.push({ type: "approval", op: "add", approval: APPROVAL });
    h.push(CHAT_STATE);
    const sa = stream("appr", since);
    const sf = stream("full", since);
    await sleep(30);
    expect(sa.queue.map((e) => e.type)).toEqual(["approval"]);
    expect(sf.queue.map((e) => e.type)).toEqual(["chat", "approval", "chatState"]);
    await sa.close();
    await sf.close();
    const pa = await poll("appr", since);
    expect(pa.events.map((e: any) => e.type)).toEqual(["approval"]);
    expect(pa.seq).toBe(h.seq);
    const pf = await poll("full", since);
    expect(pf.events.map((e: any) => e.type)).toEqual(["chat", "approval", "chatState"]);
  });

  test("approve 的设备在长轮询里等着，来了 chat 不会被叫醒", async () => {
    const { h, poll } = hub();
    const since = h.seq;
    let done = false;
    const p = poll("appr", since, 1).then((x) => ((done = true), x));
    await sleep(10);
    h.push(CHAT);
    await sleep(30);
    expect(done).toBe(false);
    h.push({ type: "approval", op: "add", approval: APPROVAL });
    const r = await p;
    expect(r.events.map((e: any) => e.type)).toEqual(["approval"]);
  });
});

describe("A3 手机发起的对话里的待批准只给 full", () => {
  test("实时推送：managed 的 add / remove 只有 full 收到；钩子来源的两台都收到", async () => {
    const { h, stream } = hub();
    const sf = stream("full");
    const sa = stream("appr");
    h.push({ type: "approval", op: "add", approval: MANAGED });
    h.push({ type: "approval", op: "add", approval: APPROVAL });
    h.push({ type: "approval", op: "remove", id: MANAGED.id, reason: "withdrawn" });
    h.push({ type: "approval", op: "remove", id: APPROVAL.id, reason: "allowed" });
    await sleep(30);
    expect(sf.queue.map((e) => `${e.op}:${e.approval?.id ?? e.id}`)).toEqual(["add:ap-m", "add:ap1", "remove:ap-m", "remove:ap1"]);
    expect(sa.queue.map((e) => `${e.op}:${e.approval?.id ?? e.id}`)).toEqual(["add:ap1", "remove:ap1"]);
    await sf.close();
    await sa.close();
  });

  test("补发（事件流和长轮询）：approve 的设备拿不到 managed 的 add / remove", async () => {
    const { h, stream, poll } = hub();
    const since = h.seq;
    h.push({ type: "approval", op: "add", approval: MANAGED });
    h.push({ type: "approval", op: "remove", id: MANAGED.id, reason: "withdrawn" });
    h.push({ type: "approval", op: "add", approval: APPROVAL });
    const sa = stream("appr", since);
    await sleep(30);
    expect(sa.queue.map((e) => e.approval?.id ?? e.id)).toEqual(["ap1"]);
    await sa.close();
    expect((await poll("appr", since)).events.map((e: any) => e.approval?.id ?? e.id)).toEqual(["ap1"]);
    expect((await poll("full", since)).events.map((e: any) => e.approval?.id ?? e.id)).toEqual(["ap-m", "ap-m", "ap1"]);
  });

  test("approve 的设备在长轮询里等着，来了 managed 的 approval 不会被叫醒", async () => {
    const { h, poll } = hub();
    const since = h.seq;
    let done = false;
    const p = poll("appr", since, 1).then((x) => ((done = true), x));
    await sleep(10);
    h.push({ type: "approval", op: "add", approval: MANAGED });
    await sleep(30);
    expect(done).toBe(false);
    h.push({ type: "approval", op: "add", approval: APPROVAL });
    expect((await p).events.map((e: any) => e.approval.id)).toEqual(["ap1"]);
  });

  test("GET approvals：approve 的列表里没有 managed；决定 managed 的 → 403 scopeTooLow，待批准还在；full 能处理", async () => {
    const a = device("a", "approve");
    const f = device("f", "full");
    const h = make([a, f]);
    const { id: _i, createdAt: _c, ...m } = MANAGED;
    const { id: _i2, createdAt: _c2, ...k } = APPROVAL;
    const managed = h.c.approvals.add(m);
    h.c.approvals.add(k);
    const list = async (dev: PairedDevice) => {
      const r = (await h.rawGet(dev, "/v1/control/approvals"))!;
      return open<{ approvals: Approval[] }>(dev.control!.key, "res", "GET", "/v1/control/approvals", (await r.json()) as Envelope, h.t.now).approvals.map((x) => x.source);
    };
    expect(await list(a)).toEqual(["hook"]);
    expect(await list(f)).toEqual(["managed", "hook"]);
    const decide = (dev: PairedDevice, id: string) => {
      const path = `/v1/control/approvals/${id}`;
      return h.call(dev, "POST", path, { body: JSON.stringify(seal(dev.control!.key, "req", "POST", path, { decision: "allow" }, h.t.now)) });
    };
    const r = (await decide(a, managed.approval.id))!;
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).code).toBe("scopeTooLow");
    expect(h.c.approvals.list().map((x) => x.id)).toContain(managed.approval.id);
    const ok = (await decide(f, managed.approval.id))!;
    expect(ok.status).toBe(200);
    expect((await managed.done).decision).toBe("allow");
  });
});

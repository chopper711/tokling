// 遥控加密信封的单元测试。向量文件给 iOS 端对照用，两边算法必须逐字节一致
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { derive, newKeyPair, NonceCache, open, seal, SecureError, type Envelope } from "../src/control/secure";

const PATH = "/v1/control/approvals/x";

function pair() {
  const a = newKeyPair(); // 手机
  const b = newKeyPair(); // 小助手
  return { a, b, key: derive(a.priv, b.pub, a.pub, b.pub).key };
}

describe("密钥派生", () => {
  test("两边派生出同样的 key 和 code", () => {
    const a = newKeyPair();
    const b = newKeyPair();
    const phone = derive(a.priv, b.pub, a.pub, b.pub);
    const helper = derive(b.priv, a.pub, a.pub, b.pub);
    expect(phone).toEqual(helper);
    expect(phone.code).toMatch(/^\d{4}$/);
    expect(Buffer.from(phone.key, "base64url").length).toBe(32);
  });
});

describe("信封", () => {
  test("封了能拆", () => {
    const { key } = pair();
    const env = seal(key, "req", "POST", PATH, { decision: "allow" });
    expect(open(key, "req", "POST", PATH, env)).toEqual({ decision: "allow" });
    const zh = seal(key, "evt", "GET", "/v1/control/events", { t: "要运行命令" });
    expect(open(key, "evt", "GET", "/v1/control/events", zh)).toEqual({ t: "要运行命令" });
  });

  test("方法、路径、方向任何一个不对都拆不开", () => {
    const { key } = pair();
    const env = seal(key, "req", "POST", PATH, { decision: "allow" });
    expect(() => open(key, "req", "GET", PATH, env)).toThrow(SecureError);
    expect(() => open(key, "req", "POST", "/v1/control/approvals/y", env)).toThrow(SecureError);
    expect(() => open(key, "res", "POST", PATH, env)).toThrow(SecureError);
  });

  test("改了密文一个字节拆不开", () => {
    const { key } = pair();
    const env = seal(key, "req", "POST", PATH, { decision: "allow" });
    const c = Buffer.from(env.c, "base64url");
    c[0] ^= 0x01;
    const bad: Envelope = { ...env, c: c.toString("base64url") };
    expect(() => open(key, "req", "POST", PATH, bad)).toThrow(SecureError);
  });

  test("时间差超过 2 分钟拆不开", () => {
    const { key } = pair();
    const env = seal(key, "req", "POST", PATH, { decision: "allow" }, 1_000_000);
    expect(() => open(key, "req", "POST", PATH, env, 1_000_000 + 120_001)).toThrow(SecureError);
    expect(open(key, "req", "POST", PATH, env, 1_000_000 + 119_999)).toEqual({ decision: "allow" });
  });
});

describe("NonceCache", () => {
  test("见过的随机数第二次返回 false，记 4 分钟（2 倍时间窗），过了又能用", () => {
    const cache = new NonceCache();
    expect(cache.check("abc", 0)).toBe(true);
    expect(cache.check("abc", 1)).toBe(false);
    expect(cache.check("abc", 120_001)).toBe(false);
    expect(cache.check("abc", 240_000)).toBe(false);
    expect(cache.check("abc", 240_001)).toBe(true);
  });

  test("时间戳偏未来的信封在它整个有效期内都不能重放", () => {
    const { key } = pair();
    const cache = new NonceCache();
    const now = 1_000_000;
    const env = seal(key, "req", "POST", PATH, {}, now + 119_000);
    open(key, "req", "POST", PATH, env, now);
    expect(cache.check(env.n, now)).toBe(true);
    // 本机时间走到 ts + 2 分钟之前，信封都还拆得开，随机数必须还记着
    const late = now + 119_000 + 119_999;
    expect(open(key, "req", "POST", PATH, env, late)).toEqual({});
    expect(cache.check(env.n, late)).toBe(false);
  });
});

describe("测试向量", () => {
  test("测试向量文件和实现一致", () => {
    const vectors = JSON.parse(readFileSync(join(import.meta.dir, "fixtures/control-vectors.json"), "utf8")) as any[];
    expect(vectors.length).toBe(3);
    expect(vectors.map((v) => v.dir).sort()).toEqual(["evt", "req", "res"]);
    for (const v of vectors) {
      const fromPhone = derive(v.phonePriv, v.helperPub, v.phonePub, v.helperPub);
      const fromHelper = derive(v.helperPriv, v.phonePub, v.phonePub, v.helperPub);
      expect(fromPhone).toEqual({ key: v.key, code: v.code });
      expect(fromHelper).toEqual({ key: v.key, code: v.code });
      expect(v.envelope.ts).toBe(v.ts);
      expect(open(v.key, v.dir, v.method, v.path, v.envelope, v.ts)).toEqual(v.plain);
    }
  });
});

describe("SecureError 的 code", () => {
  const { key } = pair();
  const catchCode = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      expect(e).toBeInstanceOf(SecureError);
      return (e as SecureError).code;
    }
    throw new Error("应该抛错");
  };

  test("时间差超窗 → expired；其他解不开 → badEnvelope", () => {
    const env = seal(key, "req", "POST", PATH, { a: 1 }, 1_000_000);
    expect(catchCode(() => open(key, "req", "POST", PATH, env, 1_000_000 + 120_001))).toBe("expired");
    expect(catchCode(() => open(key, "req", "GET", PATH, env, 1_000_000))).toBe("badEnvelope");
    expect(catchCode(() => open(key, "req", "POST", PATH, { ...env, v: 2 } as unknown as Envelope, 1_000_000))).toBe("badEnvelope");
    expect(catchCode(() => open(pair().key, "req", "POST", PATH, env, 1_000_000))).toBe("badEnvelope");
  });
});

// 遥控加密信封：手机和小助手交换 X25519 公钥，派生共享密钥，每个请求、响应、事件都用 AES-256-GCM 包一层。
// 这里只做加解密和防重放，不碰网络和文件。iOS 端照同一套算法实现，改动任何细节都要同步改那边和向量文件。
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { tr } from "../i18n";

/** 信封时间戳和本机时间最多差 2 分钟 */
export const SKEW_MS = 120_000;

/** 32 字节原始密钥的 base64url */
export interface KeyPair {
  pub: string;
  priv: string;
}

export type Dir = "req" | "res" | "evt";

/** n = 12 字节随机数，c = 密文 + 16 字节标签，都是 base64url */
export interface Envelope {
  v: 1;
  ts: number;
  n: string;
  c: string;
}

export class SecureError extends Error {
  /** expired = 时间差超出窗口；badEnvelope = 其余各种解不开 */
  readonly code: "expired" | "badEnvelope";
  constructor(message: string, code: "expired" | "badEnvelope" = "badEnvelope") {
    super(message);
    this.name = "SecureError";
    this.code = code;
  }
}

// node:crypto 只认 DER 格式，原始 32 字节密钥前面要拼固定头
const SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");
const INFO_KEY = "tokenpet-control-v1 key";
const INFO_CODE = "tokenpet-control-v1 code";
const NONCE_LEN = 12;
const TAG_LEN = 16;

function raw32(b64: string, what: string): Buffer {
  const buf = Buffer.from(b64, "base64url");
  if (buf.length !== 32) throw new SecureError(tr(`${what}长度不对，应为 32 字节`, `${what} must be 32 bytes`));
  return buf;
}

export function newKeyPair(): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(SPKI_PREFIX.length);
  const priv = privateKey.export({ format: "der", type: "pkcs8" }).subarray(PKCS8_PREFIX.length);
  return { pub: pub.toString("base64url"), priv: priv.toString("base64url") };
}

/** 双方各自调用，结果相同。phonePub / helperPub 顺序固定，不能换 */
export function derive(myPriv: string, peerPub: string, phonePub: string, helperPub: string): { key: string; code: string } {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, raw32(myPriv, tr("私钥", "Private key"))]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, raw32(peerPub, tr("对方公钥", "Peer public key"))]),
    format: "der",
    type: "spki",
  });
  const ss = diffieHellman({ privateKey, publicKey });
  const salt = createHash("sha256")
    .update(raw32(phonePub, tr("手机公钥", "Phone public key")))
    .update(raw32(helperPub, tr("小助手公钥", "Helper public key")))
    .digest();
  const key = Buffer.from(hkdfSync("sha256", ss, salt, INFO_KEY, 32));
  const codeBytes = Buffer.from(hkdfSync("sha256", ss, salt, INFO_CODE, 4));
  const code = String(codeBytes.readUInt32BE(0) % 10000).padStart(4, "0");
  return { key: key.toString("base64url"), code };
}

/** 附加认证数据：方向、方法、路径、时间戳都绑进去，换了任何一项都解不开 */
function aad(dir: Dir, method: string, path: string, ts: number): Buffer {
  const p = path.split("?")[0]; // 只认路径，查询串不参与
  return Buffer.from(`${dir}|${method.toUpperCase()}|${p}|${ts}`, "utf8");
}

export function seal(key: string, dir: Dir, method: string, path: string, plain: unknown, now = Date.now()): Envelope {
  const k = raw32(key, tr("密钥", "Key"));
  const n = randomBytes(NONCE_LEN);
  const cipher = createCipheriv("aes-256-gcm", k, n, { authTagLength: TAG_LEN });
  cipher.setAAD(aad(dir, method, path, now));
  const body = Buffer.concat([cipher.update(JSON.stringify(plain), "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { v: 1, ts: now, n: n.toString("base64url"), c: body.toString("base64url") };
}

/** 解不开、过期、方向或路径不对都抛 SecureError，message 是中文 */
export function open<T = unknown>(key: string, dir: Dir, method: string, path: string, env: Envelope, now = Date.now()): T {
  if (!env || env.v !== 1 || typeof env.ts !== "number" || !Number.isFinite(env.ts)) {
    throw new SecureError(tr("信封格式不对", "Malformed envelope"));
  }
  if (typeof env.n !== "string" || typeof env.c !== "string") throw new SecureError(tr("信封格式不对", "Malformed envelope"));
  if (Math.abs(now - env.ts) > SKEW_MS) throw new SecureError(tr("信封已过期，检查两边的时间是否准确", "Envelope expired. Check that the clocks on both devices are correct."), "expired");
  const k = raw32(key, tr("密钥", "Key"));
  const n = Buffer.from(env.n, "base64url");
  const c = Buffer.from(env.c, "base64url");
  if (n.length !== NONCE_LEN || c.length < TAG_LEN) throw new SecureError(tr("信封格式不对", "Malformed envelope"));
  let text: string;
  try {
    const decipher = createDecipheriv("aes-256-gcm", k, n, { authTagLength: TAG_LEN });
    decipher.setAAD(aad(dir, method, path, env.ts));
    decipher.setAuthTag(c.subarray(c.length - TAG_LEN));
    text = Buffer.concat([decipher.update(c.subarray(0, c.length - TAG_LEN)), decipher.final()]).toString("utf8");
  } catch {
    throw new SecureError(tr("信封解不开：密钥不对或内容被改过", "Couldn’t open the envelope: wrong key or tampered content"));
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SecureError(tr("信封内容不是合法的 JSON", "Envelope content isn’t valid JSON"));
  }
}

/** 随机数要记多久。信封时间戳最多比本机快 2 分钟、又能在 2 分钟后才过期，所以要记 4 分钟，否则偏未来的信封能重放 */
const NONCE_KEEP_MS = 2 * SKEW_MS;

/** 记住 4 分钟内见过的随机数；见过返回 false */
export class NonceCache {
  private seen = new Map<string, number>();

  check(n: string, now = Date.now()): boolean {
    // 先清掉过期的，Map 按插入顺序遍历，遇到没过期的就可以停
    for (const [k, t] of this.seen) {
      if (now - t <= NONCE_KEEP_MS) break;
      this.seen.delete(k);
    }
    const t = this.seen.get(n);
    if (t !== undefined && now - t <= NONCE_KEEP_MS) return false;
    this.seen.delete(n);
    this.seen.set(n, now);
    return true;
  }
}

// Cursor 登录：照 CodexBar 读 Cursor 应用自己存的令牌（CursorAppAuth.swift、ChromiumSafeStorage.swift）。
// - 应用：state.vscdb（VS Code 那种 SQLite）里 ItemTable 的 cursorAuth/accessToken，只读打开
// - Cursor 3.27 起这一项可能加了密（cursor-safe-storage:v1: 前缀），密码在钥匙串“Cursor Safe Storage”，
//   账户先试 Cursor Key 再试 Cursor。读钥匙串第一次会弹系统授权框，所以只在用户在面板里打开开关后才读
// - 命令行：cursor-agent login 留下的 ~/.config/cursor/auth.json 的 accessToken（CodexBar 的 Linux 兜底）
// 令牌离过期不到 60 秒就不用；不刷新令牌。令牌只在内存里拼成 Cookie，不写日志、不发给手机。
import { Database } from "bun:sqlite";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, posix, win32 } from "node:path";

const PREFIX = "cursor-safe-storage:v1:";
const KEY_NAME = "cursorAuth/accessToken";

export interface CursorToken {
  jwt: string;
  userId: string;
}

/** Cursor 应用的 state.vscdb 位置 */
export function cursorDbPath(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const tail = ["Cursor", "User", "globalStorage", "state.vscdb"];
  if (platform === "win32") return win32.join(env.APPDATA || win32.join(env.USERPROFILE || "C:\\", "AppData", "Roaming"), ...tail);
  const home = env.HOME || "/";
  if (platform === "darwin") return posix.join(home, "Library", "Application Support", ...tail);
  const xdg = env.XDG_CONFIG_HOME && posix.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : posix.join(home, ".config");
  return posix.join(xdg, ...tail);
}

/** cursor-agent 的登录文件 */
export function cursorCliAuthPath(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME && posix.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(env.HOME || "/", ".config");
  return join(xdg, "cursor", "auth.json");
}

/** 解开 cursor-safe-storage:v1: 的值（Chromium OSCrypt：PBKDF2-SHA1、saltysalt、1003 轮、16 字节，AES-128-CBC，IV 是 16 个空格） */
export function decryptSafeStorage(value: string, password: string): string | null {
  if (!value.startsWith(PREFIX)) return null;
  try {
    const raw = Buffer.from(value.slice(PREFIX.length), "base64");
    if (raw.length <= 3 || raw.subarray(0, 3).toString() !== "v10" || (raw.length - 3) % 16) return null;
    const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
    const d = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    const out = Buffer.concat([d.update(raw.subarray(3)), d.final()]).toString("utf8");
    return out.split(".").length >= 2 && !/[\u0000-\u001f\ufffd]/.test(out) ? out : null;
  } catch {
    return null;
  }
}

export const cookieFor = (t: CursorToken) => `WorkosCursorSessionToken=${t.userId}%3A%3A${t.jwt}`;

/** BLOB 可能是不带 BOM 的 UTF-16LE（ASCII 字符中间夹着 0） */
function decodeValue(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (!(v instanceof Uint8Array)) return null;
  const b = Buffer.from(v);
  const utf16 = b.length >= 4 && b.length % 2 === 0 && b[1] === 0 && b[3] === 0;
  return b.toString(utf16 ? "utf16le" : "utf8");
}

function readDb(path: string): string | null {
  if (!existsSync(path)) return null;
  const sql = "SELECT value FROM ItemTable WHERE key = ?";
  // 只读打开；没有 -wal/-shm 的 WAL 库只读开不了时用 immutable，免得在 Cursor 目录里新建文件
  for (const open of [() => new Database(path, { readonly: true }), () => new Database(`file:${path}?immutable=1`, { readonly: true })]) {
    let d: Database | null = null;
    try {
      d = open();
      const row = d.query(sql).get(KEY_NAME) as { value: unknown } | null;
      return row ? decodeValue(row.value)?.trim() || null : null;
    } catch {
    } finally {
      d?.close();
    }
  }
  return null;
}

/** 从 JWT 取 userId（sub 用 | 分开的最后一段），离过期不到 60 秒返回 null */
function validate(jwt: string, now: number): CursorToken | null {
  try {
    const p = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"));
    const userId = String(p?.sub ?? "").split("|").filter(Boolean).at(-1);
    if (!userId || typeof p.exp !== "number" || p.exp * 1000 - now <= 60_000) return null;
    return { jwt, userId };
  } catch {
    return null;
  }
}

/** 钥匙串里 Cursor Safe Storage 的密码（会弹系统授权框，用户点之前一直等着，所以异步读，不卡小助手） */
export async function keychainPasswordAsync(account: string): Promise<string | null> {
  try {
    const p = Bun.spawn(["security", "find-generic-password", "-s", "Cursor Safe Storage", "-a", account, "-w"], { stdout: "pipe", stderr: "ignore", windowsHide: true });
    const timer = setTimeout(() => p.kill(), 120_000);
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    clearTimeout(timer);
    return code === 0 && out.trim() ? out.trim() : null;
  } catch {
    return null;
  }
}

// 本进程里记住读到的密码；被拒绝（或解不开）就记下来，面板上重新打开开关之前不再弹框
const pwCache = new Map<string, string>();
let keychainDenied = false;

/** 面板上开关一动就清掉，下次刷新重新读 */
export function resetCursorKeychain() {
  pwCache.clear();
  keychainDenied = false;
}

/** 登录是加密的、又还没读过钥匙串：读一次（先 Cursor Key 再 Cursor），能解开的那个记住 */
export async function unlockCursorKeychain(dbPath = cursorDbPath(), fetchPw: (account: string) => Promise<string | null> = keychainPasswordAsync): Promise<void> {
  if (pwCache.size || keychainDenied) return;
  const raw = readDb(dbPath);
  if (!raw?.startsWith(PREFIX)) return;
  for (const account of ["Cursor Key", "Cursor"]) {
    const pw = await fetchPw(account);
    if (pw && decryptSafeStorage(raw, pw)) {
      pwCache.set(account, pw);
      return;
    }
  }
  keychainDenied = true;
}

/** 库里的值是不是加密的（给面板提示“打开开关才能读”） */
export function cursorTokenEncrypted(dbPath = cursorDbPath()): boolean {
  return readDb(dbPath)?.startsWith(PREFIX) ?? false;
}

export function readCursorToken(opts: {
  dbPath?: string;
  cliAuthPath?: string;
  keychain: boolean;
  keychainPassword?: (account: string) => string | null;
  now?: number;
  platform?: NodeJS.Platform;
}): CursorToken | null {
  const now = opts.now ?? Date.now();
  const platform = opts.platform ?? process.platform;
  let raw = readDb(opts.dbPath ?? cursorDbPath());
  if (raw?.startsWith(PREFIX)) {
    let plain: string | null = null;
    if (opts.keychain && platform === "darwin") {
      // 默认只用 unlockCursorKeychain 读到并记住的密码，这里不弹框
      const pw = opts.keychainPassword ?? ((account: string) => pwCache.get(account) ?? null);
      for (const account of ["Cursor Key", "Cursor"]) {
        const p = pw(account);
        plain = p ? decryptSafeStorage(raw, p) : null;
        if (plain) break;
      }
    }
    raw = plain;
  }
  const app = raw ? validate(raw, now) : null;
  if (app) return app;
  try {
    const j = JSON.parse(readFileSync(opts.cliAuthPath ?? cursorCliAuthPath(), "utf8"));
    const t = typeof j?.accessToken === "string" ? j.accessToken.trim() : "";
    return t ? validate(t, now) : null;
  } catch {
    return null;
  }
}

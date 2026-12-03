// Cursor 登录：照 CodexBar CursorAppAuth.swift / ChromiumSafeStorage.swift 读 state.vscdb 里的 cursorAuth/accessToken
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieFor, cursorDbPath, decryptSafeStorage, readCursorToken } from "../src/providers/cursor-auth";

const NOW = Date.parse("2026-08-12T00:00:00Z");
const b64u = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: any) => `${b64u({ alg: "HS256" })}.${b64u(payload)}.sig`;
const NOCLI = "/nonexistent/auth.json";
const GOOD = jwt({ sub: "auth0|user_1", exp: NOW / 1000 + 3600 });

function db(value: string | Uint8Array | null) {
  const dir = mkdtempSync(join(tmpdir(), "cursor-db-"));
  const path = join(dir, "state.vscdb");
  const d = new Database(path);
  d.run("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
  if (value != null) d.run("INSERT INTO ItemTable (key, value) VALUES (?, ?)", ["cursorAuth/accessToken", value]);
  d.close();
  return path;
}

function encrypt(plain: string, password: string): string {
  const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
  const c = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  const body = Buffer.concat([Buffer.from("v10"), c.update(plain, "utf8"), c.final()]);
  return "cursor-safe-storage:v1:" + body.toString("base64");
}

test("明文 JWT：sub 最后一段是 userId", () => {
  const t = readCursorToken({ dbPath: db(GOOD), keychain: false, now: NOW, cliAuthPath: NOCLI });
  expect(t).toEqual({ jwt: GOOD, userId: "user_1" });
});

test("快过期（不到 60 秒）或已过期：不用", () => {
  expect(readCursorToken({ dbPath: db(jwt({ sub: "auth0|u", exp: NOW / 1000 + 30 })), keychain: false, now: NOW, cliAuthPath: NOCLI })).toBeNull();
  expect(readCursorToken({ dbPath: db(jwt({ sub: "auth0|u", exp: NOW / 1000 - 30 })), keychain: false, now: NOW, cliAuthPath: NOCLI })).toBeNull();
});

test("值是 UTF-16LE 的 BLOB 也认", () => {
  expect(readCursorToken({ dbPath: db(new Uint8Array(Buffer.from(GOOD, "utf16le"))), keychain: false, now: NOW, cliAuthPath: NOCLI })?.userId).toBe("user_1");
});

test("没有库、没有这一项：null", () => {
  expect(readCursorToken({ dbPath: "/nonexistent/state.vscdb", keychain: false, now: NOW, cliAuthPath: NOCLI })).toBeNull();
  expect(readCursorToken({ dbPath: db(null), keychain: false, now: NOW, cliAuthPath: NOCLI })).toBeNull();
});

test("decryptSafeStorage：PBKDF2-SHA1 / saltysalt / 1003 轮 / AES-128-CBC / IV 16 个空格", () => {
  const enc = encrypt(GOOD, "pw");
  expect(decryptSafeStorage(enc, "pw")).toBe(GOOD);
  expect(decryptSafeStorage(enc, "wrong")).toBeNull();
  expect(decryptSafeStorage("cursor-safe-storage:v1:AAAA", "pw")).toBeNull();
});

test("加密的值：开了钥匙串才解，先试 Cursor Key 再试 Cursor", () => {
  const path = db(encrypt(GOOD, "pw2"));
  const asked: string[] = [];
  const pw = (a: string) => (asked.push(a), a === "Cursor" ? "pw2" : "pw1");
  expect(readCursorToken({ dbPath: path, keychain: true, keychainPassword: pw, now: NOW, cliAuthPath: NOCLI, platform: "darwin" })?.userId).toBe("user_1");
  expect(asked).toEqual(["Cursor Key", "Cursor"]);
});

test("加密的值、没开钥匙串：null，不碰钥匙串", () => {
  let called = false;
  const t = readCursorToken({ dbPath: db(encrypt(GOOD, "pw")), keychain: false, keychainPassword: () => ((called = true), "pw"), now: NOW, cliAuthPath: NOCLI, platform: "darwin" });
  expect(t).toBeNull();
  expect(called).toBe(false);
});

test("Windows 上遇到加密的值：null", () => {
  let called = false;
  const t = readCursorToken({ dbPath: db(encrypt(GOOD, "pw")), keychain: true, keychainPassword: () => ((called = true), "pw"), now: NOW, cliAuthPath: NOCLI, platform: "win32" });
  expect(t).toBeNull();
  expect(called).toBe(false);
});

test("应用里没有登录时退到命令行 cursor-agent 的 auth.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "cursor-cli-"));
  const cli = join(dir, "auth.json");
  writeFileSync(cli, JSON.stringify({ accessToken: GOOD }));
  expect(readCursorToken({ dbPath: db(null), cliAuthPath: cli, keychain: false, now: NOW })?.userId).toBe("user_1");
});

test("库路径：Mac、Windows、Linux", () => {
  expect(cursorDbPath("darwin", { HOME: "/Users/a" })).toBe("/Users/a/Library/Application Support/Cursor/User/globalStorage/state.vscdb");
  expect(cursorDbPath("win32", { APPDATA: "C:\\Users\\a\\AppData\\Roaming" })).toBe("C:\\Users\\a\\AppData\\Roaming\\Cursor\\User\\globalStorage\\state.vscdb");
  expect(cursorDbPath("linux", { HOME: "/home/a" })).toBe("/home/a/.config/Cursor/User/globalStorage/state.vscdb");
  expect(cursorDbPath("linux", { HOME: "/home/a", XDG_CONFIG_HOME: "/x" })).toBe("/x/Cursor/User/globalStorage/state.vscdb");
});

test("cookieFor：WorkosCursorSessionToken=<userId>%3A%3A<jwt>", () => {
  expect(cookieFor({ jwt: "J", userId: "user_1" })).toBe("WorkosCursorSessionToken=user_1%3A%3AJ");
});

test("钥匙串：异步读一次就记住，之后不再弹框；被拒绝后也不再问，直到面板上重新打开开关", async () => {
  const { unlockCursorKeychain, resetCursorKeychain } = await import("../src/providers/cursor-auth");
  resetCursorKeychain();
  const path = db(encrypt(GOOD, "pw2"));
  const asked: string[] = [];
  const fetchPw = async (a: string) => (asked.push(a), a === "Cursor" ? "pw2" : null);
  await unlockCursorKeychain(path, fetchPw);
  expect(asked).toEqual(["Cursor Key", "Cursor"]);
  expect(readCursorToken({ dbPath: path, keychain: true, now: NOW, platform: "darwin", cliAuthPath: NOCLI })?.userId).toBe("user_1");
  await unlockCursorKeychain(path, fetchPw);
  expect(asked).toHaveLength(2);

  resetCursorKeychain();
  const denied: string[] = [];
  const deny = async (a: string) => (denied.push(a), null);
  await unlockCursorKeychain(path, deny);
  await unlockCursorKeychain(path, deny);
  expect(denied).toEqual(["Cursor Key", "Cursor"]);
  expect(readCursorToken({ dbPath: path, keychain: true, now: NOW, platform: "darwin", cliAuthPath: NOCLI })).toBeNull();
  resetCursorKeychain();
  await unlockCursorKeychain(path, deny);
  expect(denied).toHaveLength(4);
  resetCursorKeychain();
});

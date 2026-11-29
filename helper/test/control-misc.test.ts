// 遥控小零件：键鼠空闲解析、遥控日志
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Audit } from "../src/control/audit";
import { _resetBinCache, binInfo } from "../src/control/bins";
import { parseIoreg } from "../src/control/presence";

describe("parseIoreg", () => {
  test("取 HIDIdleTime，纳秒换成毫秒", () => {
    const out = `    | |   "HIDIdleTime" = 4321000000\n    | |   "HIDKeyboardModifierMappingPairs" = ()`;
    expect(parseIoreg(out)).toBe(4321);
  });
  test("没有这个字段 → null", () => {
    expect(parseIoreg(`"Other" = 1`)).toBeNull();
  });
});

describe("Audit", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "tp-audit-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("写三条，recent 新的在前；不写正文字段", () => {
    const path = join(dir, "control.log");
    const a = new Audit(path);
    a.write({ action: "enroll", device: "d1", deviceName: "我的手机" });
    a.write({ action: "allow", device: "d1", session: "s1", tool: "Bash", detail: "rm -rf /" } as any);
    a.write({ action: "deny", device: "d1", session: "s1", tool: "Edit" });
    const r = a.recent();
    expect(r.map((l) => l.action)).toEqual(["deny", "allow", "enroll"]);
    expect(typeof r[0]!.at).toBe("string");
    const raw = readFileSync(path, "utf8");
    expect(raw).not.toContain("detail");
    expect(raw).not.toContain("rm -rf");
    expect(raw.trim().split("\n")).toHaveLength(3);
  });

  test("B9 日志文件权限 0600：新建的、已存在的、轮转后新开的都是", () => {
    const path = join(dir, "control.log");
    new Audit(path).write({ action: "enable" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const old = join(dir, "old.log");
    writeFileSync(old, "", { mode: 0o644 });
    chmodSync(old, 0o644);
    new Audit(old).write({ action: "enable" });
    expect(statSync(old).mode & 0o777).toBe(0o600);
    const small = join(dir, "small.log");
    const a = new Audit(small, 100);
    for (let i = 0; i < 4; i++) a.write({ action: "allow", device: "d1", session: `session-${i}`, tool: "Bash" });
    expect(statSync(small).mode & 0o777).toBe(0o600);
  });

  test("recent(n) 只取 n 条", () => {
    const a = new Audit(join(dir, "control.log"));
    for (let i = 0; i < 5; i++) a.write({ action: "allow", session: `s${i}` });
    expect(a.recent(2).map((l) => l.session)).toEqual(["s4", "s3"]);
  });

  test("超过 maxBytes 时旧文件改名成 .1，新文件继续写", () => {
    const path = join(dir, "control.log");
    const a = new Audit(path, 200);
    for (let i = 0; i < 6; i++) a.write({ action: "allow", device: "d1", session: `session-${i}`, tool: "Bash" });
    expect(existsSync(path + ".1")).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8").length).toBeLessThanOrEqual(200);
    a.write({ action: "deny", tool: "Edit" });
    expect(a.recent(1)[0]!.action).toBe("deny");
  });

  test("文件不存在 → []", () => {
    expect(new Audit(join(dir, "nope.log")).recent()).toEqual([]);
  });

  test("坏 JSON 行跳过", () => {
    const path = join(dir, "control.log");
    writeFileSync(
      path,
      `{"at":"2026-11-26T00:00:00Z","action":"enable"}\n{坏了\n{"at":"2026-11-26T00:00:01Z","action":"allow"}\n`,
    );
    expect(new Audit(path).recent().map((l) => l.action)).toEqual(["allow", "enable"]);
  });
});

describe("A2 驱动的环境变量补全 PATH", () => {
  test("两家驱动拿到的 env 里 PATH 带上 augmentedPath 补的目录，别的变量照旧", async () => {
    const { makeDrivers } = await import("../src/server");
    let qEnv: Record<string, string | undefined> | undefined;
    let sEnv: Record<string, string | undefined> | undefined;
    const query = ((p: { options?: { env?: Record<string, string | undefined> } }) => {
      qEnv = p.options?.env;
      return { async *[Symbol.asyncIterator]() {}, interrupt: async () => {}, close: () => {} };
    }) as any;
    const spawn = (_bin: string, env: Record<string, string | undefined>) => {
      sEnv = env;
      return { write() {}, onLine() {}, onExit() {}, kill() {} };
    };
    const savedPath = process.env.PATH;
    process.env.PATH = "/usr/bin:/bin";
    try {
      const d = makeDrivers((tool) => ({ installed: true, path: `/fake/${tool}` }), { query, spawn });
      const noop = { cwd: "/tmp", mode: "ask" as const, onEvent: () => {}, ask: async () => ({ decision: "none" as const, reason: "offline" as const }) };
      d.claude.open(noop).close();
      d.codex.open(noop).close();
    } finally {
      process.env.PATH = savedPath;
    }
    for (const env of [qEnv, sEnv]) {
      expect(env).toBeDefined();
      const parts = env!.PATH!.split(":");
      expect(parts).toContain("/opt/homebrew/bin");
      expect(parts).toContain("/usr/local/bin");
      expect(env!.HOME).toBe(process.env.HOME);
    }
  });
});

describe("B8 判断没登录", () => {
  test("认这些说法", async () => {
    const { looksLikeLoginError } = await import("../src/control/describe");
    for (const m of [
      "Not logged in. Run codex login",
      "Invalid API key · Please run /login",
      "login required",
      "401 Unauthorized",
      "unexpected status 401",
      "Authentication failed",
      "HTTP 401: nope",
    ])
      expect(looksLikeLoginError(m)).toBe(true);
  });
  test("author、authority、端口号里的 401 不算", async () => {
    const { looksLikeLoginError } = await import("../src/control/describe");
    for (const m of ["git config user.author 出错", "certificate authority invalid", "连不上 127.0.0.1:14010", "端口 4010 被占用", "Login page loaded"])
      expect(looksLikeLoginError(m)).toBe(false);
  });
  test("两家驱动都用它：author 出错不再被当成没登录", async () => {
    const { fatalReason } = await import("../src/control/claude-driver");
    expect(fatalReason(new Error("bad author field"))).toBe("Claude Code 出错了：bad author field");
  });
});

describe("Antigravity", () => {
  beforeEach(() => _resetBinCache());
  test("找 Antigravity 用的是 agy 命令", () => {
    const seen: string[] = [];
    binInfo("antigravity", { find: (c) => (seen.push(c), null) });
    expect(seen).toEqual(["agy"]);
  });
});

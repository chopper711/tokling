// 三家一个开关：Codex 的 hooks.json 装卸、让 Codex 信任我们的钩子（假的 app-server）、HookManager 的组合逻辑。
// 不起真的 codex / claude / agy，每个用例用自己的临时目录
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BinInfo } from "../src/control/bins";
import { approvalFromHook, CODEX_TARGET, hookCommand, hookState, installHook, isOurs, parseHookInput, uninstallHook } from "../src/control/hook";
import { listedHooks, trustCodexHook, untrustCodexHook, type CodexRpc } from "../src/control/hook-codex";
import { AGY_UNSUPPORTED, HookManager } from "../src/control/hook-manager";
import type { Tool } from "../src/types";

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "tp-hook-codex-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const CLAUDE_CMD = '"/Applications/TokenPet.app/Contents/MacOS/tokenpet" hook permission';
const CODEX_CMD = '"/Applications/TokenPet.app/Contents/MacOS/tokenpet" hook permission codex';

/**
 * 假的 codex app-server：按 hooks.json 的内容回 hooks/list（key 规则和 Codex 0.169 实测一样：
 * "<hooks.json 路径>:permission_request:<组>:<条>"），config/batchWrite 改内存里的信任表。
 * 哈希用命令 + 超时拼出来，改了就要重新信任
 */
function fakeCodex(hooksPath: string, opts: { failOn?: string; ignoreWrites?: boolean; noHooks?: boolean } = {}) {
  const state = new Map<string, string>(); // key → trusted_hash
  const calls: { method: string; params: any }[] = [];
  const hashOf = (h: any) => `sha256:${h.command}|${h.timeout}`;
  const list = () => {
    if (opts.noHooks || !existsSync(hooksPath)) return { data: [{ cwd: "/", hooks: [], warnings: [], errors: [] }] };
    const json = JSON.parse(readFileSync(hooksPath, "utf8"));
    const hooks: any[] = [];
    (json.hooks?.PermissionRequest ?? []).forEach((g: any, gi: number) =>
      (g.hooks ?? []).forEach((h: any, hi: number) => {
        const key = `${hooksPath}:permission_request:${gi}:${hi}`;
        const cur = hashOf(h);
        const t = state.get(key);
        hooks.push({
          key,
          eventName: "permissionRequest",
          handlerType: "command",
          command: h.command,
          sourcePath: hooksPath,
          source: "user",
          currentHash: cur,
          trustStatus: t === undefined ? "untrusted" : t === cur ? "trusted" : "modified",
        });
      }),
    );
    // hooks/list 按工作目录分组：同一条在两组里各出现一次，调用方要去重
    return { data: [{ cwd: "/a", hooks, warnings: [], errors: [] }, { cwd: "/b", hooks, warnings: [], errors: [] }] };
  };
  const rpc: CodexRpc = async (next) => {
    const done: unknown[] = [];
    for (let c = next(done); c; c = next(done)) {
      calls.push(c as any);
      if (opts.failOn === c.method) throw new Error(`${c.method} 不认识`);
      if (c.method === "hooks/list") done.push(list());
      else if (c.method === "config/batchWrite") {
        for (const e of (c.params as any).edits) {
          if (opts.ignoreWrites) continue;
          const m = /^hooks\.state\."((?:[^"\\]|\\.)*)"(\.trusted_hash)?$/.exec(e.keyPath);
          if (!m) throw new Error(`keyPath 不对：${e.keyPath}`);
          const key = m[1]!.replace(/\\(.)/g, "$1");
          if (e.value === null) state.delete(key);
          else state.set(key, e.value);
        }
        done.push({ status: "ok" });
      } else throw new Error(`没有 ${c.method}`);
    }
    return done;
  };
  return { rpc, state, calls };
}

describe("Codex 的钩子输入（0.169 实测）", () => {
  const REAL = {
    session_id: "01a21d0e-5362-73b2-8cc8-9eecacc27f1f",
    turn_id: "01a21d0e-53d7-7ca1-94c0-d2db080bad42",
    transcript_path: "/Users/x/.codex/sessions/2026/11/27/rollout-2026-11-27T20-50-07-01a21d0e.jsonl",
    cwd: "/Users/x/workspace/token-pet",
    hook_event_name: "PermissionRequest",
    model: "gpt-6.2-sol",
    permission_mode: "default",
    tool_name: "Bash",
    tool_input: { command: "touch hello.txt", description: "May I run touch hello.txt in the read-only workspace?" },
  };

  test("Bash → 要运行命令，会话键 codex:<线程 id>", () => {
    const a = approvalFromHook(parseHookInput(REAL)!, "codex");
    expect(a).toMatchObject({ sessionKey: `codex:${REAL.session_id}`, tool: "Bash", kind: "shell", title: "要运行命令", detail: "touch hello.txt", project: "token-pet" });
  });

  test("apply_patch：新建、修改、删除、改名都写进内容，改动行带 + / -", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: notes.txt",
      "+hi",
      "*** Update File: src/a.ts",
      "*** Move to: src/b.ts",
      "@@",
      "-let a = 1;",
      "+const a = 1;",
      " unchanged",
      "*** Delete File: old.txt",
      "*** End Patch",
    ].join("\n");
    const a = approvalFromHook(parseHookInput({ ...REAL, tool_name: "apply_patch", tool_input: { command: patch } })!, "codex");
    expect(a.kind).toBe("edit");
    expect(a.title).toBe("要改文件");
    expect(a.detail).toBe("新建 notes.txt\nsrc/a.ts → src/b.ts\n删除 old.txt\n+ hi\n- let a = 1;\n+ const a = 1;");
  });

  test("apply_patch 认不出文件 → 退回参数原文，不是空的", () => {
    const a = approvalFromHook(parseHookInput({ ...REAL, tool_name: "apply_patch", tool_input: { foo: 1 } })!, "codex");
    expect(a.detail).toBe('{"foo":1}');
  });

  test("不传 tool 时仍是 Claude 的会话键（老调用不变）", () => {
    expect(approvalFromHook(parseHookInput(REAL)!).sessionKey).toBe(`claude:${REAL.session_id}`);
  });
});

describe("钩子命令", () => {
  test("Codex 的命令末尾多一个 codex；两种命令都认得出是我们的", () => {
    expect(hookCommand("codex").endsWith(" hook permission codex")).toBe(true);
    expect(hookCommand("claude").endsWith(" hook permission")).toBe(true);
    expect(hookCommand()).toBe(hookCommand("claude"));
    expect(isOurs(CODEX_CMD, "x")).toBe(true);
    expect(isOurs(CLAUDE_CMD, "x")).toBe(true);
    expect(isOurs('"/opt/other/tool" hook permission codex', "x")).toBe(false);
    expect(isOurs('"/Applications/TokenPet.app/x" hook permission codexx', "x")).toBe(false);
  });
});

describe("Codex 的 hooks.json 装卸（格式和 Claude 的 settings.json 一样）", () => {
  test("文件不存在 → 装上只有我们一条，备份名是 codex-hooks；卸载后文件也没了", () => {
    const d = tmp();
    const path = join(d, "hooks.json");
    const backup = join(d, "backup");
    expect(installHook(path, CODEX_CMD, backup, CODEX_TARGET)).toBeNull();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      hooks: { PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command: CODEX_CMD, timeout: 900 }] }] },
    });
    expect(hookState(path, CODEX_CMD)).toEqual({ installed: true, command: CODEX_CMD, stale: false });
    expect(uninstallHook(path, backup, CODEX_CMD)).toBeNull();
    expect(existsSync(path)).toBe(false);
  });

  test("用户已有别的钩子 → 我们追加在后面；卸载后逐字节回到原样；备份文件名带 codex-hooks", () => {
    const d = tmp();
    const path = join(d, "hooks.json");
    const backup = join(d, "backup");
    const orig = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }], PermissionRequest: [{ matcher: "Bash", hooks: [{ type: "command", command: "/x/guard" }] }] } }, null, 4) + "\n";
    writeFileSync(path, orig);
    expect(installHook(path, CODEX_CMD, backup, CODEX_TARGET)).toBeNull();
    const j = JSON.parse(readFileSync(path, "utf8"));
    expect(j.hooks.PermissionRequest).toHaveLength(2);
    expect(j.hooks.PermissionRequest[0].hooks[0].command).toBe("/x/guard");
    expect(readdirSync(backup).some((f) => f.startsWith("codex-hooks-"))).toBe(true);
    expect(uninstallHook(path, backup, CODEX_CMD)).toBeNull();
    expect(readFileSync(path, "utf8")).toBe(orig);
  });

  test("hooks.json 不是合法 JSON → 报错，一个字节都不动", () => {
    const d = tmp();
    const path = join(d, "hooks.json");
    writeFileSync(path, "{ 坏了");
    expect(installHook(path, CODEX_CMD, join(d, "backup"), CODEX_TARGET)).toContain("不是合法的 JSON");
    expect(readFileSync(path, "utf8")).toBe("{ 坏了");
    expect(existsSync(join(d, "backup"))).toBe(false);
  });

  test("CODEX_HOME 目录不存在 → 报错说先运行一次 codex，什么都不建", () => {
    const d = tmp();
    const path = join(d, "nope", "hooks.json");
    expect(installHook(path, CODEX_CMD, join(d, "backup"), CODEX_TARGET)).toContain("先运行一次 codex");
    expect(existsSync(join(d, "nope"))).toBe(false);
  });
});

describe("让 Codex 信任我们的钩子", () => {
  function setup() {
    const d = tmp();
    const path = join(d, "hooks.json");
    const backup = join(d, "backup");
    writeFileSync(path, JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command: "/x/other", timeout: 5 }] }] } }));
    expect(installHook(path, CODEX_CMD, backup, CODEX_TARGET)).toBeNull();
    return { d, path, backup, home: d };
  }

  test("没信任 → 只给我们那条（第 1 组第 0 条）写 trusted_hash，别人的不碰；再列一次确认信任上了", async () => {
    const s = setup();
    const f = fakeCodex(s.path);
    const r = await trustCodexHook({ rpc: f.rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home });
    expect(r).toEqual({ ok: true, keys: [`${s.path}:permission_request:1:0`] });
    expect([...f.state.keys()]).toEqual([`${s.path}:permission_request:1:0`]);
    expect(f.calls.map((c) => c.method)).toEqual(["hooks/list", "config/batchWrite", "hooks/list"]);
    expect(f.calls[1]!.params.edits).toEqual([
      { keyPath: `hooks.state."${s.path}:permission_request:1:0".trusted_hash`, value: `sha256:${CODEX_CMD}|900`, mergeStrategy: "upsert" },
    ]);
  });

  test("已经信任 → 只列一次，不写", async () => {
    const s = setup();
    const f = fakeCodex(s.path);
    await trustCodexHook({ rpc: f.rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home });
    f.calls.length = 0;
    expect((await trustCodexHook({ rpc: f.rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home })).ok).toBe(true);
    expect(f.calls.map((c) => c.method)).toEqual(["hooks/list"]);
  });

  test("Codex 列不出我们那条（版本太旧）→ 失败，提示升级，不写 config.toml", async () => {
    const s = setup();
    const f = fakeCodex(s.path, { noHooks: true });
    const r = await trustCodexHook({ rpc: f.rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("版本太旧") });
    expect(r.ok ? "" : r.error).toContain("npm install -g @openai/codex@latest");
    expect(f.calls.map((c) => c.method)).toEqual(["hooks/list"]);
  });

  test("Codex 不认 hooks/list、写入失败、写了还是没信任 → 都返回失败原因", async () => {
    const s = setup();
    const a = await trustCodexHook({ rpc: fakeCodex(s.path, { failOn: "hooks/list" }).rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home });
    expect(a.ok).toBe(false);
    const b = await trustCodexHook({ rpc: fakeCodex(s.path, { failOn: "config/batchWrite" }).rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home });
    expect(b).toEqual({ ok: false, error: expect.stringContaining("让 Codex 信任钩子失败") });
    const c = await trustCodexHook({ rpc: fakeCodex(s.path, { ignoreWrites: true }).rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home });
    expect(c).toEqual({ ok: false, error: expect.stringContaining("仍显示没信任") });
  });

  test("路径里有引号 → keyPath 里转义", async () => {
    const d = tmp();
    const sub = join(d, 'we"ird');
    mkdirSync(sub);
    const path = join(sub, "hooks.json");
    expect(installHook(path, CODEX_CMD, join(d, "backup"), CODEX_TARGET)).toBeNull();
    const f = fakeCodex(path);
    expect((await trustCodexHook({ rpc: f.rpc, hooksPath: path, command: CODEX_CMD, backupDir: join(d, "backup"), home: d })).ok).toBe(true);
    expect(f.calls[1]!.params.edits[0].keyPath).toBe(`hooks.state."${path.replace(/"/g, '\\"')}:permission_request:0:0".trusted_hash`);
    expect(f.state.has(`${path}:permission_request:0:0`)).toBe(true);
  });

  test("写信任前备份 config.toml", async () => {
    const s = setup();
    writeFileSync(join(s.home, "config.toml"), 'model = "x"\n');
    await trustCodexHook({ rpc: fakeCodex(s.path).rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home });
    const b = readdirSync(s.backup).find((x) => x.startsWith("codex-config-"));
    expect(b).toBeDefined();
    expect(readFileSync(join(s.backup, b!), "utf8")).toBe('model = "x"\n');
  });

  test("撤销：删掉现在列出来的和以前记下的 key（值是 null），记录清空", async () => {
    const s = setup();
    const f = fakeCodex(s.path);
    await trustCodexHook({ rpc: f.rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home });
    f.state.set("/old/hooks.json:permission_request:0:0", "sha256:old");
    writeFileSync(join(s.backup, "codex-trusted.json"), JSON.stringify(["/old/hooks.json:permission_request:0:0", `${s.path}:permission_request:1:0`]));
    f.calls.length = 0;
    expect(await untrustCodexHook({ rpc: f.rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home })).toBeNull();
    expect(f.state.size).toBe(0);
    const edits = f.calls.find((c) => c.method === "config/batchWrite")!.params.edits;
    expect(edits.every((e: any) => e.value === null && e.mergeStrategy === "replace")).toBe(true);
    expect(existsSync(join(s.backup, "codex-trusted.json"))).toBe(false);
  });

  test("撤销时写入失败 → 返回原因（调用方照样卸 hooks.json）", async () => {
    const s = setup();
    const f = fakeCodex(s.path, { failOn: "config/batchWrite" });
    expect(await untrustCodexHook({ rpc: f.rpc, hooksPath: s.path, command: CODEX_CMD, backupDir: s.backup, home: s.home })).toContain("删信任记录失败");
  });

  test("listedHooks：结构不对的条目跳过，不抛", () => {
    expect(listedHooks(null)).toEqual([]);
    expect(listedHooks({ data: "x" })).toEqual([]);
    expect(listedHooks({ data: [{ hooks: [{ key: 1 }, null, "x"] }] })).toEqual([]);
  });
});

describe("HookManager：一个开关管三家", () => {
  function setup(installed: Partial<Record<Tool, boolean>>, f?: { failOn?: string; ignoreWrites?: boolean }) {
    const d = tmp();
    const claudeDir = join(d, "claude");
    const codexHome = join(d, "codex");
    mkdirSync(claudeDir);
    mkdirSync(codexHome);
    const claudePath = join(claudeDir, "settings.json");
    const codexPath = join(codexHome, "hooks.json");
    const fake = fakeCodex(codexPath, f);
    const bins = (t: Tool): BinInfo => (installed[t] ? { installed: true, path: `/bin/${t}` } : { installed: false });
    const m = new HookManager({
      bins,
      codexRpc: () => fake.rpc,
      claudePath,
      codexPath,
      claudeCommand: CLAUDE_CMD,
      codexCommand: CODEX_CMD,
      backupDir: join(d, "backup"),
    });
    return { m, d, claudePath, codexPath, codexHome, fake, installed };
  }

  test("三家都装了 → Claude、Codex 装上并信任，Antigravity 写不支持的原因", async () => {
    const s = setup({ claude: true, codex: true, antigravity: true });
    expect(await s.m.install()).toBeNull();
    const st = s.m.state();
    expect(st.installed).toBe(true);
    expect(st.tools.claude).toMatchObject({ installed: true, file: s.claudePath, command: CLAUDE_CMD });
    expect(st.tools.codex).toMatchObject({ installed: true, file: s.codexPath, command: CODEX_CMD });
    expect(st.tools.antigravity).toEqual({ installed: false, reason: AGY_UNSUPPORTED });
    expect(s.fake.state.size).toBe(1);
  });

  test("只装了 Claude → 只装 Claude，Codex 写没装、一次 codex 都不起", async () => {
    const s = setup({ claude: true });
    expect(await s.m.install()).toBeNull();
    expect(existsSync(s.codexPath)).toBe(false);
    expect(s.fake.calls).toEqual([]);
    const st = s.m.state();
    expect(st.tools.codex).toEqual({ installed: false, reason: "电脑上没装" });
    expect(st.tools.antigravity.reason).toBe("电脑上没装");
  });

  test("Codex 信任失败 → 它的 hooks.json 撤回原样，原因记下；Claude 照样装上，开关算打开", async () => {
    const s = setup({ claude: true, codex: true }, { failOn: "config/batchWrite" });
    const orig = JSON.stringify({ hooks: { Stop: [] } }, null, 2) + "\n";
    writeFileSync(s.codexPath, orig);
    expect(await s.m.install()).toBeNull();
    expect(readFileSync(s.codexPath, "utf8")).toBe(orig);
    const st = s.m.state();
    expect(st.tools.claude.installed).toBe(true);
    expect(st.tools.codex.installed).toBe(false);
    expect(st.tools.codex.reason).toContain("信任钩子失败");
  });

  test("Claude 的 settings.json 读不懂 → 一个字节不动，Codex 照装；两家都装不上才返回报错", async () => {
    const s = setup({ claude: true, codex: true });
    writeFileSync(s.claudePath, "{ 坏");
    expect(await s.m.install()).toBeNull();
    expect(readFileSync(s.claudePath, "utf8")).toBe("{ 坏");
    expect(s.m.state().tools.claude.reason).toContain("不是合法的 JSON");
    expect(s.m.state().tools.codex.installed).toBe(true);

    const t = setup({ claude: true, codex: true }, { failOn: "hooks/list" });
    writeFileSync(t.claudePath, "{ 坏");
    const err = await t.m.install();
    expect(err).toContain("Claude Code：");
    expect(err).toContain("Codex：");
    expect(existsSync(t.codexPath)).toBe(false);
  });

  test("一家都没装（也没有 Claude 的配置目录）→ 报错说先装", async () => {
    const s = setup({});
    rmSync(join(s.d, "claude"), { recursive: true });
    expect(await s.m.install()).toContain("没找到 Claude Code 或 Codex");
  });

  test("卸载 → 两家的文件逐字节回到装之前，Codex 的信任记录删掉", async () => {
    const s = setup({ claude: true, codex: true });
    const c0 = JSON.stringify({ model: "opus", hooks: { PermissionRequest: [{ matcher: "Bash", hooks: [{ type: "command", command: "/x" }] }] } }, null, 2) + "\n";
    const x0 = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo" }] }] } }, null, 4);
    writeFileSync(s.claudePath, c0);
    writeFileSync(s.codexPath, x0);
    expect(await s.m.install()).toBeNull();
    expect(s.fake.state.size).toBe(1);
    expect(await s.m.uninstall()).toBeNull();
    expect(readFileSync(s.claudePath, "utf8")).toBe(c0);
    expect(readFileSync(s.codexPath, "utf8")).toBe(x0);
    expect(s.fake.state.size).toBe(0);
    expect(s.m.state().installed).toBe(false);
  });

  test("Codex 后来卸了：卸载时不起 codex，照样从 hooks.json 删掉我们那条", async () => {
    const s = setup({ claude: true, codex: true });
    await s.m.install();
    s.installed.codex = false;
    s.fake.calls.length = 0;
    expect(await s.m.uninstall()).toBeNull();
    expect(s.fake.calls).toEqual([]);
    expect(existsSync(s.codexPath)).toBe(false);
  });

  test("ensure：后来才装的 Codex 补上；都装好了就什么都不做；cheap 时不为了确认信任起 codex", async () => {
    const s = setup({ claude: true });
    await s.m.install();
    s.installed.codex = true;
    await s.m.ensure(true);
    expect(s.m.state().tools.codex.installed).toBe(true);
    s.fake.calls.length = 0;
    await s.m.ensure(true);
    await s.m.ensure();
    expect(s.fake.calls).toEqual([]);

    // 重启后（不知道信任状态）：cheap 跳过，完整的会去确认
    const again = new HookManager({
      bins: (t) => (t === "antigravity" ? { installed: false } : { installed: true, path: `/bin/${t}` }),
      codexRpc: () => s.fake.rpc,
      claudePath: s.claudePath,
      codexPath: s.codexPath,
      claudeCommand: CLAUDE_CMD,
      codexCommand: CODEX_CMD,
      backupDir: join(s.d, "backup"),
    });
    await again.ensure(true);
    expect(s.fake.calls).toEqual([]);
    await again.ensure();
    expect(s.fake.calls.map((c) => c.method)).toEqual(["hooks/list"]);
  });

  test("ensure：钩子路径过时（小助手挪了位置）→ 重装成新命令，Codex 重新信任", async () => {
    const s = setup({ claude: true, codex: true });
    await s.m.install();
    const oldCodex = '"/old/TokenPet.app/tokenpet" hook permission codex';
    writeFileSync(s.codexPath, JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command: oldCodex, timeout: 900 }] }] } }));
    expect(s.m.state().tools.codex.stale).toBe(true);
    await s.m.ensure(true);
    expect(hookState(s.codexPath, CODEX_CMD)).toEqual({ installed: true, command: CODEX_CMD, stale: false });
    expect([...s.fake.state.values()]).toEqual([`sha256:${CODEX_CMD}|900`]);
  });

  test("ensure(cheap)：上次装失败的那家不反复试，完整的 ensure 才再试", async () => {
    const s = setup({ codex: true }, { failOn: "config/batchWrite" });
    rmSync(join(s.d, "claude"), { recursive: true });
    expect(await s.m.install()).toContain("信任钩子失败");
    s.fake.calls.length = 0;
    await s.m.ensure(true);
    expect(s.fake.calls).toEqual([]);
    await s.m.ensure();
    expect(s.fake.calls.length).toBeGreaterThan(0);
  });

  test("bins 抛错 → 当没装，不抛", async () => {
    const d = tmp();
    const m = new HookManager({
      bins: () => {
        throw new Error("炸了");
      },
      codexRpc: () => async () => [],
      claudePath: join(d, "nope", "settings.json"),
      codexPath: join(d, "nope2", "hooks.json"),
      backupDir: join(d, "backup"),
    });
    expect(m.state().installed).toBe(false);
    expect(await m.install()).toContain("没找到");
  });
});

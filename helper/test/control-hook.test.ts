// PermissionRequest 钩子：输入翻译、标准输出、settings.json 的安装卸载。每个用例用自己的临时目录
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approvalFromHook,
  HOOK_TIMEOUT_SEC,
  hookState,
  hookStdout,
  installHook,
  parseHookInput,
  uninstallHook,
} from "../src/control/hook";

// 本机 Claude Code 2.1.332 实际收到的钩子输入
const REAL = {
  session_id: "38c8c39b-2fa4-478b-9ae3-bff3211777c5",
  transcript_path: "/Users/x/.claude/projects/-Users-x-proj/38c8c39b.jsonl",
  cwd: "/Users/x/workspace/token-pet",
  permission_mode: "default",
  hook_event_name: "PermissionRequest",
  tool_name: "Write",
  tool_input: { file_path: "/tmp/a.txt", content: "hi" },
  permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
};

function hook(tool_name: string, tool_input: Record<string, unknown>) {
  const h = parseHookInput({ ...REAL, tool_name, tool_input });
  if (!h) throw new Error("解析失败");
  return approvalFromHook(h);
}

describe("钩子输入翻译", () => {
  test("Bash → 要运行命令，detail 是命令原文", () => {
    const a = hook("Bash", { command: "ls -la /tmp", description: "看看" });
    expect(a.title).toBe("要运行命令");
    expect(a.detail).toBe("ls -la /tmp");
    expect(a.kind).toBe("shell");
    expect(a.tool).toBe("Bash");
  });

  test("Write → 要改文件，detail 是路径加要写的内容（真实输入）", () => {
    const h = parseHookInput(REAL)!;
    const a = approvalFromHook(h);
    expect(a.title).toBe("要改文件");
    expect(a.detail).toBe("/tmp/a.txt\nhi");
    expect(a.kind).toBe("edit");
    expect(a.sessionKey).toBe("claude:38c8c39b-2fa4-478b-9ae3-bff3211777c5");
    expect(a.project).toBe("token-pet");
    expect(a.source).toBe("hook");
    expect(a.canAllowForSession).toBe(false);
  });

  test("B7 Write 只带前 30 行内容，后面写还有几行", () => {
    const content = Array.from({ length: 35 }, (_, i) => `第${i + 1}行`).join("\n");
    const lines = hook("Write", { file_path: "/p/a.txt", content }).detail.split("\n");
    expect(lines[0]).toBe("/p/a.txt");
    expect(lines.slice(1, 31)).toEqual(Array.from({ length: 30 }, (_, i) => `第${i + 1}行`));
    expect(lines[31]).toBe("…还有 5 行");
    expect(lines.length).toBe(32);
  });

  test("B7 Edit 带上旧 → 新（- 旧行，+ 新行）；MultiEdit 逐条接着写，合起来最多 30 行", () => {
    expect(hook("Edit", { file_path: "/p/a.ts", old_string: "let a = 1;\nlet b = 2;", new_string: "const a = 1;" }).detail).toBe(
      "/p/a.ts\n- let a = 1;\n- let b = 2;\n+ const a = 1;",
    );
    const multi = hook("MultiEdit", {
      file_path: "/p/b.ts",
      edits: [
        { old_string: "x", new_string: "y" },
        { old_string: "foo", new_string: "bar" },
      ],
    }).detail;
    expect(multi).toBe("/p/b.ts\n- x\n+ y\n- foo\n+ bar");
    const many = Array.from({ length: 20 }, (_, i) => ({ old_string: `o${i}`, new_string: `n${i}` }));
    const lines = hook("MultiEdit", { file_path: "/p/c.ts", edits: many }).detail.split("\n");
    expect(lines.length).toBe(32);
    expect(lines[30]).toBe("+ n14");
    expect(lines[31]).toBe("…还有 10 行");
  });

  test("复审 2 一行 100 万字的写入：不超过上限、很快返回；控制字符去掉（换行、制表符除外）", () => {
    const t0 = performance.now();
    const d = hook("Write", { file_path: "/p/big.txt", content: "a".repeat(1_000_000) }).detail;
    expect(performance.now() - t0).toBeLessThan(200);
    expect([...d].length).toBeLessThanOrEqual(2000);
    const e = hook("Edit", { file_path: "/p/a.ts", old_string: "x\u0000y\u001b[31m", new_string: "z\tw" }).detail;
    expect(e).not.toContain("\u0000");
    expect(e).not.toContain("\u001b");
    expect(e).toBe("/p/a.ts\n- xy[31m\n+ z w");
  });

  test("B7 内容里的密钥照样遮", () => {
    const d = hook("Write", { file_path: "/p/.env", content: "API_KEY=sk-abcdefgh12345678\nA=1" }).detail;
    expect(d).not.toContain("abcdefgh12345678");
    expect(d.startsWith("/p/.env\n")).toBe(true);
  });

  test("NotebookEdit 没有 file_path 就用 notebook_path", () => {
    expect(hook("NotebookEdit", { notebook_path: "/x/n.ipynb" }).detail).toBe("/x/n.ipynb");
  });

  test("WebFetch → 要访问网页，没有 url 用 query", () => {
    expect(hook("WebFetch", { url: "https://a.com" })).toMatchObject({ title: "要访问网页", detail: "https://a.com" });
    expect(hook("WebSearch", { query: "猫" })).toMatchObject({ title: "要访问网页", detail: "猫" });
  });

  test("浏览器工具没有 url/query → detail 回退成参数的 JSON，不是空的", () => {
    const a = hook("mcp__claude-in-chrome__javascript_tool", { action: "javascript_exec", text: "document.title" });
    expect(a.title).toBe("要访问网页");
    expect(a.detail).toBe('{"action":"javascript_exec","text":"document.title"}');
  });

  test("KillShell 没有 command → detail 回退成参数的 JSON", () => {
    const a = hook("KillShell", { shell_id: "abc" });
    expect(a.title).toBe("要运行命令");
    expect(a.detail).toBe('{"shell_id":"abc"}');
  });

  test("回退的 JSON 也遮密钥、截到 2000", () => {
    const a = hook("mcp__claude-in-chrome__form_input", { value: "API_KEY=sk-abcdefgh12345678", pad: "x ".repeat(5000) });
    expect(a.detail).not.toContain("abcdefgh12345678");
    expect([...a.detail].length).toBeLessThanOrEqual(2000);
  });

  test("不认识的工具 → 要用 X，detail 是参数的 JSON", () => {
    const a = hook("mcp__foo__bar", { a: 1, b: "x" });
    expect(a.title).toBe("要用 mcp__foo__bar");
    expect(a.detail).toBe('{"a":1,"b":"x"}');
    expect(a.kind).toBe("other");
  });

  test("命令 5 万字 → detail 不超过 2000 字", () => {
    const a = hook("Bash", { command: "echo " + "a b ".repeat(12500) });
    expect([...a.detail].length).toBeLessThanOrEqual(2000);
    expect([...a.detail].length).toBeGreaterThan(80); // 确认没用默认的 80
  });

  test("命令里有 API_KEY=sk-abcdefgh12345678 → detail 里没有 abcdefgh12345678", () => {
    const a = hook("Bash", { command: "API_KEY=sk-abcdefgh12345678 node run.js" });
    expect(a.detail).not.toContain("abcdefgh12345678");
  });

  test("多行命令保留换行，每行里的连续空白压成一个空格", () => {
    expect(hook("Bash", { command: "ls   -la\necho 第二行" }).detail).toBe("ls -la\necho 第二行");
    expect(hook("Bash", { command: "a\r\n\tb\t\tc" }).detail).toBe("a\n b c");
  });

  test("路径里的标准 UUID 原样显示", () => {
    const p = "/private/tmp/x/9bb74cb9-fcc2-4e27-b44d-2aeb4d2af57a/out/a.txt";
    expect(hook("Write", { file_path: p, content: "x" }).detail).toBe(`${p}\nx`);
    expect(hook("Bash", { command: `cat ${p.toUpperCase()}` }).detail).toBe(`cat ${p.toUpperCase()}`);
  });

  test("UUID 照旧放行，但 API_KEY=sk-… 和不是 UUID 的 40 位随机串仍被遮", () => {
    const rnd = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0";
    expect(rnd.length).toBe(40);
    const a = hook("Bash", { command: `API_KEY=sk-abcdefgh12345678 curl -d ${rnd}\nTOKEN=9bb74cb9-fcc2-4e27-b44d-2aeb4d2af57a x` });
    expect(a.detail).not.toContain("abcdefgh12345678");
    expect(a.detail).not.toContain(rnd);
    expect(a.detail).not.toContain("9bb74cb9-fcc2"); // KEY= 后面的值不管长什么样都遮
    expect(a.detail).toContain("\n");
  });

  test("换行不会被遮蔽规则吞掉：token 在行尾、下一行不被当成密钥", () => {
    expect(hook("Bash", { command: "echo token\nrm -rf /" }).detail).toBe("echo token\nrm -rf /");
    expect(hook("Bash", { command: "echo Bearer\nls" }).detail).toBe("echo Bearer\nls");
    expect(hook("Bash", { command: "API_KEY=\nls" }).detail).toBe("API_KEY=\nls");
    expect(hook("Bash", { command: "export SECRET:\nwhoami" }).detail).toBe("export SECRET:\nwhoami");
    expect(hook("Bash", { command: 'X_TOKEN="abc def" ls' }).detail).toBe("X_TOKEN=*** ls");
  });

  test("引号里的多行密钥：遮到闭合引号为止（跨行也遮），没闭合就遮到最后，宁可多遮不能漏", () => {
    expect(hook("Bash", { command: 'API_KEY="sk-abc\ndef12345678"' }).detail).toBe("API_KEY=***");
    expect(hook("Bash", { command: 'API_KEY="sk-abc\ndef12345678' }).detail).toBe("API_KEY=***");
    expect(hook("Bash", { command: "X=1\nPASSWORD='a b\nc d' ls" }).detail).toBe("X=1\nPASSWORD=*** ls");
    // 关键字和值之间的分隔仍不跨行
    expect(hook("Bash", { command: "echo token\nrm -rf /" }).detail).toBe("echo token\nrm -rf /");
  });

  test("密钥真在同一行 → 照旧遮，下一行原样", () => {
    const a = hook("Bash", { command: "curl -H 'Authorization: Bearer abc123secret' x\nAPI_KEY = hunter2zz\nls" });
    expect(a.detail).not.toContain("abc123secret");
    expect(a.detail).not.toContain("hunter2zz");
    expect(a.detail.split("\n")).toHaveLength(3);
    expect(a.detail.endsWith("\nls")).toBe(true);
  });

  test("UUID 放行只认正好一个 UUID：两个粘在一起、UUID 加随机尾巴都遮；路径里单独一段 UUID 原样", () => {
    const u = "9bb74cb9-fcc2-4e27-b44d-2aeb4d2af57a";
    const u2 = "38c8c39b-2fa4-478b-9ae3-bff3211777c5";
    expect(hook("Bash", { command: `echo ${u}${u2}` }).detail).toBe("echo ***");
    expect(hook("Bash", { command: `echo ${u}a1b2c3d4e5f6g7h8i9j0` }).detail).toBe("echo ***");
    expect(hook("Bash", { command: `cat /tmp/${u}/a.txt` }).detail).toBe(`cat /tmp/${u}/a.txt`);
  });

  test("redact 默认行为不变：换行照旧压成空格、UUID 照旧被遮", async () => {
    const { redact } = await import("../src/sessions/privacy");
    expect(redact("ls -la\necho 第二行")).toBe("ls -la echo 第二行");
    expect(redact("/x/9bb74cb9-fcc2-4e27-b44d-2aeb4d2af57a/a")).toBe("/x/***/a");
  });

  test("多行的 5 万字仍截到 2000", () => {
    const a = hook("Bash", { command: "echo 一行\n".repeat(7000) });
    expect([...a.detail].length).toBeLessThanOrEqual(2000);
    expect(a.detail).toContain("\n");
  });

  test("parseHookInput：缺 session_id 或 tool_name 返回 null；不是对象返回 null", () => {
    const { session_id, ...noSession } = REAL;
    const { tool_name, ...noTool } = REAL;
    expect(parseHookInput(noSession)).toBeNull();
    expect(parseHookInput(noTool)).toBeNull();
    expect(parseHookInput({ ...REAL, session_id: 3 })).toBeNull();
    expect(parseHookInput(null)).toBeNull();
    expect(parseHookInput("x")).toBeNull();
    expect(parseHookInput([REAL])).toBeNull();
    expect(parseHookInput(REAL)).toMatchObject({ session_id, tool_name, cwd: REAL.cwd, permission_mode: "default" });
  });

  test("parseHookInput：transcript_path 是字符串才带上", () => {
    expect(parseHookInput(REAL)!.transcript_path).toBe(REAL.transcript_path);
    expect("transcript_path" in parseHookInput({ ...REAL, transcript_path: 3 })!).toBe(false);
    const { transcript_path, ...noPath } = REAL;
    expect("transcript_path" in parseHookInput(noPath)!).toBe(false);
  });

  test("hookStdout 三种情况逐字输出", () => {
    expect(hookStdout({ decision: "allow" })).toBe(
      '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}',
    );
    expect(hookStdout({ decision: "deny", message: "手机上拒绝了" })).toBe(
      '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"手机上拒绝了"}}}',
    );
    expect(hookStdout({ decision: "none" })).toBe("");
  });
});

describe("settings.json 安装卸载", () => {
  const CMD = '"/Applications/TokenPet.app/Contents/MacOS/tokenpet-helper" hook permission';
  const CMD2 = '"/Users/x/Apps/TokenPet.app/Contents/MacOS/tokenpet-helper" hook permission';
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function setup(content?: string) {
    const dir = mkdtempSync(join(tmpdir(), "tp-hook-"));
    dirs.push(dir);
    const file = join(dir, "settings.json");
    const backup = join(dir, "backup");
    if (content !== undefined) writeFileSync(file, content);
    return { dir, file, backup, read: () => readFileSync(file, "utf8"), json: () => JSON.parse(readFileSync(file, "utf8")) };
  }
  const ours = (cmd = CMD) => ({ matcher: "*", hooks: [{ type: "command", command: cmd, timeout: HOOK_TIMEOUT_SEC }] });

  test("timeout 是 900 秒", () => {
    expect(HOOK_TIMEOUT_SEC).toBe(900);
  });

  test("文件不存在 → 安装后是合法 JSON，有且只有我们一条", () => {
    const s = setup();
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(s.json()).toEqual({ hooks: { PermissionRequest: [ours()] } });
    expect(existsSync(s.backup) ? readdirSync(s.backup).filter((f) => f.startsWith("claude-settings-")) : []).toEqual([]); // 原文件不存在不备份
    expect(hookState(s.file, CMD)).toEqual({ installed: true, command: CMD, stale: false });
  });

  test("已有别的 hooks（SessionStart）和别的字段 → 安装后它们原样还在", () => {
    const orig = {
      model: "opus",
      permissions: { allow: ["Bash(ls:*)"] },
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] },
    };
    const s = setup(JSON.stringify(orig, null, 2) + "\n");
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    const j = s.json();
    expect(j.model).toBe("opus");
    expect(j.permissions).toEqual(orig.permissions);
    expect(j.hooks.SessionStart).toEqual(orig.hooks.SessionStart);
    expect(j.hooks.PermissionRequest).toEqual([ours()]);
  });

  test("已有别人的 PermissionRequest 钩子 → 我们的追加在后面，别人的不动", () => {
    const other = { matcher: "Bash", hooks: [{ type: "command", command: "/usr/local/bin/guard hook permission" }] };
    const s = setup(JSON.stringify({ hooks: { PermissionRequest: [other] } }, null, 2));
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(s.json().hooks.PermissionRequest).toEqual([other, ours()]);
  });

  test("装两次 → 只有一条", () => {
    const s = setup("{}");
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    const once = s.read();
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(s.read()).toBe(once);
    expect(s.json().hooks.PermissionRequest).toHaveLength(1);
  });

  test("路径变了 → 命令被更新，仍然只有一条", () => {
    const s = setup("{}");
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(hookState(s.file, CMD2)).toEqual({ installed: true, command: CMD, stale: true });
    expect(installHook(s.file, CMD2, s.backup)).toBeNull();
    expect(s.json().hooks.PermissionRequest).toEqual([ours(CMD2)]);
    expect(hookState(s.file, CMD2)).toEqual({ installed: true, command: CMD2, stale: false });
  });

  test("开发时的命令路径里没有 tokenpet 也认得出", () => {
    const dev = '"/opt/bun" "/src/helper/src/cli.ts" hook permission';
    const s = setup("{}");
    expect(installHook(s.file, dev, s.backup)).toBeNull();
    expect(hookState(s.file, dev)).toEqual({ installed: true, command: dev, stale: false });
    expect(installHook(s.file, dev, s.backup)).toBeNull();
    expect(s.json().hooks.PermissionRequest).toHaveLength(1);
  });

  test("没装时 hookState 是未安装", () => {
    const s = setup();
    expect(hookState(s.file, CMD)).toEqual({ installed: false });
    writeFileSync(s.file, "{ 坏的");
    expect(hookState(s.file, CMD)).toEqual({ installed: false });
  });

  const base = {
    model: "opus",
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] },
    env: { A: "1" },
  };
  for (const [name, indent] of [
    ["2 空格", 2],
    ["4 空格", 4],
    ["tab", "\t"],
  ] as const) {
    test(`装完马上卸 → 和原文件逐字节一致（${name}）`, () => {
      const orig = JSON.stringify(base, null, indent) + "\n";
      const s = setup(orig);
      expect(installHook(s.file, CMD, s.backup)).toBeNull();
      expect(s.read()).toBe(JSON.stringify(s.json(), null, indent) + "\n"); // 装的时候也保持缩进
      expect(uninstallHook(s.file, s.backup)).toBeNull();
      expect(s.read()).toBe(orig);
    });
  }

  test("没有结尾换行的也保持没有", () => {
    const orig = JSON.stringify({ model: "opus" }, null, 2);
    const s = setup(orig);
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(s.read().endsWith("\n")).toBe(false);
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(s.read()).toBe(orig);
  });

  test("装完后用户加了别的字段再卸 → 用户加的还在，我们的没了", () => {
    const s = setup(JSON.stringify({ model: "opus" }, null, 2) + "\n");
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    const j = s.json();
    j.theme = "dark";
    j.hooks.PermissionRequest.unshift({ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] });
    j.hooks.Stop = [{ hooks: [{ type: "command", command: "say done" }] }];
    writeFileSync(s.file, JSON.stringify(j, null, 2) + "\n");
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(s.json()).toEqual({
      model: "opus",
      hooks: {
        PermissionRequest: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }],
        Stop: [{ hooks: [{ type: "command", command: "say done" }] }],
      },
      theme: "dark",
    });
    expect(hookState(s.file, CMD)).toEqual({ installed: false });
  });

  test("我们的钩子和别人的挤在同一条里 → 卸载只删我们那个", () => {
    const s = setup(
      JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command: "guard" }, ours().hooks[0]] }] } }),
    );
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(s.json()).toEqual({ hooks: { PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command: "guard" }] }] } });
  });

  for (const [name, content] of [
    ["文件不是合法 JSON", '{ "model": "opus", '],
    ["顶层是数组", "[1, 2]"],
    ["hooks 不是对象", '{ "hooks": [] }'],
    ["PermissionRequest 不是数组", '{ "hooks": { "PermissionRequest": {} } }'],
  ] as const) {
    test(`${name} → installHook 返回报错，文件逐字节没变，没有多出任何文件`, () => {
      const s = setup(content);
      const err = installHook(s.file, CMD, s.backup);
      expect(typeof err).toBe("string");
      expect(err!.length).toBeGreaterThan(0);
      expect(s.read()).toBe(content);
      const extra = readdirSync(s.dir).filter((f) => f !== "settings.json" && f !== "backup");
      expect(extra).toEqual([]);
      expect(existsSync(s.backup) ? readdirSync(s.backup) : []).toEqual([]);
      // 卸载同样不能动它
      expect(typeof uninstallHook(s.file, s.backup)).toBe("string");
      expect(s.read()).toBe(content);
      expect(readdirSync(s.dir).filter((f) => f !== "settings.json" && f !== "backup")).toEqual([]);
    });
  }

  test("只读的 settings.json → 安装返回报错，文件不变，不备份", () => {
    const orig = JSON.stringify({ model: "opus" }, null, 2) + "\n";
    const s = setup(orig);
    chmodSync(s.file, 0o444);
    const err = installHook(s.file, CMD, s.backup);
    expect(err).toContain("只读");
    expect(s.read()).toBe(orig);
    expect(statSync(s.file).mode & 0o777).toBe(0o444);
    expect(existsSync(s.backup)).toBe(false);
    expect(readdirSync(s.dir)).toEqual(["settings.json"]);
  });

  test("只读的 settings.json → 卸载返回报错，文件不变", () => {
    const s = setup("{}");
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    const installed = s.read();
    chmodSync(s.file, 0o444);
    expect(uninstallHook(s.file, s.backup)).toContain("只读");
    expect(s.read()).toBe(installed);
    expect(statSync(s.file).mode & 0o777).toBe(0o444);
    expect(readdirSync(s.dir).sort()).toEqual(["backup", "settings.json"]);
  });

  test("第一次安装产生了备份，内容等于原文件", () => {
    const orig = JSON.stringify({ model: "opus" }, null, 2) + "\n";
    const s = setup(orig);
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    const files = readdirSync(s.backup);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^claude-settings-.+\.json$/);
    expect(readFileSync(join(s.backup, files[0]!), "utf8")).toBe(orig);
    // 已经装好再装一次什么也不写，也不再备份
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(readdirSync(s.backup)).toHaveLength(1);
    // 写完没有留下临时文件
    expect(readdirSync(s.dir).sort()).toEqual(["backup", "settings.json"]);
  });

  test("卸载一个没装过的 → 返回 null，文件不变", () => {
    const orig = JSON.stringify({ hooks: { PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command: "guard" }] }] } }, null, 4);
    const s = setup(orig);
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(s.read()).toBe(orig);
    const none = setup();
    expect(uninstallHook(none.file, none.backup)).toBeNull();
    expect(existsSync(none.file)).toBe(false);
  });

  test("目录在、文件不存在 → 装 → 卸 → 文件不存在，目录里没留下东西", () => {
    const s = setup();
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(existsSync(s.file)).toBe(true);
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(existsSync(s.file)).toBe(false);
    expect(readdirSync(s.dir).filter((f) => f !== "backup")).toEqual([]);
    expect(existsSync(s.backup) ? readdirSync(s.backup) : []).toEqual([]);
  });

  test("文件是我们新建的，路径变了又装一次 → 卸了仍然删掉文件", () => {
    const s = setup();
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(installHook(s.file, CMD2, s.backup)).toBeNull();
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(existsSync(s.file)).toBe(false);
  });

  test("文件是我们新建的，但用户后来加了别的字段 → 卸载保留文件和用户的字段", () => {
    const s = setup();
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    const j = s.json();
    j.model = "opus";
    writeFileSync(s.file, JSON.stringify(j, null, 2) + "\n");
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(s.json()).toEqual({ model: "opus" });
  });

  test("配置目录不存在 → 安装报错，什么都没建", () => {
    const s = setup();
    const missing = join(s.dir, "no-such", ".claude");
    const file = join(missing, "settings.json");
    const err = installHook(file, CMD, s.backup);
    expect(err).toBe(`没找到 Claude Code 的配置目录（${missing}），先运行一次 claude`);
    expect(existsSync(join(s.dir, "no-such"))).toBe(false);
    expect(existsSync(s.backup)).toBe(false);
  });

  test("原文件是 {} → 装 → 卸 → 仍是原来那个 {} 文件", () => {
    const s = setup("{}");
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(existsSync(s.file)).toBe(true);
    expect(s.read()).toBe("{}");
  });

  test("我们的条目有两条（开发态 token-pet 路径 + 安装版）→ 装完只剩一条且是当前命令，别人的不动", () => {
    const devCmd = '"/Users/x/.bun/bin/bun" "/Users/x/workspace/token-pet/helper/src/cli.ts" hook permission';
    const other = { matcher: "Bash", hooks: [{ type: "command", command: "/usr/local/bin/guard hook permission" }] };
    const s = setup(
      JSON.stringify(
        {
          hooks: {
            PermissionRequest: [
              ours(devCmd),
              other,
              { matcher: "*", hooks: [{ type: "command", command: "echo mine" }, { type: "command", command: CMD2, timeout: HOOK_TIMEOUT_SEC }] },
            ],
          },
        },
        null,
        2,
      ),
    );
    expect(hookState(s.file, CMD)).toMatchObject({ installed: true, stale: true });
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(s.json().hooks.PermissionRequest).toEqual([ours(CMD), other, { matcher: "*", hooks: [{ type: "command", command: "echo mine" }] }]);
    // 已经收拢好了，再装一次什么也不写
    const once = s.read();
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(s.read()).toBe(once);
    // 当前命令已经在，但还有一条旧的 → 也要收拢
    const j = s.json();
    j.hooks.PermissionRequest.push(ours(devCmd));
    writeFileSync(s.file, JSON.stringify(j, null, 2));
    expect(hookState(s.file, CMD)).toEqual({ installed: true, command: CMD, stale: true }); // 多条也算过时，启动时会重装收拢
    expect(installHook(s.file, CMD, s.backup)).toBeNull();
    expect(s.json().hooks.PermissionRequest).toEqual([ours(CMD), other, { matcher: "*", hooks: [{ type: "command", command: "echo mine" }] }]);
  });

  test("路径里是 token-pet 的开发态命令也算我们的，卸载时一起删", () => {
    const devCmd = '"/opt/bun" "/Users/x/Token-Pet/helper/src/cli.ts" hook permission';
    const s = setup(JSON.stringify({ hooks: { PermissionRequest: [ours(devCmd)] }, model: "opus" }));
    expect(uninstallHook(s.file, s.backup)).toBeNull();
    expect(s.json()).toEqual({ model: "opus" });
  });
});

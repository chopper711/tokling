// 找 claude / codex 可执行文件和版本；手机能选的项目清单
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _resetBinCache, binInfo, parseVersion } from "../src/control/bins";
import { canonDir, listProjects, projectId, projectsFor, RecentDirs } from "../src/control/projects";
import { resolveProject } from "../src/control/projects";

describe("parseVersion", () => {
  test("认出 claude 和 codex 的版本输出", () => {
    expect(parseVersion("2.1.332 (Claude Code)")).toBe("2.1.332");
    expect(parseVersion("codex-cli 0.169.0\n")).toBe("0.169.0");
  });
  test("认不出返回 undefined", () => {
    expect(parseVersion("")).toBeUndefined();
    expect(parseVersion("command not found")).toBeUndefined();
  });
});

describe("binInfo", () => {
  beforeEach(() => _resetBinCache());

  test("找不到 → 没装", () => {
    let ran = 0;
    const info = binInfo("claude", { find: () => null, run: () => { ran++; return ""; }, now: () => 0 });
    expect(info).toEqual({ installed: false });
    expect(ran).toBe(0);
  });

  test("找到 → 带路径和版本", () => {
    const info = binInfo("codex", { find: (c) => `/opt/bin/${c}`, run: () => "codex-cli 0.169.0", now: () => 0 });
    expect(info).toEqual({ installed: true, path: "/opt/bin/codex", version: "0.169.0" });
  });

  test("10 分钟内第二次不再跑，过了再跑；按工具分开缓存", () => {
    let ran = 0;
    let t = 1_000;
    const deps = { find: (c: string) => `/bin/${c}`, run: () => { ran++; return "2.1.332 (Claude Code)"; }, now: () => t };
    binInfo("claude", deps);
    t += 9 * 60_000;
    expect(binInfo("claude", deps).version).toBe("2.1.332");
    expect(ran).toBe(1);
    binInfo("codex", deps);
    expect(ran).toBe(2);
    t += 2 * 60_000;
    binInfo("claude", deps);
    expect(ran).toBe(3);
  });

  test("run 抛错 → 装了但没有版本", () => {
    const info = binInfo("claude", { find: () => "/bin/claude", run: () => { throw new Error("超时"); }, now: () => 0 });
    expect(info).toEqual({ installed: true, path: "/bin/claude" });
  });
});

describe("listProjects", () => {
  const all = () => true;

  test("合并去重，按最近使用排序，extra 里没用过的排最后", () => {
    const ps = listProjects({
      recent: [
        { cwd: "/w/old", at: "2026-11-20T00:00:00Z" },
        { cwd: "/w/new", at: "2026-11-25T00:00:00Z" },
        { cwd: "/w/old/", at: "2026-11-22T00:00:00Z" },
      ],
      extra: ["/w/extra", "/w/new"],
      hidden: [],
      exists: all,
    });
    expect(ps.map((p) => p.path)).toEqual(["/w/new", "/w/old", "/w/extra"]);
    expect(ps[1]!.lastUsedAt).toBe("2026-11-22T00:00:00Z");
    expect(ps[2]!.lastUsedAt).toBeUndefined();
    expect(ps.map((p) => p.name)).toEqual(["new", "old", "extra"]);
  });

  test("B13 时间解析不了的 at 当作缺失：照样列出，不带 lastUsedAt，排在有时间的后面", () => {
    const ps = listProjects({
      recent: [
        { cwd: "/w/bad", at: "不是时间" },
        { cwd: "/w/good", at: "2026-11-20T00:00:00Z" },
        { cwd: "/w/good", at: "乱写" },
      ],
      extra: [],
      hidden: [],
      exists: () => true,
    });
    expect(ps.map((p) => [p.name, p.lastUsedAt])).toEqual([
      ["good", "2026-11-20T00:00:00Z"],
      ["bad", undefined],
    ]);
  });

  test("复审 1 隐藏按真实路径比较：链接写法的候选被真实路径隐藏、真实路径的候选被链接隐藏；同一目录两种写法只留一条", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "tp-canon-")));
    try {
      const real = join(base, "real");
      mkdirSync(real);
      const link = join(base, "link");
      symlinkSync(real, link);
      const list = (recent: string[], hidden: string[]) =>
        listProjects({ recent: recent.map((cwd, i) => ({ cwd, at: `2026-11-2${i}T00:00:00Z` })), extra: [], hidden });
      expect(list([link], [])).toHaveLength(1);
      expect(list([link], [real])).toEqual([]);
      expect(list([real], [link])).toEqual([]);
      const both = list([link, real], []);
      expect(both).toHaveLength(1);
      expect(both[0]!.lastUsedAt).toBe("2026-11-21T00:00:00Z");
      expect(canonDir(link)).toBe(real);
      expect(canonDir("/没有/这个/../目录")).toBe("/没有/目录");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("隐藏的和不存在的目录不出现", () => {
    const ps = listProjects({
      recent: [{ cwd: "/w/a", at: "2026-11-25T00:00:00Z" }, { cwd: "/w/gone", at: "2026-11-25T00:00:00Z" }],
      extra: ["/w/b"],
      hidden: ["/w/a/", "/w/b"],
      exists: (p) => p !== "/w/gone",
    });
    expect(ps).toEqual([]);
  });

  test("最后一段同名时带上一级目录", () => {
    const ps = listProjects({
      recent: [{ cwd: "/x/a/app", at: "2026-11-25T00:00:00Z" }, { cwd: "/x/b/app", at: "2026-11-24T00:00:00Z" }],
      extra: ["/x/solo"],
      hidden: [],
      exists: all,
    });
    expect(ps.map((p) => p.name)).toEqual(["a/app", "b/app", "solo"]);
  });

  test("id 和 projectId 一致", () => {
    const [p] = listProjects({ recent: [], extra: ["/w/a"], hidden: [], exists: all });
    expect(p!.id).toBe(projectId("/w/a"));
  });
});

describe("projectId / resolveProject", () => {
  test("id 稳定、16 位十六进制、不含路径原文", () => {
    const id = projectId("/Users/me/secret-project");
    expect(id).toBe(projectId("/Users/me/secret-project"));
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(id).not.toContain("secret");
    expect(projectId("/Users/me/other")).not.toBe(id);
  });

  test("按 id 找项目，找不到返回 null", () => {
    const ps = listProjects({ recent: [], extra: ["/w/a", "/w/b"], hidden: [], exists: () => true });
    expect(resolveProject(projectId("/w/b"), ps)?.path).toBe("/w/b");
    expect(resolveProject("0000000000000000", ps)).toBeNull();
  });
});

describe("RecentDirs：见过的目录落盘", () => {
  const DAY = 24 * 3600e3;
  const T = Date.parse("2026-11-26T12:00:00Z");
  let dir = "";
  beforeEach(() => {
    // macOS 的临时目录经过符号链接（/var → /private/var），清单里给的是真实路径
    dir = realpathSync(mkdtempSync(join(tmpdir(), "tp-recent-")));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const iso = (ms: number) => new Date(ms).toISOString();

  test("B13 note 的键先 resolve：/a/ 和 /a/x/.. 算同一个", () => {
    const r = new RecentDirs(join(dir, "f.json"), () => T);
    r.note([{ cwd: "/a/", at: iso(T - DAY) }, { cwd: "/a/x/..", at: iso(T - DAY / 2) }]);
    expect(r.list()).toEqual([{ cwd: "/a", at: iso(T - DAY / 2) }]);
  });

  test("合并同一路径留最新的 at；文件 0600；重启后还在", () => {
    const file = join(dir, "control-recent-projects.json");
    const r = new RecentDirs(file, () => T);
    r.note([{ cwd: "/a", at: iso(T - 2 * DAY) }, { cwd: "/b", at: iso(T - DAY) }]);
    r.note([{ cwd: "/a", at: iso(T - DAY / 2) }, { cwd: "/a", at: iso(T - 3 * DAY) }]);
    expect(r.list()).toEqual(expect.arrayContaining([{ cwd: "/a", at: iso(T - DAY / 2) }, { cwd: "/b", at: iso(T - DAY) }]));
    expect(r.list()).toHaveLength(2);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = new RecentDirs(file, () => T);
    expect(again.list()).toEqual(r.list());
  });

  test("31 天前的被清掉；最多留 200 条（留最新的）", () => {
    const r = new RecentDirs(join(dir, "f.json"), () => T);
    r.note([{ cwd: "/old", at: iso(T - 31 * DAY) }, { cwd: "/new", at: iso(T - 29 * DAY) }]);
    expect(r.list().map((x) => x.cwd)).toEqual(["/new"]);
    r.note(Array.from({ length: 250 }, (_, i) => ({ cwd: `/d${i}`, at: iso(T - i * 1000) })));
    const l = r.list();
    expect(l).toHaveLength(200);
    expect(l.map((x) => x.cwd)).toContain("/d0");
    expect(l.map((x) => x.cwd)).not.toContain("/d249");
  });

  test("没变化不写盘；文件损坏按空处理", () => {
    const file = join(dir, "f.json");
    const r = new RecentDirs(file, () => T);
    r.note([]);
    expect(existsSync(file)).toBe(false);
    r.note([{ cwd: "/a", at: iso(T) }]);
    const before = statSync(file).mtimeMs;
    writeFileSync(file + ".mark", "");
    r.note([{ cwd: "/a", at: iso(T - 1000) }]);
    expect(statSync(file).mtimeMs).toBe(before);
    writeFileSync(file, "{坏的");
    expect(new RecentDirs(file, () => T).list()).toEqual([]);
    writeFileSync(file, JSON.stringify([{ cwd: 1 }, { cwd: "/ok", at: iso(T) }, null]));
    expect(new RecentDirs(file, () => T).list()).toEqual([{ cwd: "/ok", at: iso(T) }]);
  });

  test("projectsFor：记过的目录在追踪器里消失后仍在清单里；隐藏照旧过滤；总开关关着不写文件", () => {
    const file = join(dir, "control-recent-projects.json");
    const p1 = join(dir, "p1");
    const p2 = join(dir, "p2");
    mkdirSync(p1);
    mkdirSync(p2);
    const store = new RecentDirs(file, () => T);
    const off = projectsFor({ enabled: false, store, current: [{ cwd: p1, at: iso(T) }], extra: [], hidden: [] });
    expect(off.map((x) => x.path)).toEqual([p1]);
    expect(existsSync(file)).toBe(false);
    projectsFor({ enabled: true, store, current: [{ cwd: p1, at: iso(T) }, { cwd: p2, at: iso(T - 1000) }], extra: [], hidden: [] });
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(2);
    const later = projectsFor({ enabled: true, store: new RecentDirs(file, () => T), current: [], extra: [], hidden: [p2] });
    expect(later.map((x) => x.path)).toEqual([p1]);
    expect(later[0]!.lastUsedAt).toBe(iso(T));
  });
});

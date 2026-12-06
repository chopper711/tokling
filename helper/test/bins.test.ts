// binInfo 和 whichAll：多版本选最新、查不到版本的排后面、软链接去重、augmentedPath 顺序
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { augmentedPath, whichAll } from "../src/config";
import { _resetBinCache, binInfo, newerBin } from "../src/control/bins";

const dirs: string[] = [];
afterEach(() => {
  _resetBinCache();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("binInfo 多候选选版本", () => {
  test("多个候选选版本号最高的，同时记下被跳过的 PATH 第一个旧版", () => {
    const info = binInfo("claude", {
      findAll: () => ["/opt/homebrew/bin/claude", "/Users/u/.local/bin/claude"],
      run: (p) => (p.includes("homebrew") ? "2.1.236 (Claude Code)" : "2.1.332 (Claude Code)"),
      real: (p) => p,
      exists: () => false,
    });
    expect(info).toEqual({
      installed: true,
      path: "/Users/u/.local/bin/claude",
      version: "2.1.332",
      skipped: { path: "/opt/homebrew/bin/claude", version: "2.1.236" },
    });
  });

  test("选中的本来就是 PATH 里第一个时，不带 skipped", () => {
    const info = binInfo("claude", {
      findAll: () => ["/Users/u/.local/bin/claude", "/opt/homebrew/bin/claude"],
      run: (p) => (p.includes("homebrew") ? "2.1.236 (Claude Code)" : "2.1.332 (Claude Code)"),
      real: (p) => p,
      exists: () => false,
    });
    expect(info).toEqual({
      installed: true,
      path: "/Users/u/.local/bin/claude",
      version: "2.1.332",
    });
  });

  test("版本号查不到的排在后面；都查不到时保持原顺序", () => {
    const info = binInfo("claude", {
      findAll: () => ["/opt/homebrew/bin/claude", "/Users/u/.local/bin/claude"],
      run: (p) => {
        if (p.includes("homebrew")) throw new Error("超时");
        return "2.1.332 (Claude Code)";
      },
      real: (p) => p,
      exists: () => false,
    });
    expect(info).toEqual({
      installed: true,
      path: "/Users/u/.local/bin/claude",
      version: "2.1.332",
      skipped: { path: "/opt/homebrew/bin/claude" },
    });

    _resetBinCache();
    const unknown = binInfo("claude", {
      findAll: () => ["/a/claude", "/b/claude"],
      run: () => "no-semver-here",
      real: (p) => p,
      exists: () => false,
    });
    expect(unknown).toEqual({ installed: true, path: "/a/claude" });
  });

  test("版本相同时保持原来的先后顺序，不报 skipped", () => {
    const info = binInfo("claude", {
      findAll: () => ["/first/claude", "/second/claude"],
      run: () => "2.1.332 (Claude Code)",
      real: (p) => p,
      exists: () => false,
    });
    expect(info).toEqual({ installed: true, path: "/first/claude", version: "2.1.332" });
  });

  test("软链接指向同一个真实文件时去重，不重复跑 --version", () => {
    const ran: string[] = [];
    const info = binInfo("claude", {
      findAll: () => ["/a/claude", "/b/claude"],
      real: () => "/real/claude-2.1.332",
      run: (p) => {
        ran.push(p);
        return "2.1.332 (Claude Code)";
      },
      exists: () => false,
    });
    expect(ran).toEqual(["/a/claude"]);
    expect(info).toEqual({ installed: true, path: "/a/claude", version: "2.1.332" });
  });

  test("真实文件系统的软链接也能按真实路径去重", () => {
    const dir = mkdtempSync(join(tmpdir(), "tp-bins-"));
    dirs.push(dir);
    const target = join(dir, "real-claude");
    const link1 = join(dir, "link1");
    const link2 = join(dir, "link2");
    writeFileSync(target, "#!/bin/sh\n");
    symlinkSync(target, link1);
    symlinkSync(target, link2);
    const ran: string[] = [];
    const info = binInfo("claude", {
      findAll: () => [link1, link2],
      run: (p) => {
        ran.push(p);
        return "2.1.332 (Claude Code)";
      },
      exists: () => false,
    });
    expect(ran).toEqual([link1]);
    expect(info.path).toBe(link1);
  });

  test("newerBin 判断小助手用的版本是否落后于本机其它候选", () => {
    expect(newerBin("claude", { installed: true, version: "2.1.236", newer: "2.1.332" })).toEqual({ version: "2.1.236", newer: "2.1.332" });
    expect(newerBin("claude", { installed: true, version: "2.1.332", skipped: { path: "/old/claude", version: "2.1.236" } })).toBeUndefined();
    // 缓存期间本机装了更高版本，rescan 能扫出来
    expect(
      newerBin(
        "claude",
        { installed: true, path: "/opt/homebrew/bin/claude", version: "2.1.236" },
        {
          rescan: true,
          findAll: () => ["/opt/homebrew/bin/claude", "/Users/u/.local/bin/claude"],
          run: (p) => (p.includes("homebrew") ? "2.1.236 (Claude Code)" : "2.1.332 (Claude Code)"),
          real: (p) => p,
          exists: () => false,
        },
      ),
    ).toEqual({ version: "2.1.236", newer: "2.1.332" });
  });
});

describe("augmentedPath 和 whichAll", () => {
  test("macOS/Linux 下 augmentedPath 里 ~/.local/bin 排在 /opt/homebrew/bin 前面", () => {
    if (process.platform === "win32") return;
    const saved = process.env.PATH;
    process.env.PATH = "/usr/bin:/bin";
    try {
      const parts = augmentedPath().split(delimiter);
      const localIdx = parts.indexOf(join(homedir(), ".local/bin"));
      const brewIdx = parts.indexOf("/opt/homebrew/bin");
      expect(localIdx).toBeGreaterThanOrEqual(0);
      expect(brewIdx).toBeGreaterThanOrEqual(0);
      expect(localIdx).toBeLessThan(brewIdx);
    } finally {
      process.env.PATH = saved;
    }
  });

  test("whichAll 返回 PATH 里所有命中的路径", () => {
    const d1 = mkdtempSync(join(tmpdir(), "tp-w1-"));
    const d2 = mkdtempSync(join(tmpdir(), "tp-w2-"));
    dirs.push(d1, d2);
    const name = "tokling-fake-tool-xyz";
    writeFileSync(join(d1, name), "");
    writeFileSync(join(d2, name), "");
    const saved = process.env.PATH;
    process.env.PATH = [d1, d2, d1].join(delimiter);
    try {
      expect(whichAll(name)).toEqual([join(d1, name), join(d2, name)]);
    } finally {
      process.env.PATH = saved;
    }
  });
});

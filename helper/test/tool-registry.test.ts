// 工具登记表：老三家的名字、颜色、能力和改动前写死的值一致；找命令按候选顺序、能过滤掉同名的别家命令
import { afterEach, expect, test } from "bun:test";
import { isTool, REGISTRY, toolDef, toolName } from "../src/control/registry";
import { _resetBinCache, binInfo } from "../src/control/bins";
import { TOOL_NAME, TOOLS } from "../src/types";

afterEach(() => _resetBinCache());

test("顺序和 id：先只有老三家", () => {
  expect(REGISTRY.map((d) => d.id).slice(0, 3)).toEqual(["claude", "codex", "antigravity"]);
  expect([...TOOLS].slice(0, 3)).toEqual(["claude", "codex", "antigravity"]);
});

test("名字、颜色、能力和 iOS 现在写死的一致", () => {
  const c = toolDef("claude")!, x = toolDef("codex")!, a = toolDef("antigravity")!;
  expect([c.name, x.name, a.name]).toEqual(["Claude Code", "Codex", "Antigravity"]);
  expect([c.color, x.color, a.color]).toEqual(["#FF8A3D", "#2EE6C9", "#8B7CFF"]);
  expect([c.canFork, x.canFork, a.canFork]).toEqual([true, false, false]);
  expect([c.listWhenMissing, x.listWhenMissing, a.listWhenMissing]).toEqual([true, true, false]);
  expect([c.resumeCommand, x.resumeCommand, a.resumeCommand]).toEqual(["claude --resume {id}", "codex resume {id}", "agy --conversation {id}"]);
  expect([c.kind, x.kind, a.kind]).toEqual(["claude", "codex", "acp"]);
  expect(a.acp).toEqual({ args: ["acp"], env: { AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "1" }, modes: { ask: "default", edits: "accept-edits", bypass: "auto" }, allowAlwaysPersistent: true });
  expect(TOOL_NAME.codex).toBe("Codex");
  expect(c.install().command).toBe("npm install -g @anthropic-ai/claude-code");
  expect(a.install().command).toBeUndefined();
});

test("不认识的工具：名字退回 id，不算合法", () => {
  expect(toolName("nope")).toBe("nope");
  expect(isTool("nope")).toBe(false);
  expect(isTool("codex")).toBe(true);
});

test("找命令：第一个候选没有就用第二个", () => {
  const d = toolDef("claude")!;
  const saved = d.commands;
  (d as any).commands = ["claude-missing", "claude"];
  try {
    const info = binInfo("claude", { find: (c) => (c === "claude" ? "/bin/claude" : null), run: () => "2.0.1 (Claude Code)" });
    expect(info).toEqual({ installed: true, path: "/bin/claude", version: "2.0.1" });
  } finally {
    (d as any).commands = saved;
  }
});

test("找命令：accepts 认不出来的同名命令跳过", () => {
  const d = toolDef("codex")!;
  (d as any).accepts = (out: string) => !/grok/i.test(out);
  try {
    const info = binInfo("codex", { find: () => "/bin/codex", run: () => "grok 1.0.0" });
    expect(info.installed).toBe(false);
  } finally {
    delete (d as any).accepts;
  }
});

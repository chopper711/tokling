// 各处按工具登记表接线：临时登记一个假的 ACP 工具，看驱动、模型清单、项目、钩子状态、会话来源名字都认它
import { afterEach, beforeEach, expect, test } from "bun:test";
import { _setRegistryForTest, REGISTRY, type ToolDef } from "../src/control/registry";
import { makeDrivers } from "../src/server";
import { Models } from "../src/control/models";
import { projectsOfTool, type Project } from "../src/control/projects";
import { clientName, makePcLog } from "../src/control/pc-log";
import { HookManager } from "../src/control/hook-manager";
import { acpConfig } from "../src/control/acp";
import { withLang } from "../src/i18n";

const FAKE: ToolDef = {
  id: "fakeacp",
  name: "FakeAgent",
  color: "#123456",
  listWhenMissing: false,
  kind: "acp",
  commands: ["fakeagent"],
  acp: { args: ["serve"], modes: { ask: "a", edits: "e" }, modelConfigId: "mdl", effortConfigId: "eff" },
  canFork: false,
  install: () => ({ before: "装", after: "登" }),
  loginHint: () => "去终端运行 fakeagent login",
};

let restore = () => {};
beforeEach(() => {
  restore = _setRegistryForTest([...REGISTRY, FAKE]);
});
afterEach(() => restore());

test("驱动：登记表里的 ACP 工具都有驱动", () => {
  const d = makeDrivers(() => ({ installed: false }));
  expect(Object.keys(d)).toEqual(["claude", "codex", "antigravity", "grok", "cursor", "fakeacp"]);
  expect(d.fakeacp?.tool).toBe("fakeacp");
});

test("ACP 配置：参数、环境变量、模式、配置项 id 都从登记表来", () => {
  const cfg = acpConfig(FAKE, () => "/bin/fakeagent", { PATH: "/x" });
  expect(cfg.args).toEqual(["serve"]);
  expect(cfg.modes).toEqual({ ask: "a", edits: "e" });
  expect(cfg.modelConfigId).toBe("mdl");
  expect(cfg.effortConfigId).toBe("eff");
  expect(cfg.env.PATH).toBe("/x");
  const agy = acpConfig(REGISTRY.find((d) => d.id === "antigravity")!, () => null, {});
  expect([agy.modelConfigId, agy.effortConfigId]).toEqual(["model", "thought_level"]);
  expect(agy.env.AGY_ACP_FORCE_FILE_STORAGE).toBe("1");
});

test("模型清单没登录：提示用登记表的 loginHint", async () => {
  const m = new Models({ fetch: { fakeacp: async () => { throw new Error("not logged in"); } } });
  const list = await withLang("zh", () => m.get("fakeacp"));
  expect(list.error).toBe("去终端运行 fakeagent login");
});

test("项目：没有任何项目记着这个 ACP 工具时，列出全部项目", () => {
  const ps: Project[] = [
    { id: "1", name: "a", path: "/a", tools: ["claude"] },
    { id: "2", name: "b", path: "/b", tools: [], manual: true },
  ];
  expect(projectsOfTool(ps, "fakeacp").map((p) => p.name)).toEqual(["a", "b"]);
  // 老规矩不变：Antigravity 照旧只列用过的 + 手动加的
  expect(projectsOfTool(ps, "antigravity").map((p) => p.name)).toEqual(["b"]);
});

test("会话来源名字：不认识开法的工具叫“电脑上的 X”", () => {
  expect(withLang("zh", () => clientName("fakeacp", "terminal"))).toBe("电脑上的 FakeAgent");
});

test("ACP 工具的会话文件不读：一律当作没开着", () => {
  const log = makePcLog({ enabled: () => true });
  expect(log.client("fakeacp", "id", "/tmp")).toBe("unknown");
});

test("钩子状态：登记表里每个工具都有一项，ACP 工具统一给不支持的原因", () => {
  const h = new HookManager({ bins: (t) => ({ installed: t === "fakeacp" }), codexRpc: () => async () => [] as any, claudePath: "/nonexistent/a.json", codexPath: "/nonexistent/b.json" });
  const s = h.state();
  expect(Object.keys(s.tools)).toEqual(["claude", "codex", "antigravity", "grok", "cursor", "fakeacp"]);
  expect(s.tools.fakeacp!.installed).toBe(false);
  expect(s.tools.fakeacp!.reason).toBeTruthy();
});

// 遥控状态里下发的有序工具名单：字段、顺序、只发装了的或没装也要列的、文案跟请求语言、ACP 能力决定有没有历史
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Audit } from "../src/control/audit";
import { Control } from "../src/control/index";
import { _setRegistryForTest, REGISTRY } from "../src/control/registry";
import { buildToolList, capsFromInit } from "../src/control/tool-list";
import { withLang } from "../src/i18n";
import type { Config, PairedDevice } from "../src/config";

let restore = () => {};
afterEach(() => restore());

const dev: PairedDevice = { id: "d1", token: "tok", name: "手机", pairedAt: new Date().toISOString() };
function control(installed: Record<string, boolean>) {
  const cfg = {
    hostId: "h", hostName: "电脑", port: 0, devices: [dev], apiKeys: {}, monthlyPriceUSD: {}, plans: {}, enabled: {}, refreshMinutes: 10, contentLevel: "project",
    control: { enabled: true, hook: false, extraProjects: [], hiddenProjects: [] },
  } as unknown as Config;
  return new Control({
    cfg, save: () => {}, hostName: "电脑", confirm: async () => "deny", onSessionEvent: () => () => {},
    audit: new Audit(join(mkdtempSync(join(tmpdir(), "tl-")), "a.log")),
    hook: { state: () => ({ installed: false }), install: () => null, uninstall: () => null },
    bins: (t) => ({ installed: !!installed[t], ...(installed[t] ? { version: "1.2.3", path: "/secret/path" } : {}) }),
  } as any);
}

test("字段齐全、顺序固定、没装又不用列的不发", () => {
  const list = withLang("zh", () => buildToolList({ claude: { installed: true, version: "2.0.0" }, codex: { installed: false }, antigravity: { installed: false } }, () => null));
  expect(list.map((t) => t.id)).toEqual(["claude", "codex"]);
  const c = list[0]!;
  expect(c).toMatchObject({ id: "claude", name: "Claude Code", shortName: "Claude", color: "#FF8A3D", installed: true, version: "2.0.0", listWhenMissing: true, canFork: true, hasHistory: true, hasModels: true, hasEffort: true, resumeCommand: "claude --resume {id}" });
  expect(c.install).toEqual({ before: "在终端里运行", command: "npm install -g @anthropic-ai/claude-code", after: "装完运行 claude 按提示登录" });
  expect(list[1]).toMatchObject({ id: "codex", installed: false, canFork: false });
});

test("文案跟着语言走", () => {
  const en = withLang("en", () => buildToolList({ claude: { installed: false } }, () => null));
  expect(en[0]!.install.before).toBe("In Terminal, run");
});

test("ACP 工具：能力探测说不能列历史就不显示历史；没探测过按能（老行为）", () => {
  const info = { antigravity: { installed: true } };
  expect(buildToolList(info, () => null).find((t) => t.id === "antigravity")!.hasHistory).toBe(true);
  expect(buildToolList(info, () => ({ list: false, load: true, resume: false })).find((t) => t.id === "antigravity")!.hasHistory).toBe(false);
  expect(buildToolList(info, () => ({ list: true, load: false, resume: true })).find((t) => t.id === "antigravity")!.hasHistory).toBe(true);
});

test("initialize 的返回 → 能力", () => {
  expect(capsFromInit({ agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, resume: {} } } })).toEqual({ list: true, load: true, resume: true });
  expect(capsFromInit({ agentCapabilities: {} })).toEqual({ list: false, load: false, resume: false });
  expect(capsFromInit(undefined)).toEqual({ list: false, load: false, resume: false });
});

test("GET /v1/control 带 toolList，老字段照旧，路径不外泄", async () => {
  const c = control({ claude: true, antigravity: true });
  const url = new URL("http://192.168.1.5:47615/v1/control");
  const r = await withLang("zh", () => c.handle(new Request(url), url, dev));
  const j = await r!.json();
  expect(j.toolList.map((t: any) => t.id)).toEqual(["claude", "codex", "antigravity"]);
  expect(j.tools.antigravity).toEqual({ installed: true, version: "1.2.3" });
  expect(j.claude).toEqual({ installed: true, version: "1.2.3" });
  expect(JSON.stringify(j)).not.toContain("/secret/path");
});

test("登记表加了新工具：没装且不用列就不出现，装了就排在后面", () => {
  restore = _setRegistryForTest([...REGISTRY, { ...REGISTRY[2]!, id: "newacp", name: "New", listWhenMissing: false }]);
  expect(buildToolList({ newacp: { installed: false } }, () => null).map((t) => t.id)).toEqual(["claude", "codex"]);
  expect(buildToolList({ newacp: { installed: true } }, () => null).map((t) => t.id)).toEqual(["claude", "codex", "newacp"]);
});

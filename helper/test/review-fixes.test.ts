// 整条分支审查后补的几处：能力探测在正式环境要跑、握手卡住要杀进程、新工具的登录提示、只有模型没有强度的清单
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { acpErrorText, makeConnectAcp } from "../src/control/acp";
import { acpModelList } from "../src/control/models";
import { toolDef } from "../src/control/registry";

test("正式环境的 Control 带上了能力探测（不能因为注入了 bins 就不探测）", () => {
  const server = readFileSync(join(import.meta.dir, "..", "src", "server.ts"), "utf8");
  expect(server).toMatch(/capsOf:\s*\(t\)\s*=>\s*acpCaps\(t\)/);
  const index = readFileSync(join(import.meta.dir, "..", "src", "control", "index.ts"), "utf8");
  expect(index).not.toMatch(/deps\.bins \? \(\) => null/);
});

test("initialize 一直不回：到时间报错，并且杀掉子进程", async () => {
  let killed = 0;
  const never = new ReadableStream<Uint8Array>({ start() {} });
  const connect = makeConnectAcp({
    spawn: () => ({ stdin: new WritableStream<Uint8Array>(), stdout: never, exited: new Promise<string>(() => {}), kill: () => void killed++ }),
    initTimeoutMs: 30,
  });
  const cfg = { tool: "grok", bin: () => "/x/grok", args: ["agent", "stdio"], env: {}, modes: { ask: "default", edits: "default" } } as any;
  await expect(connect(cfg, "/w", { onUpdate: () => {}, onPermission: async () => ({}) as any })).rejects.toThrow();
  expect(killed).toBe(1);
});

test("没登录的提示用登记表里的登录命令：Grok 是 grok login，Cursor 是 agent login", () => {
  const e = Object.assign(new Error("Authentication required"), { code: -32000 });
  expect(acpErrorText("grok", e).text).toBe(toolDef("grok")!.loginHint());
  expect(acpErrorText("cursor", e).text).toContain("agent login");
  expect(acpErrorText("cursor", e).text).not.toContain("cursor-agent");
});

test("只有模型、没有思考强度的配置：照样列出模型，强度为空", () => {
  const l = acpModelList({ configOptions: [{ id: "model", category: "model", currentValue: "gpt-5", options: [{ value: "gpt-5", name: "GPT-5" }, { value: "sonnet-4.5", name: "Sonnet 4.5" }] }] });
  expect(l.models.map((m) => [m.id, m.efforts])).toEqual([["gpt-5", []], ["sonnet-4.5", []]]);
  expect(l.default?.model).toBe("gpt-5");
});

test("模型自己的 _meta 里给了强度：按模型取（T3 Code probe.ts 的 reasoningEfforts）", () => {
  const l = acpModelList({
    configOptions: [
      { id: "llm", category: "model", currentValue: "a", options: [{ value: "a", name: "A", _meta: { reasoningEfforts: ["low", "high"] } }, { value: "b", name: "B", _meta: { supportsReasoningEffort: false } }] },
      { id: "effort", category: "thought_level", currentValue: "high", options: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
    ],
  });
  expect(l.models.map((m) => [m.id, m.efforts])).toEqual([["a", ["low", "high"]], ["b", []]]);
});

test("allow_always 会长期生效的工具（Antigravity 未核实，按长期算）：手机上不给“本会话都允许”", async () => {
  const { acpConfig } = await import("../src/control/acp");
  expect(acpConfig(toolDef("antigravity")!, () => null, {}).allowAlwaysPersistent).toBe(true);
  expect(acpConfig(toolDef("grok")!, () => null, {}).allowAlwaysPersistent).toBe(false);
});

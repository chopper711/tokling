// 设备 id 和遥控配置：老配置升级、control 默认值
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir = "";
let n = 0;

/** config.ts 在加载时读 TOKENPET_HOME，每次带不同的查询串重新加载一份 */
async function freshConfig(raw: unknown) {
  writeFileSync(join(dir, "config.json"), JSON.stringify(raw));
  return (await import(`../src/config?t=${n++}`)) as typeof import("../src/config");
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "tokenpet-control-config-"));
  process.env.TOKENPET_HOME = dir;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("设备 id 和遥控配置", () => {
  test("老配置里的设备没有 id → loadConfig 后每台都有 id，并且已写回文件", async () => {
    const m = await freshConfig({
      devices: [
        { token: "t1", name: "iPhone", pairedAt: "x" },
        { token: "t2", name: "iPhone", pairedAt: "y" },
      ],
    });
    const c = m.loadConfig();
    const [a, b] = c.devices;
    expect(a.id).toBeTruthy();
    expect(b.id).toBeTruthy();
    expect(a.id).not.toBe(b.id);
    const onDisk = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
    expect(onDisk.devices.map((d: { id: string }) => d.id)).toEqual([a.id, b.id]);
  });

  test("没有 control 字段 → 默认全关", async () => {
    const m = await freshConfig({ devices: [] });
    expect(m.loadConfig().control).toEqual({ enabled: false, hook: false, extraProjects: [], hiddenProjects: [] });
  });

  test("control 字段残缺 → 缺的补默认", async () => {
    const m = await freshConfig({ devices: [], control: { enabled: true } });
    const c = m.loadConfig().control;
    expect(c.enabled).toBe(true);
    expect(c.hook).toBe(false);
    expect(c.extraProjects).toEqual([]);
    expect(c.hiddenProjects).toEqual([]);
  });
});

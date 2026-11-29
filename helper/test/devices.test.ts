// 重复配对：同一台手机再配一次，替换旧记录而不是再加一行
import { expect, test } from "bun:test";
import type { PairedDevice } from "../src/config";
import { upsertPairedDevice } from "../src/devices";

let n = 0;
const newId = () => `id${++n}`;
const dev = (o: Partial<PairedDevice>): PairedDevice => ({ id: newId(), token: "t", name: "iPhone", pairedAt: "2026-11-20T00:00:00Z", ...o });

test("老版本 App 不带编号：照旧加一条", () => {
  const a = dev({});
  const r = upsertPairedDevice([a], { name: "iPhone", token: "new", newId });
  expect(r.devices.length).toBe(2);
  expect(r.removed).toEqual([]);
});

test("同编号再配一次：换令牌，留 id 和遥控授权", () => {
  const a = dev({ installId: "X", control: { key: "k", scope: "full", grantedAt: "2026-11-21T00:00:00Z" } as any });
  const b = dev({ name: "别的手机", installId: "Y" });
  const r = upsertPairedDevice([a, b], { name: "我的 iPhone", installId: "X", token: "new", newId });
  expect(r.devices.length).toBe(2);
  expect(r.device.id).toBe(a.id);
  expect(r.device.token).toBe("new");
  expect(r.device.name).toBe("我的 iPhone");
  expect(r.device.control?.scope).toBe("full");
  expect(r.removed).toEqual([]);
});

test("没有同编号、有几条同名老记录：接着用最近那条，其余并掉", () => {
  const old1 = dev({ pairedAt: "2026-11-01T00:00:00Z" });
  const old2 = dev({ pairedAt: "2026-11-02T00:00:00Z", lastSeenAt: "2026-11-26T00:00:00Z", control: { key: "k", scope: "approve", grantedAt: "x" } as any });
  const old3 = dev({ pairedAt: "2026-11-25T00:00:00Z" });
  const other = dev({ name: "iPad" });
  const r = upsertPairedDevice([old1, old2, old3, other], { name: "iPhone", installId: "X", token: "new", newId });
  expect(r.devices.map((d) => d.id).sort()).toEqual([old2.id, other.id].sort());
  expect(r.device.id).toBe(old2.id);
  expect(r.device.installId).toBe("X");
  expect(r.removed.sort()).toEqual([old1.id, old3.id].sort());
});

test("同编号有好几条（之前的数据坏了）：只留一条", () => {
  const a = dev({ installId: "X", pairedAt: "2026-11-01T00:00:00Z" });
  const b = dev({ installId: "X", pairedAt: "2026-11-05T00:00:00Z" });
  const r = upsertPairedDevice([a, b], { name: "iPhone", installId: "X", token: "new", newId });
  expect(r.devices.length).toBe(1);
  expect(r.device.id).toBe(b.id);
  expect(r.removed).toEqual([a.id]);
});

test("全新的手机：加一条带编号的", () => {
  const r = upsertPairedDevice([], { name: "iPhone", installId: "X", token: "t", newId });
  expect(r.devices.length).toBe(1);
  expect(r.device.installId).toBe("X");
});

test("清理重复：同名的留最近那条，一天内来过的不动", async () => {
  const { staleDuplicates } = await import("../src/devices");
  const now = Date.parse("2026-11-27T12:00:00Z");
  const a = dev({ pairedAt: "2026-11-01T00:00:00Z" });
  const b = dev({ pairedAt: "2026-11-02T00:00:00Z", lastSeenAt: "2026-11-27T11:59:00Z" });
  const c = dev({ pairedAt: "2026-11-26T00:00:00Z", lastSeenAt: "2026-11-27T11:00:00Z" });
  const d = dev({ pairedAt: "2026-11-03T00:00:00Z" });
  const solo = dev({ name: "iPad" });
  expect(staleDuplicates([a, b, c, d, solo], now).sort()).toEqual([a.id, d.id].sort());
});

test("面板布局：认不得的去掉、漏的补上、重复的只留一个", async () => {
  const { normalizeLayout, PANEL_MODULES } = await import("../src/config");
  expect(normalizeLayout(null)).toEqual({ order: [...PANEL_MODULES], hidden: [] });
  const l = normalizeLayout({ order: ["control", "bogus", "control", "quota"], hidden: ["live", "x", "live"] });
  expect(l.order.slice(0, 2)).toEqual(["control", "quota"]);
  expect(l.order.length).toBe(PANEL_MODULES.length);
  expect(l.hidden).toEqual(["live"]);
});

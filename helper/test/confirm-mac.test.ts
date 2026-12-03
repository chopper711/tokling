// Mac 确认浮窗的事件循环：JXA 把 NSEventMaskAny（NSUIntegerMax）桥成 2^63，只剩最高位，
// 鼠标事件一个都收不到，“允许”“拒绝”点了没反应（2026-12-02 macOS 27 上实测）。要用 NSAnyEventMask（-1）
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const jxa = readFileSync(join(import.meta.dir, "..", "src", "confirm-mac.jxa"), "utf8");

test("事件循环取全部事件，不用会被桥成 2^63 的 NSEventMaskAny", () => {
  expect(jxa).not.toContain("$.NSEventMaskAny");
  expect(jxa).toMatch(/nextEventMatchingMaskUntilDateInModeDequeue\(\$\.NSAnyEventMask,/);
});

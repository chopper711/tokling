// Grok 的用量按 xAI 的 API 标价折算：日志里的模型名是 grok-4.7-build，价格表里是 grok-4.7（2026-12-02 真机上显示成 $0.00）
import { expect, test } from "bun:test";
import { _setPricingRaw, priceFor, vendorOf } from "../src/pricing";
import { recCost } from "../src/summarize";

const raw = { xai: { models: { "grok-4.7": { cost: { input: 2, output: 10, cache_read: 0.5 } } } } };

test("grok 开头的模型归 xAI", () => {
  expect(vendorOf("grok-4.7-build")).toBe("xai");
  expect(vendorOf("xai/grok-4.6")).toBe("xai");
});

test("grok-4.7-build 按 grok-4.7 的标价算", () => {
  _setPricingRaw(raw);
  expect(priceFor("xai", "grok-4.7-build")?.input).toBe(2);
  const usd = recCost({ t: 0, m: "grok-4.7-build", i: 1_000_000, o: 100_000, cr: 0, cw: 0, cw1: 0, ctx: 0 } as any, "auto");
  expect(usd).toBeCloseTo(3, 6);
});

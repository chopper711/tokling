import { expect, test } from "bun:test";
import { normalizeModel, pbFields } from "../src/providers/antigravity-logs";
import { vendorOf } from "../src/pricing";

test("Antigravity 模型名去掉档位后缀", () => {
  expect(normalizeModel("claude-opus-5-5-high")).toBe("claude-opus-5-5");
  expect(normalizeModel("gemini-3.8-flash-n")).toBe("gemini-3.8-flash");
  expect(normalizeModel("gemini-4-neon")).toBe("gemini-4-neon");
});

test("按模型名判断厂商", () => {
  expect(vendorOf("claude-opus-5-5")).toBe("anthropic");
  expect(vendorOf("gemini-4-carbon")).toBe("google");
  expect(vendorOf("gpt-oss-120b")).toBe("openai");
  expect(vendorOf("")).toBeNull();
});

test("protobuf：varint 和长度前缀字段", () => {
  // 字段 2 = 10920（varint），字段 7 = "ab"（字符串）
  const b = new Uint8Array([0x10, 0xa8, 0x55, 0x3a, 0x02, 0x61, 0x62]);
  const fs = pbFields(b)!;
  expect(fs[0]).toEqual({ n: 2, v: 10920 });
  expect(new TextDecoder().decode(fs[1].v as Uint8Array)).toBe("ab");
  expect(pbFields(new Uint8Array([0x3a, 0x09, 0x61]))).toBeNull(); // 长度越界
});

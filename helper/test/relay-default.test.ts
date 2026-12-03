// “出门在外也能连”默认打开：新装的直接开；老配置没被默认打开过的打开一次，之后用户关了就一直关着
import { expect, test } from "bun:test";
import { normalizeRelay } from "../src/config";
import { newRelayConfig } from "../src/relay";

const id = "a".repeat(22), secret = "b".repeat(43);

test("新装：默认打开", () => {
  expect(newRelayConfig().enabled).toBe(true);
  expect(normalizeRelay(undefined).enabled).toBe(true);
});

test("老配置（没被默认打开过、开关关着）：打开一次，记下已经默认打开过", () => {
  const r = normalizeRelay({ enabled: false, id, secret });
  expect(r.enabled).toBe(true);
  expect(r.defaultOn).toBe(true);
});

test("默认打开过以后用户自己关了：保持关", () => {
  expect(normalizeRelay({ enabled: false, id, secret, defaultOn: true }).enabled).toBe(false);
});

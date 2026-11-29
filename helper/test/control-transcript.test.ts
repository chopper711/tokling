// 会话日志监视：终端先处理了权限确认，日志里会出现 tool_result，手机上那条要马上撤掉
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findToolUseId, hasToolResult, watchToolResolved } from "../src/control/transcript";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const toolUse = (id: string, name: string, input: unknown) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "好" }, { type: "tool_use", id, name, input }] } }) + "\n";
const toolResult = (id: string) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } }) + "\n";
const other = JSON.stringify({ type: "user", message: { content: "随便说一句" } }) + "\n";

let dir = "";
let file = "";
const stops: (() => void)[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tp-transcript-"));
  file = join(dir, "s1.jsonl");
});
afterEach(() => {
  while (stops.length) stops.pop()!();
  rmSync(dir, { recursive: true, force: true });
});

describe("findToolUseId", () => {
  test("名字和参数都对得上 → 返回 id", () => {
    writeFileSync(file, other + toolUse("toolu_1", "Bash", { command: "ls -la" }));
    expect(findToolUseId(file, "Bash", { command: "ls -la" })).toBe("toolu_1");
  });

  test("同名不同参数 → null", () => {
    writeFileSync(file, toolUse("toolu_1", "Bash", { command: "ls -la" }));
    expect(findToolUseId(file, "Bash", { command: "ls" })).toBeNull();
    expect(findToolUseId(file, "Write", { command: "ls -la" })).toBeNull();
  });

  test("同名同参数出现两次 → 取最后一个", () => {
    writeFileSync(file, toolUse("toolu_1", "Bash", { command: "ls" }) + toolResult("toolu_1") + toolUse("toolu_2", "Bash", { command: "ls" }));
    expect(findToolUseId(file, "Bash", { command: "ls" })).toBe("toolu_2");
  });

  test("参数键顺序不同也算相等（嵌套的也是）", () => {
    writeFileSync(file, toolUse("toolu_1", "Write", { file_path: "/a.txt", content: "x", opts: { b: 1, a: [1, { d: 2, c: 3 }] } }));
    expect(findToolUseId(file, "Write", { opts: { a: [1, { c: 3, d: 2 }], b: 1 }, content: "x", file_path: "/a.txt" })).toBe("toolu_1");
  });

  test("文件不存在 → null", () => {
    expect(findToolUseId(join(dir, "nope.jsonl"), "Bash", { command: "ls" })).toBeNull();
  });

  test("夹着坏行不抛", () => {
    writeFileSync(file, "{坏了\n" + "null\n" + "[1,2]\n" + JSON.stringify({ type: "assistant", message: { content: "x" } }) + "\n" + toolUse("toolu_1", "Bash", { command: "ls" }) + "{\"type\":");
    expect(findToolUseId(file, "Bash", { command: "ls" })).toBe("toolu_1");
  });
});

describe("hasToolResult", () => {
  test("有这个 id 的结果 → true", () => {
    writeFileSync(file, toolUse("toolu_1", "Bash", {}) + toolResult("toolu_1"));
    expect(hasToolResult(file, "toolu_1")).toBe(true);
  });

  test("没有结果 → false", () => {
    writeFileSync(file, toolUse("toolu_1", "Bash", {}));
    expect(hasToolResult(file, "toolu_1")).toBe(false);
  });

  test("只有别的 id 的结果 → false", () => {
    writeFileSync(file, toolUse("toolu_1", "Bash", {}) + toolResult("toolu_9"));
    expect(hasToolResult(file, "toolu_1")).toBe(false);
  });

  test("结果在 fromOffset 之前 → false", () => {
    const head = toolUse("toolu_1", "Bash", {}) + toolResult("toolu_1");
    writeFileSync(file, head + other);
    expect(hasToolResult(file, "toolu_1", Buffer.byteLength(head))).toBe(false);
    expect(hasToolResult(file, "toolu_1", 0)).toBe(true);
  });

  test("文件不存在 → false", () => {
    expect(hasToolResult(join(dir, "nope.jsonl"), "toolu_1")).toBe(false);
  });
});

describe("watchToolResolved", () => {
  test("先没有 tool_use → 追加 tool_use → 追加 tool_result → 触发且只触发一次", async () => {
    writeFileSync(file, other);
    let hits = 0;
    stops.push(watchToolResolved({ transcriptPath: file, toolName: "Bash", toolInput: { command: "ls" }, onResolved: () => hits++, intervalMs: 10 }));
    await sleep(40);
    appendFileSync(file, toolUse("toolu_1", "Bash", { command: "ls" }));
    await sleep(40);
    expect(hits).toBe(0);
    appendFileSync(file, toolResult("toolu_1"));
    await sleep(60);
    expect(hits).toBe(1);
    appendFileSync(file, toolResult("toolu_1"));
    await sleep(40);
    expect(hits).toBe(1);
  });

  test("调了停止函数之后再追加 → 不触发", async () => {
    writeFileSync(file, toolUse("toolu_1", "Bash", { command: "ls" }));
    let hits = 0;
    const stop = watchToolResolved({ transcriptPath: file, toolName: "Bash", toolInput: { command: "ls" }, onResolved: () => hits++, intervalMs: 10 });
    await sleep(30);
    stop();
    appendFileSync(file, toolResult("toolu_1"));
    await sleep(50);
    expect(hits).toBe(0);
  });

  test("同样的命令以前跑过、早就有结果 → 不触发；这次的 tool_use 和结果到了才触发", async () => {
    writeFileSync(file, toolUse("toolu_old", "Bash", { command: "ls" }) + toolResult("toolu_old"));
    let hits = 0;
    stops.push(watchToolResolved({ transcriptPath: file, toolName: "Bash", toolInput: { command: "ls" }, onResolved: () => hits++, intervalMs: 10 }));
    await sleep(50);
    expect(hits).toBe(0);
    appendFileSync(file, toolUse("toolu_new", "Bash", { command: "ls" }));
    await sleep(40);
    expect(hits).toBe(0);
    appendFileSync(file, toolResult("toolu_new"));
    await sleep(60);
    expect(hits).toBe(1);
  });

  test("文件一直不存在 → 不抛、不触发", async () => {
    let hits = 0;
    const stop = watchToolResolved({ transcriptPath: join(dir, "nope.jsonl"), toolName: "Bash", toolInput: {}, onResolved: () => hits++, intervalMs: 10 });
    stops.push(stop);
    await sleep(50);
    expect(hits).toBe(0);
  });

  test("onResolved 抛错 → 不往外抛，也不再触发", async () => {
    writeFileSync(file, toolUse("toolu_1", "Bash", { command: "ls" }));
    let hits = 0;
    stops.push(
      watchToolResolved({
        transcriptPath: file,
        toolName: "Bash",
        toolInput: { command: "ls" },
        onResolved: () => {
          hits++;
          throw new Error("炸了");
        },
        intervalMs: 10,
      }),
    );
    appendFileSync(file, toolResult("toolu_1"));
    await sleep(60);
    expect(hits).toBe(1);
  });
});

describe.skipIf(process.platform === "win32")("transcript_path 是 FIFO（没人写）", () => {
  test("三个函数都马上返回、不触发，不卡住事件循环", async () => {
    const fifo = join(dir, "pipe.jsonl");
    expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
    expect(statSync(fifo).isFIFO()).toBe(true);
    const t0 = Date.now();
    expect(findToolUseId(fifo, "Bash", { command: "ls" })).toBeNull();
    expect(hasToolResult(fifo, "toolu_1")).toBe(false);
    let hits = 0;
    stops.push(watchToolResolved({ transcriptPath: fifo, toolName: "Bash", toolInput: { command: "ls" }, onResolved: () => hits++, intervalMs: 10 }));
    await sleep(50);
    expect(hits).toBe(0);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});


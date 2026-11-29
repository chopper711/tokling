// 盯 Claude Code 的会话日志（jsonl）：用户在终端里先处理了权限确认，日志里会追加这次工具调用的 tool_result，
// 这时手机上那条待批准就该撤掉。Claude Code 不会因此杀掉还在等的钩子进程，只能靠这个信号。
// 这里出任何问题（文件不存在、读不了、坏行）都只是安静地不触发，绝不抛到外面
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from "node:fs";

/** 只读文件尾部这么多字节，日志再大也不怕 */
const TAIL_BYTES = 512 * 1024;

/**
 * 只打开普通文件。路径来自钩子输入，可能指向 FIFO、设备文件：没人写的 FIFO 用阻塞方式打开会卡死整个小助手。
 * 先 stat 看是不是普通文件，打开时再带上 O_NONBLOCK（stat 和 open 之间被换成 FIFO 也不会卡），打开后再用 fstat 复查。
 * 不是普通文件或打不开返回 null
 */
function openRegular(path: string): number | null {
  try {
    if (!statSync(path).isFile()) return null;
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      if (fstatSync(fd).isFile()) return fd;
    } catch {}
    try {
      closeSync(fd);
    } catch {}
    return null;
  } catch {
    return null;
  }
}

/** 读 [max(from, 尾部起点), 文件末尾) 这一段。从中间开始读时丢掉第一行的残片。读不了返回 null */
function readRange(path: string, from = 0): string | null {
  let fd: number | null = null;
  try {
    fd = openRegular(path);
    if (fd === null) return null;
    const size = fstatSync(fd).size;
    const start = Math.max(0, from, size - TAIL_BYTES);
    if (start >= size) return "";
    const buf = Buffer.alloc(size - start);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, start + got);
      if (n <= 0) break;
      got += n;
    }
    let text = buf.subarray(0, got).toString("utf8");
    // 从中间切进来的，第一行多半不完整；正好从 from 开始的不丢（from 是调用方给的行首）
    if (start > 0 && start !== from) text = text.slice(text.indexOf("\n") + 1);
    return text;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

/** 文件当前大小，读不了当 0 */
function sizeOf(path: string): number {
  let fd: number | null = null;
  try {
    fd = openRegular(path);
    if (fd === null) return 0;
    return fstatSync(fd).size;
  } catch {
    return 0;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

/** 键排序后再 stringify，参数键顺序不同也算相等 */
function canonical(x: unknown): string {
  return JSON.stringify(x, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v,
  );
}

/** 逐行解析，坏行跳过；只交出 message.content 是数组的那些 */
function* contents(text: string): Generator<{ type: unknown; items: unknown[] }> {
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const items = o?.message?.content;
    if (Array.isArray(items)) yield { type: o.type, items };
  }
}

/** 在日志里找"名字和参数都对得上"的最后一个 tool_use，返回它的 id；找不到返回 null。只读文件尾部（最多 512KB） */
export function findToolUseId(transcriptPath: string, toolName: string, toolInput: unknown): string | null {
  const text = readRange(transcriptPath);
  if (!text) return null;
  const want = canonical(toolInput ?? {});
  let found: string | null = null;
  try {
    for (const { type, items } of contents(text)) {
      if (type !== "assistant") continue;
      for (const it of items as any[]) {
        if (it?.type === "tool_use" && it.name === toolName && typeof it.id === "string" && canonical(it.input ?? {}) === want) found = it.id;
      }
    }
  } catch {
    return null;
  }
  return found;
}

/** 日志里有没有这个 tool_use_id 的 tool_result。只看 fromOffset 之后的内容 */
export function hasToolResult(transcriptPath: string, toolUseId: string, fromOffset = 0): boolean {
  const text = readRange(transcriptPath, fromOffset);
  if (!text || !text.includes(toolUseId)) return false;
  try {
    for (const { type, items } of contents(text)) {
      if (type !== "user") continue;
      for (const it of items as any[]) if (it?.type === "tool_result" && it.tool_use_id === toolUseId) return true;
    }
  } catch {}
  return false;
}

/**
 * 盯着日志，这次工具调用有结果了就调 onResolved 一次。返回停止函数。文件不存在、读不了、找不到 tool_use 都只是安静地不触发。
 * 钩子触发时 tool_use 那一行可能还没落盘，所以每次轮询都重新找 id。
 * 结果只认开始盯之后才写进来的：同样的命令以前跑过、早有结果，不能把这次的误撤掉
 */
export function watchToolResolved(opts: {
  transcriptPath: string;
  toolName: string;
  toolInput: unknown;
  onResolved: () => void;
  intervalMs?: number;
}): () => void {
  const baseline = sizeOf(opts.transcriptPath);
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    try {
      const id = findToolUseId(opts.transcriptPath, opts.toolName, opts.toolInput);
      if (!id || !hasToolResult(opts.transcriptPath, id, baseline)) return;
    } catch {
      return;
    }
    stop();
    try {
      opts.onResolved();
    } catch {}
  }, opts.intervalMs ?? 1000);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };
  return stop;
}

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Windows 上的小助手是窗口程序（没有控制台），起子进程时不加 windowsHide，
// 每次都会弹一个黑色的命令行窗口（会话追踪每 10 秒跑一次 powershell，用户看到的就是窗口一闪一闪）。
// 这里扫一遍源码：每处真正起进程的调用都要写明 windowsHide。

const SRC = join(import.meta.dir, "..", "src");
// 只是转调注入进来的 spawn 函数，不是真的起进程
const WRAPPERS = [/^\s*pipe = spawn\(bin, /, /^\s*proc = spawn\(bin, /];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}

/** 从调用的左括号开始，取到配对的右括号为止 */
function callText(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

test("起子进程都带 windowsHide，Windows 上不弹黑窗口", () => {
  const missing: string[] = [];
  for (const f of files(SRC)) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/\b(?:Bun\.spawn|Bun\.spawnSync|spawn|spawnSync|execFileSync|execSync|execFile|exec)\(/g)) {
      const lineStart = src.lastIndexOf("\n", m.index) + 1;
      const line = src.slice(lineStart, src.indexOf("\n", m.index));
      if (/^\s*(\/\/|\*|\/\*\*)/.test(line) || /function\s+\w+\(/.test(line) || /\.exec\(/.test(src.slice(m.index - 1, m.index + 6))) continue;
      if (WRAPPERS.some((r) => r.test(line))) continue;
      const call = callText(src, m.index + m[0].length - 1);
      if (!/windowsHide/.test(call)) missing.push(`${f.slice(SRC.length + 1)}: ${line.trim()}`);
    }
  }
  expect(missing).toEqual([]);
});

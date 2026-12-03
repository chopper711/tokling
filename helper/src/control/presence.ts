// 人在不在电脑前：看键盘鼠标多久没动
// Mac 读 ioreg 的 HIDIdleTime，Windows 调 GetLastInputInfo；结果缓存 2 秒，免得每次钩子都起进程
import { spawnSync } from "node:child_process";

const CACHE_MS = 2000;
let cache: { at: number; ms: number } | null = null;

/** 从 `ioreg -c IOHIDSystem` 的输出里取 HIDIdleTime（纳秒），换成毫秒 */
export function parseIoreg(out: string): number | null {
  const m = out.match(/"HIDIdleTime"\s*=\s*(\d+)/);
  return m ? Math.floor(Number(m[1]) / 1e6) : null;
}

// 脚本是写死的，不拼任何外部输入
const WIN_SCRIPT =
  "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;" +
  "public static class TpIdle{[StructLayout(LayoutKind.Sequential)]struct L{public uint cbSize;public uint dwTime;}" +
  "[DllImport(\"user32.dll\")]static extern bool GetLastInputInfo(ref L p);" +
  "public static uint Get(){L l=new L();l.cbSize=(uint)Marshal.SizeOf(l);if(!GetLastInputInfo(ref l))return 0;return unchecked((uint)Environment.TickCount-l.dwTime);}}';" +
  "Write-Output ([TpIdle]::Get())";

function read(): number {
  try {
    if (process.platform === "darwin") {
      const r = spawnSync("ioreg", ["-c", "IOHIDSystem"], { encoding: "utf8", timeout: 3000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      return parseIoreg(r.stdout ?? "") ?? 0;
    }
    if (process.platform === "win32") {
      const r = spawnSync("powershell", ["-NoProfile", "-Command", WIN_SCRIPT], { encoding: "utf8", timeout: 5000, windowsHide: true });
      const n = Number((r.stdout ?? "").trim());
      return Number.isFinite(n) && n >= 0 ? n : 0;
    }
  } catch {
    // 拿不到就当人在
  }
  return 0;
}

/** 键盘鼠标多久没动（毫秒）。拿不到返回 0（当作人在） */
export function idleMs(): number {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_MS) return cache.ms;
  const ms = read();
  cache = { at: now, ms };
  return ms;
}

// Windows 托盘：把内嵌的 PowerShell 脚本写到数据目录，用隐藏窗口跑起来
// 不用另装任何运行库，Windows 10/11 自带 PowerShell 和 .NET 窗体。
// 托盘左键弹出的面板用系统自带的 Edge WebView2 显示，它的 .NET 封装（3 个 DLL，来自微软 NuGet 包
// Microsoft.Web.WebView2，见 vendor/webview2/）也编进 exe，启动时解到数据目录
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dlopen, FFIType } from "bun:ffi";
import { DATA_DIR } from "./config";
import script from "./tray-win.ps1" with { type: "text" };
import wvCore from "../vendor/webview2/Microsoft.Web.WebView2.Core.dll" with { type: "file" };
import wvForms from "../vendor/webview2/Microsoft.Web.WebView2.WinForms.dll" with { type: "file" };
import wvLoader from "../vendor/webview2/WebView2Loader.dll" with { type: "file" };
import trayIco from "../assets/tray.ico" with { type: "file" };

const WV_FILES: [string, string][] = [
  ["Microsoft.Web.WebView2.Core.dll", wvCore],
  ["Microsoft.Web.WebView2.WinForms.dll", wvForms],
  ["WebView2Loader.dll", wvLoader],
];

/** 把 WebView2 的 DLL 解到数据目录，返回目录；大小一样就不重写（旧托盘可能还占着文件） */
function extractWebView2(): string {
  const dir = join(DATA_DIR, "webview2");
  try {
    mkdirSync(dir, { recursive: true });
    for (const [name, src] of WV_FILES) {
      const data = readFileSync(src);
      const dst = join(dir, name);
      if (existsSync(dst) && statSync(dst).size === data.length) continue;
      writeFileSync(dst, data);
    }
  } catch (e) {
    console.error("WebView2 组件没解出来，面板改用 Edge 窗口打开：", e);
  }
  return dir;
}

/** 托盘图标（desktop/win/make-icons.py 生成）解到数据目录；解不出来返回空，托盘自己画一个 */
function extractTrayIcon(): string {
  try {
    const data = readFileSync(trayIco);
    const dst = join(DATA_DIR, "tray.ico");
    if (!existsSync(dst) || statSync(dst).size !== data.length) writeFileSync(dst, data);
    return dst;
  } catch {
    return "";
  }
}

/**
 * 允许别的进程（托盘）把面板放到最前面。Windows 只让前台进程这么做；
 * Tokling.exe 是用户刚双击打开的，有这个权限，子进程 powershell 没有，所以得在这里让出去
 */
function allowForeground() {
  try {
    const u = dlopen("user32.dll", { AllowSetForegroundWindow: { args: [FFIType.i32], returns: FFIType.bool } });
    u.symbols.AllowSetForegroundWindow(-1); // ASFW_ANY
    u.close();
  } catch {}
}

/** configFile：托盘每次弹菜单前读里面的 lang，面板上改了语言，菜单跟着变。showPanel：托盘起来后直接弹出面板 */
export function startWinTray(port: number, firstRun: boolean, configFile: string, showPanel = false) {
  if (process.platform !== "win32") return;
  const file = join(DATA_DIR, "tray.ps1");
  // Windows PowerShell 5 读不带 BOM 的文件会把中文当成本地编码，所以加 BOM
  writeFileSync(file, "﻿" + script.replace(/\r?\n/g, "\r\n"));
  if (showPanel) allowForeground();
  try {
    Bun.spawn(
      ["powershell.exe", "-NoProfile", "-STA", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", file,
        "-Port", String(port), "-HelperPid", String(process.pid), "-FirstRun", firstRun ? "1" : "0", "-ConfigPath", configFile,
        "-WebView2Dir", extractWebView2(), "-DataDir", DATA_DIR, "-ShowOnStart", showPanel ? "1" : "0", "-IconPath", extractTrayIcon()],
      { stdio: ["ignore", "ignore", "ignore"], windowsHide: true },
    );
  } catch (e) {
    console.error("托盘图标没起来：", e);
  }
}

/** 让正在跑的托盘弹出面板（拨它等着的具名事件）。托盘不在返回 false */
export async function showWinTrayPanel(port: number): Promise<boolean> {
  if (process.platform !== "win32") return false;
  allowForeground();
  const ps = `try { [System.Threading.EventWaitHandle]::OpenExisting('Local\\ToklingPanel-${port}').Set() | Out-Null; exit 0 } catch { exit 1 }`;
  try {
    const p = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps], { stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
    return (await p.exited) === 0;
  } catch {
    return false;
  }
}

// Windows 托盘：把内嵌的 PowerShell 脚本写到数据目录，用隐藏窗口跑起来
// 不用另装任何运行库，Windows 10/11 自带 PowerShell 和 .NET 窗体
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";
import script from "./tray-win.ps1" with { type: "text" };

/** configFile：托盘每次弹菜单前读里面的 lang，面板上改了语言，菜单跟着变 */
export function startWinTray(port: number, firstRun: boolean, configFile: string) {
  if (process.platform !== "win32") return;
  const file = join(DATA_DIR, "tray.ps1");
  // Windows PowerShell 5 读不带 BOM 的文件会把中文当成本地编码，所以加 BOM
  writeFileSync(file, "﻿" + script.replace(/\r?\n/g, "\r\n"));
  try {
    Bun.spawn(
      ["powershell.exe", "-NoProfile", "-STA", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", file,
        "-Port", String(port), "-HelperPid", String(process.pid), "-FirstRun", firstRun ? "1" : "0", "-ConfigPath", configFile],
      { stdio: ["ignore", "ignore", "ignore"], windowsHide: true },
    );
  } catch (e) {
    console.error("托盘图标没起来：", e);
  }
}

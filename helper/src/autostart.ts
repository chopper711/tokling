// 开机自启：Mac 写 LaunchAgent，Windows 写注册表 Run 键
// Mac 菜单栏应用自己用系统的“登录项”管，面板里不显示这个开关
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, HOME } from "./config";
import { tr } from "./i18n";

const MAC_LABEL = "com.tokenpet.helper";
const MAC_PLIST = join(HOME, "Library/LaunchAgents", `${MAC_LABEL}.plist`);
const WIN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const WIN_NAME = "Tokling";
/** 改名前写的注册表项，设开关时顺手删掉，免得开机起两份 */
const WIN_LEGACY_NAME = "TokenPet";

/** 编译好的可执行文件路径；用 bun 跑源码时没有 */
export function selfExe(): string | null {
  const p = process.execPath;
  return /[\\/]bun(\.exe)?$/i.test(p) ? null : p;
}

export function autostartSupported() {
  return (process.platform === "darwin" || process.platform === "win32") && !!selfExe();
}

export function autostartEnabled(): boolean {
  if (process.platform === "darwin") return existsSync(MAC_PLIST);
  if (process.platform === "win32") {
    return [WIN_NAME, WIN_LEGACY_NAME].some(
      (n) => Bun.spawnSync(["reg", "query", WIN_KEY, "/v", n], { stdout: "pipe", stderr: "pipe", windowsHide: true }).exitCode === 0,
    );
  }
  return false;
}

export function setAutostart(on: boolean): string | null {
  const exe = selfExe();
  if (!exe) return tr("用源码运行时不能设开机自启，先编译成可执行文件", "Can’t launch at startup when running from source. Build an executable first.");
  if (process.platform === "darwin") {
    if (on) {
      mkdirSync(join(HOME, "Library/LaunchAgents"), { recursive: true });
      const log = join(DATA_DIR, "helper.log");
      writeFileSync(
        MAC_PLIST,
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${MAC_LABEL}</string>
  <key>ProgramArguments</key><array><string>${exe}</string><string>serve</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict></plist>
`,
      );
    } else if (existsSync(MAC_PLIST)) {
      Bun.spawnSync(["launchctl", "unload", MAC_PLIST], { windowsHide: true });
      rmSync(MAC_PLIST);
    }
    return null;
  }
  if (process.platform === "win32") {
    Bun.spawnSync(["reg", "delete", WIN_KEY, "/v", WIN_LEGACY_NAME, "/f"], { stdout: "pipe", stderr: "pipe", windowsHide: true });
    const args = on
      ? ["reg", "add", WIN_KEY, "/v", WIN_NAME, "/t", "REG_SZ", "/d", `"${exe}" serve`, "/f"]
      : ["reg", "delete", WIN_KEY, "/v", WIN_NAME, "/f"];
    const r = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", windowsHide: true });
    return r.exitCode === 0 || !on ? null : tr("写注册表失败", "Couldn’t write to the registry");
  }
  return tr("这个系统不支持", "Not supported on this system");
}

/** Mac 的 LaunchAgent 写好后要 load 才立刻生效（install 命令用） */
export function loadMacAgent() {
  Bun.spawnSync(["launchctl", "unload", MAC_PLIST], { windowsHide: true });
  Bun.spawnSync(["launchctl", "load", MAC_PLIST], { windowsHide: true });
  return MAC_PLIST;
}

/** 用默认方式打开本机面板：Windows 优先用 Edge 的应用窗口，看起来像个独立软件 */
export function openPanel(port: number) {
  const url = `http://127.0.0.1:${port}/ui`;
  if (process.platform === "darwin") Bun.spawn(["open", url], { windowsHide: true });
  else if (process.platform === "win32") {
    const edge = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].find(existsSync);
    if (edge) Bun.spawn([edge, `--app=${url}`, "--window-size=400,680"], { windowsHide: true });
    else Bun.spawn(["cmd", "/c", "start", "", url], { windowsHide: true });
  } else Bun.spawn(["xdg-open", url], { windowsHide: true });
}

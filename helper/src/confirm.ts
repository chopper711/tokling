// 在电脑上弹一个“允许 / 拒绝”的确认浮窗：手机点一下电脑，电脑这边点允许就连上
// 设备名来自手机，只经环境变量传给浮窗脚本，不拼进脚本，免得被注入
// 浮窗是给坐在电脑前的人看的：按电脑的系统语言出，不跟手机
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config";
import macScript from "./confirm-mac.jxa" with { type: "text" };
import winScript from "./confirm-win.ps1" with { type: "text" };
import type { ControlScope } from "./types";
import { systemLang, tr, withLang } from "./i18n";

export type Decision = "allow" | "deny" | "timeout";

function cleanName(deviceName: string): string {
  return deviceName.replace(/[\u0000-\u001f]/g, "").slice(0, 40) || tr("一台手机", "A phone");
}

/** 把内嵌的浮窗脚本写到数据目录（每次都写，升级后脚本跟着换），返回路径 */
function scriptFile(name: string, text: string, bom: boolean): string {
  mkdirSync(DATA_DIR, { recursive: true });
  const file = join(DATA_DIR, name);
  // Windows PowerShell 5 读不带 BOM 的文件会把中文当成本地编码，所以加 BOM
  writeFileSync(file, bom ? "\uFEFF" + text.replace(/\r?\n/g, "\r\n") : text);
  return file;
}

// 弹“拒绝 / 允许”浮窗：Mac 贴右上角、Windows 贴右下角，像系统通知一样浮在最上层，不抢键盘焦点。
// msg 第一段当标题，其余当正文。文字全走环境变量，不拼进脚本
async function ask(msg: string, defaultAllow: boolean, timeoutSec: number): Promise<Decision> {
  let cmd: string[];
  if (process.platform === "darwin") cmd = ["osascript", "-l", "JavaScript", scriptFile("confirm-mac.jxa", macScript, false)];
  else if (process.platform === "win32")
    cmd = ["powershell.exe", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", scriptFile("confirm-win.ps1", winScript, true)];
  else return "deny"; // 其他系统没有桌面浮窗

  const cut = msg.indexOf("\n\n");
  const env = {
    ...process.env,
    TOKENPET_TITLE: cut < 0 ? msg : msg.slice(0, cut),
    TOKENPET_MSG: cut < 0 ? "" : msg.slice(cut + 2).trim(),
    TOKENPET_ALLOW: tr("允许", "Allow"),
    TOKENPET_DENY: tr("拒绝", "Deny"),
    TOKENPET_DEFAULT: defaultAllow ? "allow" : "deny",
    TOKENPET_TIMEOUT: String(timeoutSec),
    TOKENPET_COUNTDOWN: tr("{0} 秒后自动关闭", "Closes in {0}s"),
  };
  const out = await new Promise<string>((resolve) => {
    let o = "";
    const p = spawn(cmd[0], cmd.slice(1), { stdio: ["ignore", "pipe", "ignore"], env, windowsHide: true });
    // 浮窗自己会倒计时关掉；多给几秒，脚本卡住才强杀
    const timer = setTimeout(() => p.kill(), (timeoutSec + 10) * 1000);
    p.stdout.on("data", (d) => (o += d));
    p.on("close", () => {
      clearTimeout(timer);
      resolve(o.trim());
    });
    p.on("error", () => {
      clearTimeout(timer);
      resolve("");
    });
  });
  return out === "allow" ? "allow" : out === "deny" ? "deny" : "timeout";
}

export function askToPair(deviceName: string, hostName: string, timeoutSec = 60): Promise<Decision> {
  return withLang(systemLang(), () => {
    const name = cleanName(deviceName);
    const msg = tr(`「${name}」想连接这台电脑（${hostName}），查看 AI 用量。\n\n是你自己的手机就点“允许”。`, `“${name}” wants to connect to this computer (${hostName}) to see your AI usage.\n\nIf it’s your phone, click Allow.`);
    return ask(msg, true, timeoutSec);
  });
}

// 手机申请遥控：除了确认是自己的手机，还要核对两边显示的数字一样。默认按钮是“拒绝”
// 申请 full 时多写两行，让人知道这台手机还能在电脑上发起 AI 对话；
// enables 为真表示这台电脑的遥控还关着，点允许会顺带打开，也要写明
export async function askToControl(
  deviceName: string,
  hostName: string,
  code: string,
  scope: ControlScope = "approve",
  enables = false,
  timeoutSec = 60,
): Promise<Decision> {
  const digits = code.replace(/\D/g, "").slice(0, 8);
  return withLang(systemLang(), () => {
    const name = cleanName(deviceName);
    const msg =
      tr(`「${name}」想遥控这台电脑（${hostName}）。\n\n`, `“${name}” wants Remote Control of this computer (${hostName}).\n\n`) +
      tr(`手机上显示的数字是 ${digits} 吗？\n\n`, `Does your phone show ${digits}?\n\n`) +
      tr("允许之后，这台手机可以：\n", "If you allow it, this phone can:\n") +
      tr("· 批准或拒绝 AI 要做的操作\n", "· Approve or deny actions the AI wants to take\n") +
      tr("· 看到 AI 要运行的命令和要改的文件\n", "· See the commands the AI wants to run and the files it wants to edit\n") +
      (scope === "full"
        ? tr(
            "· 在你电脑上的项目里发起 AI 对话，让 AI 读写文件、运行命令\n· 看到 AI 的全部回复\n",
            "· Start AI chats in projects on your computer, letting the AI read and write files and run commands\n· See all of the AI’s replies\n",
          )
        : "") +
      (enables ? tr("\n点允许会同时打开这台电脑的遥控。\n", "\nAllowing also turns on Remote Control on this computer.\n") : "") +
      tr("\n随时可以在 Tokling 面板里收回。", "\nYou can revoke this anytime in the Tokling panel.");
    return ask(msg, false, timeoutSec);
  });
}

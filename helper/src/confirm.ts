// 在电脑上弹一个“允许 / 拒绝”的确认框：手机点一下电脑，电脑这边点允许就连上
// 设备名来自手机，只当参数传给对话框，不拼进脚本，免得被注入
// 对话框是给坐在电脑前的人看的：按电脑的系统语言出，不跟手机
import { spawn } from "node:child_process";
import type { ControlScope } from "./types";
import { systemLang, tr, withLang } from "./i18n";

export type Decision = "allow" | "deny" | "timeout";

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => p.kill(), timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.on("close", () => {
      clearTimeout(timer);
      resolve(out.trim());
    });
    p.on("error", () => {
      clearTimeout(timer);
      resolve("");
    });
  });
}

function cleanName(deviceName: string): string {
  return deviceName.replace(/[\u0000-\u001f]/g, "").slice(0, 40) || tr("一台手机", "A phone");
}

// 弹“拒绝 / 允许”对话框。msg 只当参数（Mac）或环境变量（Windows）传，不拼进脚本
async function ask(msg: string, winMsg: string, defaultAllow: boolean, timeoutSec: number): Promise<Decision> {
  if (process.platform === "darwin") {
    // 按钮文字是写死在脚本里的常量，不来自手机
    const allow = tr("允许", "Allow");
    const deny = tr("拒绝", "Deny");
    const out = await run(
      "osascript",
      [
        "-e", "on run argv",
        "-e", `display dialog (item 1 of argv) with title "TokenPet" buttons {"${deny}", "${allow}"} default button "${defaultAllow ? allow : deny}" cancel button "${deny}" with icon caution giving up after ${timeoutSec}`,
        "-e", "end run",
        "--", msg,
      ],
      (timeoutSec + 5) * 1000,
    );
    if (out.includes("gave up:true")) return "timeout";
    return out.includes(`button returned:${allow}`) ? "allow" : "deny";
  }

  if (process.platform === "win32") {
    // 消息通过环境变量传进去，同样不拼进脚本
    const script =
      "Add-Type -AssemblyName PresentationFramework;" +
      `$r=[System.Windows.MessageBox]::Show($env:TOKENPET_MSG,'TokenPet','YesNo','Question','${defaultAllow ? "Yes" : "No"}');` +
      "Write-Output $r";
    const out = await new Promise<string>((resolve) => {
      let o = "";
      const p = spawn("powershell", ["-NoProfile", "-Command", script], {
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, TOKENPET_MSG: winMsg },
      });
      const timer = setTimeout(() => p.kill(), timeoutSec * 1000);
      p.stdout.on("data", (d) => (o += d));
      p.on("close", () => {
        clearTimeout(timer);
        resolve(o.trim());
      });
      p.on("error", () => resolve(""));
    });
    if (!out) return "timeout";
    return out === "Yes" ? "allow" : "deny";
  }

  // 其他系统没有桌面对话框
  return "deny";
}

export function askToPair(deviceName: string, hostName: string, timeoutSec = 60): Promise<Decision> {
  return withLang(systemLang(), () => {
    const name = cleanName(deviceName);
    const msg = tr(`「${name}」想连接这台电脑（${hostName}），查看 AI 用量。\n\n是你自己的手机就点“允许”。`, `“${name}” wants to connect to this computer (${hostName}) to see your AI usage.\n\nIf it’s your phone, click Allow.`);
    // Windows 的确认框按钮是“是 / 否”；其他系统只能用配对码
    const winMsg = tr(msg.replace("“允许”", "“是”"), msg.replace("click Allow", "click Yes")); // i18n-ok 两种语言各替换各的
    return ask(msg, winMsg, true, timeoutSec);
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
      tr("\n随时可以在 TokenPet 面板里收回。", "\nYou can revoke this anytime in the TokenPet panel.");
    return ask(msg, msg, false, timeoutSec);
  });
}

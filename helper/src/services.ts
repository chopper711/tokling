// 每家服务在控制面板里怎么说明、怎么修。读法本身在 providers/ 下
// 给人看的字段写成 getter：每次读都按当前语言出（面板请求带的 Accept-Language）
import { REGISTRY } from "./control/registry";
import { type KeyName } from "./keys";
import type { Tool } from "./types";
import { tr } from "./i18n";

export interface ServiceInfo {
  name: string;
  /** 没检测到时告诉用户怎么装上 */
  setup?: string;
  /** 修复按钮的文字：点了在终端里打开对应的登录命令 */
  fix?: string;
  /** 用 API Key 的服务：面板里给一个输入框 */
  keyField?: boolean;
  keyName?: KeyName;
  /** 去哪拿 Key：按钮文字、打开的网页、网页里找哪一项 */
  keyLink?: { label: string; url: string; where: string };
  /** 在终端里跑的登录命令 */
  login?: string;
  /** 终端打开后告诉用户接下来怎么做 */
  loginTip?: string;
  /** 本机没装这个命令行工具时，给的安装命令 */
  install?: { tool: Tool; cmd: string };
}

export const SERVICE_INFO: Record<string, ServiceInfo> = {
  codex: {
    name: "Codex",
    get setup() {
      return tr("没检测到 Codex。装好 Codex 并登录 ChatGPT 账号后就能读到", "Codex not found. Install Codex and sign in with your ChatGPT account to see it here.");
    },
    get fix() {
      return tr("在终端里登录 Codex", "Sign In to Codex in Terminal");
    },
    login: "codex login",
    get loginTip() {
      return tr("终端里会打开浏览器，用 ChatGPT 账号登录。登录好后回来点右上角的「刷新」。", "Terminal will open your browser. Sign in with your ChatGPT account, then come back and click Refresh at the top right.");
    },
    install: { tool: "codex", cmd: "npm install -g @openai/codex" },
  },
  claude: {
    name: "Claude Code",
    get setup() {
      return tr("没检测到 Claude Code。装好 Claude Code 并登录后就能读到", "Claude Code not found. Install Claude Code and sign in to see it here.");
    },
    get fix() {
      return tr("在终端里登录 Claude Code", "Sign In to Claude Code in Terminal");
    },
    // 光跑 claude 进的是对话界面，不一定会让人登录；auth login 直接走登录流程
    login: "claude auth login",
    get loginTip() {
      return tr(
        "终端里会打开浏览器，按提示登录 Claude 账号，登录好后回来点右上角的「刷新」。如果终端里说不认识 auth（Claude Code 版本旧），就在终端里输入 claude 回车，出现界面后输入 /login 回车，再按提示在浏览器里登录。",
        "Terminal will open your browser. Sign in to your Claude account, then come back and click Refresh at the top right. If Terminal says it doesn’t know auth (older Claude Code), type claude and press Return, then type /login and follow the prompts in your browser.",
      );
    },
    install: { tool: "claude", cmd: "npm install -g @anthropic-ai/claude-code" },
  },
  antigravity: {
    name: "Antigravity",
    get setup() {
      return tr(
        "没检测到 Antigravity 的命令行工具。先在电脑上装 Antigravity（antigravity.google），打开后「设置」→ 安装命令行工具，装好后回来点刷新",
        "Antigravity CLI not found. Install Antigravity (antigravity.google), open Settings → Install command line tool, then come back and click Refresh.",
      );
    },
  },
  grok: {
    name: "Grok",
    get setup() {
      return tr(
        "没检测到 Grok 命令行。在电脑上装好 Grok（docs.grok.com 里的 Grok Build），在终端运行 grok login 登录后回来点刷新",
        "Grok CLI not found. Install Grok (Grok Build at docs.grok.com), run grok login in Terminal, then come back and click Refresh.",
      );
    },
    get fix() {
      return tr("在终端里登录 Grok", "Sign In to Grok in Terminal");
    },
    login: "grok login",
    get loginTip() {
      return tr("终端里会打开浏览器，用 X / Grok 账号登录。登录好后回来点右上角的「刷新」。", "Terminal will open your browser. Sign in with your X / Grok account, then come back and click Refresh at the top right.");
    },
  },
  cursor: {
    name: "Cursor",
    get setup() {
      return tr("没检测到 Cursor 的登录。在电脑上打开 Cursor 并登录账号后，回来点刷新", "No Cursor sign-in found. Open Cursor on this computer and sign in, then come back and click Refresh.");
    },
  },
  deepseek: {
    name: "DeepSeek",
    get setup() {
      return tr("填上 DeepSeek 的 API Key 就能看余额", "Add your DeepSeek API key to see your balance");
    },
    keyField: true,
    keyName: "deepseek",
    get keyLink() {
      return { label: tr("去 DeepSeek 拿 Key", "Get a DeepSeek Key"), url: "https://platform.deepseek.com", where: "platform.deepseek.com → API keys" };
    },
  },
  kimi: {
    get name() {
      return tr("Kimi 开放平台", "Kimi Open Platform");
    },
    get setup() {
      return tr("填上 Kimi 开放平台的 API Key 就能看余额", "Add your Kimi Open Platform API key to see your balance");
    },
    keyField: true,
    keyName: "kimi",
    get keyLink() {
      return {
        label: tr("去 Kimi 开放平台拿 Key", "Get a Kimi Key"),
        url: "https://platform.moonshot.cn",
        where: tr("platform.moonshot.cn → API Key 管理", "platform.moonshot.cn → API Key Management"),
      };
    },
  },
  "kimi-code": {
    name: "Kimi Code",
    get setup() {
      return tr("填上 Kimi Code 的 Key（sk-kimi- 开头）就能看会员额度", "Add your Kimi Code key (starts with sk-kimi-) to see your membership quota");
    },
    keyField: true,
    keyName: "kimiCode",
    get keyLink() {
      return {
        label: tr("去 Kimi 拿 Key", "Get a Kimi Key"),
        url: "https://www.kimi.com",
        where: tr(
          "登录 kimi.com，在 Kimi Code 会员页里创建 sk-kimi- 开头的 Key（开放平台的 Key 不行）",
          "Sign in at kimi.com and create a key starting with sk-kimi- on the Kimi Code membership page (Open Platform keys won’t work)",
        ),
      };
    },
  },
};

/** Mac 上读 Claude 登录凭据时钥匙串被拒（点了“拒绝”、弹窗没人理超时）给用户看的话 */
export const KEYCHAIN_DENIED = "Mac 弹出钥匙串窗口时，输入开机密码并点「始终允许」，然后回来点刷新"; // i18n-ok 英文见 keychainDenied
const KEYCHAIN_DENIED_EN = "When your Mac shows the Keychain prompt, enter your login password and click Always Allow, then come back and click Refresh";
export const keychainDenied = () => tr(KEYCHAIN_DENIED, KEYCHAIN_DENIED_EN);
/** 是不是钥匙串被拒那句（两种语言都认：报错可能是在另一种语言下生成的） */
export const isKeychainDenied = (s: string | null | undefined) => s === KEYCHAIN_DENIED || s === KEYCHAIN_DENIED_EN;

/**
 * Mac 上 security 命令读钥匙串失败的原因。44 是钥匙串里没有这一项（这台电脑没登录过 Claude Code）；
 * 其他（点了拒绝、弹窗没人理超时被杀掉等）都当作没给读取权限
 */
export function keychainFailure(e: unknown): "missing" | "denied" {
  return (e as { status?: unknown } | null)?.status === 44 ? "missing" : "denied";
}

/**
 * 电脑上没装 AI 工具时，面板「遥控」里给的装法（手机端 iOS `ToolInstallGuide` 里是同样的话，改了两边一起改）。
 * before：先说什么；cmd：要复制到终端运行的安装命令（Antigravity 没有，要装桌面应用）；after：装完怎么登录，login 是里面那条命令
 */
export const TOOL_INSTALL: Record<Tool, { before: string; cmd?: string; after: string; login: string }> = Object.fromEntries(
  REGISTRY.filter((d) => d.suggestInstall).map((d) => [
    d.id,
    {
      get before() {
        return d.install().before;
      },
      ...(d.install().command ? { cmd: d.install().command } : {}),
      get after() {
        return d.install().after;
      },
      login: d.loginCommand ?? d.commands[0]!,
    },
  ]),
);

/** 按当前语言取一份 TOOL_INSTALL 的普通对象（getter 不进 JSON 也照样展开，这里显式拷一份更清楚） */
export const toolInstall = (): Record<Tool, { before: string; cmd?: string; after: string; login: string }> =>
  Object.fromEntries(Object.entries(TOOL_INSTALL).map(([k, v]) => [k, { before: v.before, ...(v.cmd ? { cmd: v.cmd } : {}), after: v.after, login: v.login }])) as any;

/** Codex 太旧、认不出钩子时的升级命令 */
export const CODEX_UPGRADE_CMD = "npm install -g @openai/codex@latest";

/** 钩子开关关着时的说明 */
export const HOOK_OFF_TIP = // i18n-ok 英文见 hookOffTip
  "关着时，电脑上直接开的 Claude Code、Codex 只能在电脑上批准。Antigravity 暂不支持，它的会话只能在电脑上批准。打开后，手机要开着 Tokling 才会发过去，否则照常在电脑上问";
export const hookOffTip = () =>
  tr(
    HOOK_OFF_TIP,
    "When off, Claude Code and Codex sessions you start on the computer can only be approved there. Antigravity isn’t supported yet; its sessions are always approved on the computer. When on, requests go to your phone only while Tokling is open on it; otherwise you’re asked on the computer as usual.",
  );

/** 怎么装 Node.js 自带的 npm：装命令行工具前的前提 */
export const NPM_TIP = "要先有 Node.js：没有的话到 nodejs.org 下载安装，装好后重新打开终端再运行。"; // i18n-ok 英文见 npmTip
export const npmTip = () => tr(NPM_TIP, "You need Node.js first: if you don’t have it, download it from nodejs.org, then reopen Terminal and run the command. ");

/** 跑一条命令，返回退出码。测试时换掉，不真的打开终端 */
export type Runner = (cmd: string[]) => Promise<number>;

const defaultRun: Runner = async (cmd) => {
  try {
    const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: false });
    // 第一次控制终端时 Mac 会弹“是否允许”的框，等用户点完；太久没人理就当失败
    const timer = setTimeout(() => p.kill(), 60_000);
    const code = await p.exited;
    clearTimeout(timer);
    return code;
  } catch {
    return -1;
  }
};

export type LoginResult = { ok: true; tip: string } | { ok: false; error: string; cmd?: string };

/** 在系统终端里打开登录命令，让用户自己完成登录（密码、验证码都由用户在官方流程里输） */
export async function openLoginTerminal(id: string, run: Runner = defaultRun, platform: string = process.platform): Promise<LoginResult> {
  const info = SERVICE_INFO[id];
  const cmd = info?.login;
  if (!cmd) return { ok: false, error: tr("这个服务没有登录命令", "This service has no sign-in command") };
  const tip = info.loginTip ?? tr("按终端里的提示登录，登录好后回来点右上角的「刷新」。", "Follow the prompts in Terminal to sign in, then come back and click Refresh at the top right.");
  if (platform === "darwin") {
    // 第一次用要用户在“自动化”权限里允许；不允许时 osascript 退出码不是 0
    const code = await run(["osascript", "-e", `tell application "Terminal" to activate`, "-e", `tell application "Terminal" to do script "${cmd}"`]);
    if (code === 0) return { ok: true, tip };
    return {
      ok: false,
      error: tr(
        "Mac 没让小助手打开终端：到「系统设置 → 隐私与安全性 → 自动化」里给 Tokling Helper 打开「终端」。也可以自己打开终端粘贴这条命令：",
        "macOS didn’t let the Helper open Terminal. Go to System Settings → Privacy & Security → Automation and turn on Terminal for Tokling Helper. Or open Terminal yourself and paste this command:",
      ),
      cmd,
    };
  }
  if (platform === "win32") {
    const code = await run(["cmd", "/c", "start", "Tokling", "cmd", "/k", cmd]);
    if (code === 0) return { ok: true, tip };
    return { ok: false, error: tr("没能打开命令行窗口。可以在开始菜单里搜「命令提示符」打开，粘贴这条命令回车：", "Couldn’t open a Command Prompt window. Search for Command Prompt in the Start menu, open it, paste this command and press Enter:"), cmd };
  }
  return { ok: false, error: tr("在终端里运行这条命令：", "Run this command in Terminal:"), cmd };
}

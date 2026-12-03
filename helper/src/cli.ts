#!/usr/bin/env bun
// tokenpet 命令行入口
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configPath, DATA_DIR, HOME, loadConfig, portFor, saveConfig } from "./config";
import { sessionsCommand, watchCommand } from "./sessions/cli";
import { Helper } from "./server";
import { loadMacAgent, openPanel, setAutostart } from "./autostart";
import { showWinTrayPanel, startWinTray } from "./tray-win";
import { runningFromTemp } from "./hostinfo";
import { buildSnapshot } from "./snapshot";
import { deepseekSnapshot, kimiCodeSnapshot, kimiSnapshot } from "./providers/others";
import { antigravitySnapshot } from "./providers/antigravity";
import type { ProviderSnapshot } from "./types";
import { VERSION } from "./version";
import { DEFAULT_UPDATE_URL, UpdateChecker } from "./update";
import { bypassProxyForLoopback, runPermissionHook } from "./control/hookcli";
import { makeHookManager } from "./server";
import { setChosenLang } from "./i18n";

const [cmd = "serve", ...args] = process.argv.slice(2);

// Claude Code / Codex 的权限钩子：必须在任何打印、加载配置之前处理，标准输出里只能有钩子的回复，退出码永远是 0
if (cmd === "hook" && args[0] === "permission") {
  let out = "";
  try {
    // 用户常开着 HTTP_PROXY，Bun 的 fetch 连 127.0.0.1 也会走代理：钩子内容（命令原文）不该经过代理
    bypassProxyForLoopback(process.env);
    const stdin = await Bun.stdin.text();
    out = await runPermissionHook(stdin, { port: hookPort(), tool: args[1] === "codex" ? "codex" : "claude" });
  } catch {
    out = "";
  }
  try {
    if (out) await Bun.write(Bun.stdout, out);
  } catch {}
  process.exit(0);
}

/** 钩子用的端口：优先 TOKENPET_PORT；没有才读配置（读配置可能顺手建文件）；读不了就用默认端口 */
function hookPort(): number {
  const p = Number(process.env.TOKENPET_PORT);
  if (Number.isInteger(p) && p > 0) return p;
  try {
    return portFor(loadConfig());
  } catch {
    return 47615;
  }
}

// Windows 版是窗口程序，没有命令行窗口，输出会丢：同时写进 ~/.tokenpet/helper.log 方便查问题
if (process.platform === "win32") {
  const { appendFileSync, mkdirSync: mk } = await import("node:fs");
  const log = join(DATA_DIR, "helper.log");
  mk(DATA_DIR, { recursive: true });
  const tee = (orig: (...a: any[]) => void) => (...a: any[]) => {
    try {
      appendFileSync(log, `[${new Date().toLocaleString("zh-CN")}] ${a.map((x) => (typeof x === "string" ? x : x instanceof Error ? x.stack : JSON.stringify(x))).join(" ")}\n`);
    } catch {}
    orig(...a);
  };
  console.log = tee(console.log.bind(console));
  console.error = tee(console.error.bind(console));
}
const cfg = loadConfig();
setChosenLang(cfg.lang ?? null); // 电脑端语言：面板上手动选过就用选的

const KEY_NAMES: Record<string, keyof typeof cfg.apiKeys> = { deepseek: "deepseek", kimi: "kimi", "kimi-code": "kimiCode" };

const CHECKS: Record<string, (c: typeof cfg) => Promise<ProviderSnapshot>> = {
  deepseek: deepseekSnapshot,
  kimi: kimiSnapshot,
  "kimi-code": kimiCodeSnapshot,
  antigravity: antigravitySnapshot,
};

/** 打一次官方接口，把拿到的东西原样摆出来，方便和官网控制台对数 */
async function check(name: string) {
  const t0 = Date.now();
  const p = await CHECKS[name](cfg);
  const ms = Date.now() - t0;
  const mark = p.status === "ok" ? "✅" : p.status === "notConfigured" ? "⚪️" : "❌";
  console.log(`${mark} ${p.name}  ${ms} ms`);
  if (p.source) console.log(`   来源：${p.source}`);
  if (p.balance) {
    const b = p.balance;
    console.log(`   余额：${b.amount} ${b.currency}（${b.detail ?? ""}）`);
    if (b.trackedDays) console.log(`   花费：今天 ${b.spentToday ?? 0}，近 ${Math.min(30, b.trackedDays)} 天 ${b.spent30d ?? 0}（按余额变化算，充值不算）`);
  }
  if (p.plan) console.log(`   档位：${p.plan}`);
  for (const w of p.windows) console.log(`   ${w.label}：已用 ${w.usedPercent.toFixed(1)}%，${w.resetsAt ? `重置 ${new Date(w.resetsAt).toLocaleString("zh-CN")}` : "无重置时间"}`);
  if (p.error) console.log(`   ${p.status === "notConfigured" ? "未配置" : "出错"}：${p.error}`);
  return p.status === "ok";
}

function showPairCode(code: string, mins = 10) {
  console.log("");
  console.log("  ┌──────────────────────────────┐");
  console.log(`  │   手机配对码：  ${code.split("").join(" ")}   │`);
  console.log("  └──────────────────────────────┘");
  console.log(`  手机和电脑连同一个 Wi-Fi，打开 Tokling → 设置 → 连接电脑，点这台电脑就能连上。`);
  console.log(`  找不到这台电脑的话，在同一页点「用配对码和地址连接」，输入上面的 6 位数（${mins} 分钟内有效）。`);
  console.log("");
}

/** 打开面板：Windows 上先让托盘弹出它的面板，托盘不在才用 Edge 窗口打开 */
async function showPanel(port: number) {
  if (await showWinTrayPanel(port)) return;
  openPanel(port);
}

async function main() {
  switch (cmd) {
    case "serve": {
      const port = portFor(cfg);
      // 已经有一个在跑（比如又双击了一次）：打开面板就走，不再起第二个
      const running = await fetch(`http://127.0.0.1:${port}/v1/hello`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok).catch(() => false);
      if (running) {
        console.log("小助手已经在运行，打开控制面板");
        if (!args.includes("--quiet")) await showPanel(port);
        break;
      }
      const h = new Helper(cfg);
      h.start();
      if (process.platform === "win32" && !args.includes("--no-tray")) {
        const firstRun = !cfg.devices.length;
        // 第一次用：托盘起来后直接把面板弹出来教用户连手机；从压缩包里直接打开的，也弹出来提醒先解压
        startWinTray(port, firstRun, configPath(), firstRun || runningFromTemp());
      }
      console.log(`Tokling 小助手已启动：${cfg.hostName}，端口 ${portFor(cfg)}`);
      console.log(`配置文件：${configPath()}`);
      if (cfg.devices.length) console.log(`已配对设备：${cfg.devices.map((d) => d.name).join("、")}`);
      showPairCode(h.newPairCode());
      break;
    }
    case "ui": {
      await showPanel(portFor(cfg));
      break;
    }
    case "pair": {
      try {
        const res = await fetch(`http://127.0.0.1:${portFor(cfg)}/local/pair-code`, { method: "POST" });
        const j: any = await res.json();
        showPairCode(j.code, Math.round(j.expiresInSec / 60));
      } catch {
        console.error("小助手没在运行。先运行 tokenpet serve（或 tokenpet install 装成开机自启）");
        process.exit(1);
      }
      break;
    }
    case "snapshot": {
      const s = await buildSnapshot(cfg);
      console.log(JSON.stringify(s, null, args.includes("--compact") ? 0 : 2));
      break;
    }
    case "sessions": {
      await sessionsCommand(cfg, args);
      break;
    }
    case "watch": {
      await watchCommand(cfg, args);
      break;
    }
    case "key": {
      const [name, value] = args;
      const field = KEY_NAMES[name ?? ""];
      if (!field) {
        console.error("用法：tokenpet key <deepseek|kimi|kimi-code> <API Key>   （Key 留空表示删除）");
        process.exit(1);
      }
      if (value) cfg.apiKeys[field] = value;
      else delete cfg.apiKeys[field];
      saveConfig(cfg);
      console.log(value ? `已保存 ${name} 的 Key，马上验证一次：` : `已删除 ${name} 的 Key`);
      if (value && !(await check(name))) process.exitCode = 1;
      break;
    }
    case "version":
    case "--version":
    case "-v": {
      console.log(`Tokling 小助手 ${VERSION}`);
      const cfg = loadConfig();
      const u = new UpdateChecker(() => process.env.TOKENPET_UPDATE_URL ?? cfg.updateUrl ?? DEFAULT_UPDATE_URL);
      if (!u.enabled) break;
      try {
        const up = await u.check();
        console.log(up ? `有新版本 ${up.version}${up.notes ? "：" + up.notes : ""}${up.url ? "\n下载：" + up.url : ""}` : "已经是最新版本");
      } catch (e) {
        console.log(`没查到新版本：${(e as Error).message}`);
      }
      break;
    }
    case "doctor": {
      // 逐个打官方接口，看数据是不是真的拿到了
      const names = args.length ? args : Object.keys(CHECKS);
      let ok = true;
      for (const n of names) {
        if (!CHECKS[n]) { console.error(`不认识 ${n}，可选：${Object.keys(CHECKS).join(" ")}`); continue; }
        ok = (await check(n)) && ok;
      }
      if (!ok) process.exitCode = 1;
      break;
    }
    case "price": {
      const [name, value] = args;
      if (!name) {
        console.error("用法：tokenpet price <codex|claude|antigravity|kimi-code> <每月美元>   （不填数字表示恢复自动识别）");
        process.exit(1);
      }
      if (value) cfg.monthlyPriceUSD[name] = Number(value);
      else delete cfg.monthlyPriceUSD[name];
      saveConfig(cfg);
      console.log(value ? `${name} 月费设为 $${value}` : `${name} 月费恢复自动识别`);
      break;
    }
    case "interval": {
      const m = Number(args[0]);
      if (![5, 10, 20].includes(m)) {
        console.log(`现在每 ${cfg.refreshMinutes} 分钟自动拉一次额度。改：tokenpet interval <5|10|20>（正在运行的小助手要重启才生效，手机设置里改则立即生效）`);
        break;
      }
      cfg.refreshMinutes = m;
      saveConfig(cfg);
      console.log(`自动刷新改成每 ${m} 分钟一次`);
      break;
    }
    case "devices": {
      if (args[0] === "clear") {
        cfg.devices = [];
        saveConfig(cfg);
        console.log("已清空所有配对设备，手机需要重新配对");
      } else if (!cfg.devices.length) console.log("还没有配对设备");
      else cfg.devices.forEach((d, i) => console.log(`${i + 1}. ${d.name}（${d.pairedAt.slice(0, 16).replace("T", " ")}）`));
      break;
    }
    case "install": {
      // 装成登录后自动运行
      const err = setAutostart(true);
      if (err) {
        console.error(err + "（bun run build:mac / build:win 生成 dist/ 下的可执行文件）");
        process.exit(1);
      }
      if (process.platform === "darwin") console.log(`已安装开机自启：${loadMacAgent()}`);
      else console.log("已安装开机自启");
      console.log(`日志：${join(DATA_DIR, "helper.log")}。运行 tokenpet ui 打开控制面板连接手机。`);
      break;
    }
    case "uninstall": {
      setAutostart(false);
      console.log("已取消开机自启");
      break;
    }
    case "uninstall-hook": {
      const err = await makeHookManager().uninstall();
      if (err) {
        console.error(err);
        process.exit(1);
      }
      // 开关也关上：不然小助手下次启动会按开关补装回去
      const cfg = loadConfig();
      if (cfg.control.hook) {
        cfg.control.hook = false;
        saveConfig(cfg);
      }
      console.log("已从 Claude Code、Codex 的设置里卸掉 Tokling 的权限钩子（没装过就什么也没改）");
      break;
    }
    default:
      console.log(`tokenpet 命令：
  serve                 启动小助手（默认）
  ui                    打开本机控制面板（连手机、看额度、改设置）
  pair                  生成新的手机配对码
  snapshot              打印一次完整数据（调试用）
  key <服务> <Key>      填 API Key：deepseek / kimi / kimi-code
  doctor [服务...]      逐个调官方接口，核对数据是不是真的拿到了
  price <服务> <美元>   手动设订阅月费
  interval <5|10|20>   多久自动拉一次额度（默认 10 分钟）
  devices [clear]       查看或清空已配对的手机
  sessions [--json]     打印 AI 会话状态和"需要操作"推断的误报统计
  watch [--all]         实时打印会话事件（--all 连重建/补读的也打）
  install / uninstall   开机自启
  uninstall-hook        从 Claude Code、Codex 里卸掉 Tokling 的权限钩子
  version               显示版本号，顺便查有没有新版本`);
  }
}

main();

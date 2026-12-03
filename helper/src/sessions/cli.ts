// tokenpet sessions / tokenpet watch：调试和对数用
import type { Config } from "../config";
import { loadPricing } from "../pricing";
import type { SessionEvent } from "../types";
import { backtestPermissions } from "./backtest";
import { RULES, type Sess } from "./machine";
import { PERM_STATS_PATH } from "./permstats";
import { listSessionFiles, SessionTracker } from "./tracker";
import { resolveDeep } from "../i18n";

const STATE_ZH: Record<string, string> = { working: "进行中", needsAction: "需要操作", failed: "出错", stalled: "可能卡住", idle: "空闲", gone: "已退场" };
const PHASE_ZH: Record<string, string> = { thinking: "思考", tool: "用工具", writing: "写回复", compacting: "整理上下文", retrying: "重试", subagent: "子任务" };
const NEED_ZH: Record<string, string> = { permission: "等批准", choice: "等你选择", reply: "等你回复" };

function dur(sec: number) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

function tok(n: number) {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
}

function describe(s: Sess, now: number) {
  let st = STATE_ZH[s.state] ?? s.state;
  if (s.state === "needsAction" && s.need) st += `·${NEED_ZH[s.need]}`;
  else if (s.phase && (s.state === "working" || s.state === "stalled")) st += `·${PHASE_ZH[s.phase]}`;
  if (s.confidence === "guess") st = `可能${st}`;
  const parts = [st];
  if (s.turn) parts.push(`本轮 ${dur((now - s.turn.startedAt) / 1000)}`, `${tok(s.turn.tokens)} token`, `$${s.turn.costUSD.toFixed(2)}`, `${s.turn.toolCalls} 次工具`);
  const subs = s.runningSubagents(now);
  if (subs) parts.push(`子任务 ×${subs}`);
  if (s.queued) parts.push(`排队 ${s.queued}`);
  if (s.contextPercent !== undefined) parts.push(`上下文 ${s.contextPercent}%`);
  if (s.action) parts.push(`[${s.action.kind}] ${s.action.name}${s.action.summary ? `：${s.action.summary.replace(/\s+/g, " ").slice(0, 50)}` : ""}`);
  if (s.last && !s.turn) parts.push(`上一轮 ${s.last.outcome} ${dur(s.last.durationSec)}${s.last.reason ? `（${s.last.reason}）` : ""}`);
  parts.push(`${dur((now - s.activeT(now)) / 1000)} 前有动静`);
  return parts.join(" · ");
}

export async function sessionsCommand(cfg: Config, args: string[]) {
  await loadPricing().catch(() => {});
  const tracker = new SessionTracker({ level: () => cfg.contentLevel });
  const t0 = Date.now();
  tracker.rebuild();
  // 再推进一次，让进程检查和权限推断按现在的时间跑一遍
  tracker.poll();
  if (args.includes("--json")) {
    console.log(JSON.stringify(tracker.state(), null, 2));
    return;
  }
  const now = Date.now();
  const list = tracker.rawSessions().sort((a, b) => b.activeT() - a.activeT());
  console.log(`盯着 ${tracker.watchedFiles()} 个日志文件，重建用了 ${Date.now() - t0} ms。内容档位：${cfg.contentLevel}（这里是本机打印，按"详细"显示）\n`);
  if (!list.length) console.log("现在没有活跃的会话（30 分钟内没动静的都算退场）");
  for (const s of list) {
    const proj = s.cwd ? s.cwd.split(/[\\/]/).filter(Boolean).pop() : "?";
    console.log(`${s.tool === "claude" ? "Claude" : "Codex "} ${proj}${s.title ? ` 「${s.title.slice(0, 30)}」` : ""}  ${s.entry ?? ""}${s.model ? ` ${s.model}` : ""}`);
    console.log(`       ${describe(s, now)}`);
    console.log(`       ${s.key}`);
  }
  const t = tracker.state().today;
  console.log(`\n今天：完成 ${t.turnsDone} 轮，中断 ${t.turnsAborted} 轮，AI 干活 ${dur(t.workSec)}，最长一轮 ${dur(t.longestTurnSec)}（每个日志只读最后 4 MB，超长会话会少算）`);

  const p = tracker.stats.perm;
  console.log(`\n"需要操作·权限"推断（本次运行）：推断 ${p.guesses} 次，事后确认是人工点的 ${p.confirmed}，误报 ${p.falsePositives}，无法核对 ${p.unknown}`);
  const tot = tracker.permTotals();
  if (tot) {
    const checked = tot.confirmed + tot.falsePositives;
    const rate = checked ? `，误报率 ${((tot.falsePositives / checked) * 100).toFixed(0)}%` : "";
    console.log(`"需要操作·权限"推断（小助手运行期间累计，${new Date(tot.since).toLocaleString("zh-CN")} 起）：推断 ${tot.guesses} 次，人工点的 ${tot.confirmed}，误报 ${tot.falsePositives}，无法核对 ${tot.unknown}${rate}`);
    const worst = Object.entries(tot.byTool).filter(([, v]) => v.falsePositives > 0).sort((a, b) => b[1].falsePositives - a[1].falsePositives).slice(0, 5);
    if (worst.length) console.log(`  误报最多：${worst.map(([k, v]) => `${k} ${v.falsePositives}/${v.guesses}`).join("，")}`);
  } else console.log(`"需要操作·权限"推断累计：还没有记录（tokenpet serve 运行时才记，存在 ${PERM_STATS_PATH}）`);
  const files = listSessionFiles(Date.now() - 7 * 86400e3).filter((f) => f.tool === "claude" && !f.sub).map((f) => f.path);
  const b = backtestPermissions(files);
  const prec = b.truePositive + b.falsePositive ? ((b.truePositive / (b.truePositive + b.falsePositive)) * 100).toFixed(0) : "-";
  console.log(`回放最近 7 天 ${files.length} 个 Claude 日志（每个只看最后 8 MB，历史里没有进程信息）：`);
  console.log(`  有权限记录的工具调用 ${b.calls} 次，其中人工点的 ${b.userDecided} 次（${b.quickUser} 次在 ${RULES.permWaitMs / 1000} 秒内就点了，本来就不提醒）`);
  console.log(`  规则判"在等"：对 ${b.truePositive}，误报 ${b.falsePositive}（准确率 ${prec}%）；漏报 ${b.falseNegative}`);
  console.log(`  回放少了"看子进程"那一条，慢命令都会算成误报，实际运行时误报会比这里低`);
}

export async function watchCommand(_cfg: Config, args: string[]) {
  await loadPricing().catch(() => {});
  const all = args.includes("--all");
  const tracker = new SessionTracker({ level: () => "detail" });
  const fmt = (e: SessionEvent) => {
    const s = e.session;
    const flags = [e.replayed ? "补读" : "", e.quiet ? "短任务" : ""].filter(Boolean).join(",");
    const st = `${STATE_ZH[s.state] ?? s.state}${s.need ? `·${NEED_ZH[s.need]}` : s.phase ? `·${PHASE_ZH[s.phase]}` : ""}${s.confidence === "guess" ? "（推测）" : ""}`;
    const act = s.action ? ` ${s.action.name}${s.action.summary ? `：${s.action.summary}` : ""}` : "";
    const last = (e.type === "done" || e.type === "aborted" || e.type === "failed") && s.last ? ` 用时 ${dur(s.last.durationSec)} ${tok(s.last.tokens)} token${s.last.reason ? ` ${s.last.reason}` : ""}` : "";
    return `${new Date(e.at).toLocaleTimeString("zh-CN")} #${e.seq} ${e.type.padEnd(11)} ${s.tool} ${s.project ?? "?"} ${st}${act}${last}${flags ? ` [${flags}]` : ""}`;
  };
  tracker.subscribe((e) => {
    if (all || !e.replayed) console.log(fmt(resolveDeep(e)));
  });
  tracker.start();
  const st = tracker.state();
  console.log(`盯着 ${tracker.watchedFiles()} 个日志文件，当前 ${st.sessions.length} 个会话（${st.sessions.map((s) => `${s.project ?? s.tool}:${s.state}`).join("，") || "无"}）。Ctrl+C 退出。`);
  process.on("SIGINT", () => {
    tracker.stop();
    process.exit(0);
  });
  await new Promise(() => {});
}

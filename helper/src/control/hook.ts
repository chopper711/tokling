// 终端会话的 PermissionRequest 钩子：把钩子输入翻译成待批准，把手机的决定翻译回钩子的标准输出；
// 以及往用户的配置文件里装、卸我们这一条钩子。Claude Code 写在 settings.json，Codex 写在 $CODEX_HOME/hooks.json，
// 两家的格式一样（hooks.PermissionRequest[] → { matcher, hooks: [{ type, command, timeout }] }），输入输出也一样（实测）。
// 配置是用户自己的：读不懂就一个字节都不动，卸载后不留痕迹。
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { selfExe } from "../autostart";
import { DATA_DIR } from "../config";
import type { Approval, Tool } from "../types";
import { describeTool } from "./describe";
import { tr } from "../i18n";

export const HOOK_TIMEOUT_SEC = 900;

/** Claude Code 发给 PermissionRequest 钩子的东西里我们用到的字段 */
export interface HookInput {
  session_id: string;
  cwd?: string;
  permission_mode?: string;
  tool_name: string;
  tool_input?: Record<string, unknown>;
  /** 会话日志 jsonl 的绝对路径，用来发现终端那边已经处理了 */
  transcript_path?: string;
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** 不认识的结构返回 null */
export function parseHookInput(raw: unknown): HookInput | null {
  if (!isObject(raw)) return null;
  const { session_id, tool_name, cwd, permission_mode, tool_input, transcript_path } = raw;
  if (typeof session_id !== "string" || !session_id) return null;
  if (typeof tool_name !== "string" || !tool_name) return null;
  const h: HookInput = { session_id, tool_name };
  if (typeof cwd === "string") h.cwd = cwd;
  if (typeof permission_mode === "string") h.permission_mode = permission_mode;
  if (isObject(tool_input)) h.tool_input = tool_input;
  if (typeof transcript_path === "string") h.transcript_path = transcript_path;
  return h;
}

/** 装钩子的两家；Antigravity 没有 PermissionRequest 这类事件，装不了 */
export type HookTool = Extract<Tool, "claude" | "codex">;

/** tool 是钩子从哪家来的：Codex 的 session_id 就是线程 id，会话键和手机发起的对话一样写成 codex:<id> */
export function approvalFromHook(h: HookInput, tool: HookTool = "claude"): Omit<Approval, "id" | "createdAt" | "expiresAt"> {
  const { kind, title, detail } = describeTool(h.tool_name, h.tool_input ?? {});
  const project = h.cwd?.split(/[\\/]/).filter(Boolean).pop();
  return {
    sessionKey: `${tool}:${h.session_id}`,
    source: "hook",
    tool: h.tool_name,
    kind,
    title,
    detail,
    canAllowForSession: false,
    ...(project ? { project } : {}),
  };
}

/** 小助手回给钩子子命令的；子命令再翻译成 Claude Code 要的格式 */
export type HookReply = { decision: "allow" } | { decision: "deny"; message: string } | { decision: "none" };

/** Claude Code 和 Codex 要的标准输出（两家一样）；none 返回空串（不表态，照常在终端里问） */
export function hookStdout(r: HookReply): string {
  if (r.decision === "allow") {
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
  }
  if (r.decision === "deny") {
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: r.message } },
    });
  }
  return "";
}

// ---------- settings.json ----------

export function claudeSettingsPath(): string {
  return join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json");
}

/**
 * 钩子里要写的命令。编译后是 "<execPath>" hook permission；开发时是 "<bun>" "<cli.ts 绝对路径>" hook permission。
 * Codex 的在末尾多一个 codex，小助手靠它分辨请求是哪家来的（Claude 的保持老样子，已装的不用动）
 */
export function hookCommand(tool: HookTool = "claude"): string {
  const exe = selfExe();
  const tail = tool === "codex" ? " hook permission codex" : " hook permission";
  if (exe) return `"${exe}"${tail}`;
  return `"${process.execPath}" "${join(import.meta.dir, "..", "cli.ts")}"${tail}`;
}

/** 各家配置文件的说法：报错文案、备份文件名前缀 */
export interface HookTarget {
  tool: HookTool;
  /** 报错里怎么称呼这家 */
  label: string;
  /** 备份文件名前缀 */
  backup: string;
  /** 配置目录不存在时的提示 */
  noDir: (dir: string) => string;
}

export const CLAUDE_TARGET: HookTarget = {
  tool: "claude",
  label: "Claude Code",
  backup: "claude-settings",
  noDir: (dir) => tr(`没找到 Claude Code 的配置目录（${dir}），先运行一次 claude`, `Couldn’t find Claude Code’s config folder (${dir}). Run claude once first.`),
};

export const CODEX_TARGET: HookTarget = {
  tool: "codex",
  label: "Codex",
  backup: "codex-hooks",
  noDir: (dir) => tr(`没找到 Codex 的配置目录（${dir}），先运行一次 codex`, `Couldn’t find Codex’s config folder (${dir}). Run codex once first.`),
};

export type HookState = { installed: boolean; command?: string; stale?: boolean /* 装了但路径和 hookCommand() 不一样 */ };

type Settings = Record<string, unknown>;
type Loaded = { exists: false } | { exists: true; text: string; json: Settings };

function load(path: string): Loaded | string {
  if (!existsSync(path)) return { exists: false };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return tr(`读不了 ${path}：${(e as Error).message}`, `Can’t read ${path}: ${(e as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return tr(`${path} 不是合法的 JSON，没有改动。请先修好这个文件再试`, `${path} isn’t valid JSON, so nothing was changed. Fix the file and try again.`);
  }
  if (!isObject(json)) return tr(`${path} 的最外层不是对象，没有改动`, `${path} isn’t a JSON object at the top level, so nothing was changed`);
  const hooks = json.hooks;
  if (hooks !== undefined && !isObject(hooks)) return tr(`${path} 里的 hooks 不是对象，没有改动`, `hooks in ${path} isn’t an object, so nothing was changed`);
  const list = hooks?.PermissionRequest;
  if (list !== undefined && !Array.isArray(list)) return tr(`${path} 里的 hooks.PermissionRequest 不是数组，没有改动`, `hooks.PermissionRequest in ${path} isn’t an array, so nothing was changed`);
  return { exists: true, text, json };
}

/** 我们的钩子：等于当前命令，或以 hook permission（后面可带 codex）结尾且路径里有 tokenpet / token-pet（安装版、开发态都认） */
export function isOurs(cmd: unknown, command: string): cmd is string {
  if (typeof cmd !== "string") return false;
  if (cmd === command) return true;
  return / hook permission( codex)?$/.test(cmd.trimEnd()) && /token-?pet/i.test(cmd);
}

/** 找出所有我们的钩子 */
function findOurs(json: Settings, command: string): Record<string, unknown>[] {
  const list = (json.hooks as Settings | undefined)?.PermissionRequest;
  if (!Array.isArray(list)) return [];
  const found: Record<string, unknown>[] = [];
  for (const entry of list) {
    if (!isObject(entry) || !Array.isArray(entry.hooks)) continue;
    for (const h of entry.hooks) if (isObject(h) && isOurs(h.command, command)) found.push(h);
  }
  return found;
}

/**
 * 记着哪些 settings.json 是我们新建的（安装时原文件不存在）。卸载后只剩空对象、并且是我们新建的，就删掉文件而不是留个 {}。
 * 不用"备份目录里有没有备份"来判断：备份不记路径，我们新建后再装一次（比如路径变了）也会产生备份，会误判成原来就有
 */
const CREATED_FILE = "created-settings.json";

function createdList(backupDir: string): string[] {
  try {
    const x = JSON.parse(readFileSync(join(backupDir, CREATED_FILE), "utf8"));
    return Array.isArray(x) ? x.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

/** 记下或去掉一条；失败了也不影响安装卸载，最多卸载后留个 {} */
function markCreated(backupDir: string, path: string, on: boolean): void {
  const p = resolve(path);
  const list = createdList(backupDir).filter((x) => x !== p);
  if (on) list.push(p);
  const file = join(backupDir, CREATED_FILE);
  try {
    if (list.length === 0) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(file, JSON.stringify(list, null, 2) + "\n");
  } catch {}
}

/** 探测第一处缩进：2 空格、4 空格或 tab，探测不出用 2 空格 */
function detectIndent(text: string): string | number {
  const m = /\n([ \t]+)\S/.exec(text);
  if (!m) return 2;
  if (m[1]!.startsWith("\t")) return "\t";
  return m[1]!.length === 4 ? 4 : 2;
}

function serialize(json: Settings, like?: string): string {
  const indent = like === undefined ? 2 : detectIndent(like);
  const trailing = like === undefined ? "\n" : /\r?\n$/.exec(like)?.[0] ?? "";
  return JSON.stringify(json, null, indent) + trailing;
}

/** 用户把文件设成只读就是不想让人改：rename 只要目录可写就能绕过去，所以先查一遍 */
function notWritable(path: string): string | null {
  try {
    accessSync(realpathSync(path), constants.W_OK);
    return null;
  } catch {
    return tr(`${path} 是只读的，没有改动。请先放开写权限再试`, `${path} is read-only, so nothing was changed. Make it writable and try again.`);
  }
}

/** 先写临时文件再改名，写一半出错原文件也还在。settings.json 是软链接时写到它指向的文件 */
function writeAtomic(path: string, text: string): string | null {
  let target = path;
  let mode: number | undefined;
  try {
    if (existsSync(path)) {
      target = realpathSync(path);
      mode = statSync(target).mode & 0o777;
    }
  } catch (e) {
    return tr(`写不了 ${path}：${(e as Error).message}`, `Can’t write ${path}: ${(e as Error).message}`);
  }
  const tmp = join(dirname(target), `.${basename(target)}.tokenpet-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(tmp, text);
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, target);
    return null;
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {}
    return tr(`写不了 ${path}：${(e as Error).message}`, `Can’t write ${path}: ${(e as Error).message}`);
  }
}

export function hookState(path = claudeSettingsPath(), command = hookCommand()): HookState {
  const l = load(path);
  if (typeof l === "string" || !l.exists) return { installed: false };
  const found = findOurs(l.json, command);
  if (found.length === 0) return { installed: false };
  const cur = found[0]!.command as string;
  // 有好几条也算过时：启动时会重装一遍，把它们收拢成一条
  return { installed: true, command: cur, stale: cur !== command || found.length > 1 };
}

/** 返回 null 表示成功，否则是给用户看的中文报错。文件不合法时一个字节都不动 */
export function installHook(
  path = claudeSettingsPath(),
  command = hookCommand(),
  backupDir = join(DATA_DIR, "backup"),
  target: HookTarget = CLAUDE_TARGET,
): string | null {
  const l = load(path);
  if (typeof l === "string") return l;

  if (!l.exists) {
    // 配置目录都没有说明这家没用过（或 CLAUDE_CONFIG_DIR / CODEX_HOME 指错了），不替它建目录
    const dir = dirname(path);
    if (!existsSync(dir)) return target.noDir(dir);
    const json = { hooks: { PermissionRequest: [ourEntry(command)] } };
    const err = writeAtomic(path, serialize(json));
    if (!err) markCreated(backupDir, path, true);
    return err;
  }

  const json = l.json;
  // 我们的条目可能有好几条（开发态装过、安装版又装了一次）：留第一条并改成当前命令，其余的删掉，否则一次权限请求会打进来好几次
  let first: Record<string, unknown> | null = null;
  let extra = false;
  const hooks = json.hooks as Settings | undefined;
  const list = hooks?.PermissionRequest as unknown[] | undefined;
  if (hooks && list) {
    const kept: unknown[] = [];
    for (const entry of list) {
      if (!isObject(entry) || !Array.isArray(entry.hooks)) {
        kept.push(entry);
        continue;
      }
      const rest: unknown[] = [];
      let dropped = false;
      for (const h of entry.hooks) {
        if (isObject(h) && isOurs(h.command, command)) {
          if (!first) {
            first = h;
            rest.push(h);
          } else {
            extra = true;
            dropped = true;
          }
        } else {
          rest.push(h);
        }
      }
      if (!dropped) kept.push(entry);
      else if (rest.length > 0) kept.push({ ...entry, hooks: rest });
    }
    if (extra) hooks.PermissionRequest = kept;
  }
  if (first && first.command === command && !extra) return null;
  if (first) {
    first.command = command;
  } else {
    const hooks = (json.hooks ??= {}) as Settings;
    const list = (hooks.PermissionRequest ??= []) as unknown[];
    list.push(ourEntry(command));
  }

  const locked = notWritable(path);
  if (locked) return locked;
  try {
    mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    copyFileSync(path, join(backupDir, `${target.backup}-${stamp}.json`));
  } catch (e) {
    return tr(`备份 ${path} 失败，没有改动：${(e as Error).message}`, `Couldn’t back up ${path}, so nothing was changed: ${(e as Error).message}`);
  }
  const err = writeAtomic(path, serialize(json, l.text));
  // 往一个原本就有、里面没有我们条目的文件里加：这个文件不是我们新建的（哪怕以前是，用户也接手过了）
  if (!err && !first) markCreated(backupDir, path, false);
  return err;
}

function ourEntry(command: string) {
  return { matcher: "*", hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_SEC }] };
}

/**
 * 只删我们的条目；PermissionRequest 空了删这个键，hooks 空了删 hooks。没装过就什么也不写。
 * 文件是我们新建的、删完只剩空对象，就把文件删掉，不留 {}
 */
export function uninstallHook(path = claudeSettingsPath(), backupDir = join(DATA_DIR, "backup"), command = hookCommand()): string | null {
  const l = load(path);
  if (typeof l === "string") return l;
  if (!l.exists) return null;
  const json = l.json;
  const hooks = json.hooks as Settings | undefined;
  const list = hooks?.PermissionRequest as unknown[] | undefined;
  if (!hooks || !list) return null;

  // 卸载时只认路径带 tokenpet 的和当前这台的命令
  let changed = false;
  const kept: unknown[] = [];
  for (const entry of list) {
    if (!isObject(entry) || !Array.isArray(entry.hooks)) {
      kept.push(entry);
      continue;
    }
    const rest = entry.hooks.filter((h) => !(isObject(h) && isOurs(h.command, command)));
    if (rest.length === entry.hooks.length) {
      kept.push(entry);
      continue;
    }
    changed = true;
    if (rest.length > 0) kept.push({ ...entry, hooks: rest });
  }
  if (!changed) return null;

  const locked = notWritable(path);
  if (locked) return locked;
  if (kept.length > 0) hooks.PermissionRequest = kept;
  else delete hooks.PermissionRequest;
  if (Object.keys(hooks).length === 0) delete json.hooks;
  const created = createdList(backupDir).includes(resolve(path));
  if (created && Object.keys(json).length === 0) {
    try {
      rmSync(path);
    } catch (e) {
      return tr(`删不掉 ${path}：${(e as Error).message}`, `Can’t delete ${path}: ${(e as Error).message}`);
    }
    markCreated(backupDir, path, false);
    return null;
  }
  const err = writeAtomic(path, serialize(json, l.text));
  if (!err && created) markCreated(backupDir, path, false);
  return err;
}

// 一次工具调用在手机上怎么写：标题 + 内容。终端钩子（hook.ts，Claude Code 和 Codex）和托管会话（claude-driver.ts）共用这一套，
// 用户照着内容点同意，两边必须一样、不能失真。
import { type ActionKind, kindOf } from "../sessions/events";
import { redact } from "../sessions/privacy";
import { tr } from "../i18n";

export const DETAIL_MAX = 2000;

/**
 * 报错是不是"没登录"：两家驱动共用。只认明确的说法和独立的 401（前后不是数字），
 * 免得 author、authority、端口号里的 401 被当成没登录
 */
const LOGIN_RE = /not logged in|please run \/?login|login required|unauthorized|authentication|invalid api key|(?<!\d)401(?!\d)/i;
export function looksLikeLoginError(msg: string): boolean {
  return LOGIN_RE.test(msg);
}

/** 依次取第一个是字符串的字段 */
function pick(input: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) if (typeof input[k] === "string") return input[k] as string;
  return "";
}

/** 改文件的批准内容里最多带这么多行正文 */
const BODY_LINES = 30;

/** 正文每行先截到这么多字再拼，免得一行几十万字的内容拖慢 redact */
const LINE_MAX = 300;
/** 除换行和制表符以外的控制字符 */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** 按行拆开：先去掉控制字符，每行截到 300 字；只看得到的前面那些行 */
function linesOf(s: unknown): string[] {
  if (typeof s !== "string" || !s) return [];
  return s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => {
      const short = l.length > LINE_MAX * 2 ? l.slice(0, LINE_MAX * 2) : l;
      const clean = short.replace(CONTROL, "");
      return [...clean].length > LINE_MAX ? [...clean].slice(0, LINE_MAX - 1).join("") + "…" : clean;
    });
}

/**
 * Codex 的 apply_patch（终端钩子里 tool_input.command 是补丁原文）：拆成"涉及的文件"和"改动行"。
 * 文件按补丁里的顺序，新建、删除、改名写清楚；改动行只留 + / - 开头的
 */
const PATCH_FILE = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
const PATCH_MOVE = /^\*\*\* Move to: (.+)$/;
function patchParts(patch: unknown): { files: string[]; body: string[] } {
  const files: string[] = [];
  const body: string[] = [];
  for (const l of linesOf(patch)) {
    const f = PATCH_FILE.exec(l);
    if (f) {
      files.push(f[1] === "Add" ? `${tr("新建", "Add")} ${f[2]}` : f[1] === "Delete" ? `${tr("删除", "Delete")} ${f[2]}` : f[2]!);
      continue;
    }
    const m = PATCH_MOVE.exec(l);
    if (m && files.length) {
      files[files.length - 1] += ` → ${m[1]}`;
      continue;
    }
    if (/^[+-]/.test(l) && !l.startsWith("***")) body.push(`${l[0]} ${l.slice(1)}`);
  }
  return { files, body };
}

/** Write 的内容、Edit / MultiEdit 的"- 旧行 / + 新行"、apply_patch 的改动行，合起来最多 30 行，多的写还有几行 */
function editBody(tool: string, input: Record<string, unknown>): string[] {
  let lines: string[] = [];
  if (tool === "apply_patch") lines = patchParts(input.command ?? input.patch ?? input.input).body;
  else if (tool === "Write") lines = linesOf(input.content);
  else if (tool === "Edit" || tool === "MultiEdit") {
    const edits = tool === "Edit" ? [input] : Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [];
    for (const e of edits) {
      if (!e || typeof e !== "object") continue;
      lines.push(...linesOf(e.old_string).map((l) => `- ${l}`), ...linesOf(e.new_string).map((l) => `+ ${l}`));
    }
  }
  if (lines.length <= BODY_LINES) return lines;
  return [...lines.slice(0, BODY_LINES), tr(`…还有 ${lines.length - BODY_LINES} 行`, `…and ${lines.length - BODY_LINES} more lines`)];
}

/**
 * kind、标题、批准内容 detail；target 是挑出来的那一个字段（命令、路径、网址），给"正在干什么"那一行用，
 * 不带 Write / Edit 的正文
 */
export function describeTool(tool: string, input: Record<string, unknown>): { kind: ActionKind; title: string; detail: string; target: string } {
  const kind = kindOf(tool);
  let title: string;
  let detail: string;
  switch (kind) {
    case "shell":
      title = tr("要运行命令", "Wants to run a command");
      detail = pick(input, "command");
      break;
    case "edit":
      title = tr("要改文件", "Wants to edit files");
      detail =
        tool === "apply_patch" ? patchParts(input.command ?? input.patch ?? input.input).files.join("\n") : pick(input, "file_path", "notebook_path");
      break;
    case "web":
      title = tr("要访问网页", "Wants to open a web page");
      detail = pick(input, "url", "query");
      break;
    default:
      title = tr(`要用 ${tool}`, `Wants to use ${tool}`);
      detail = JSON.stringify(input);
  }
  // 挑的字段都没有（比如浏览器工具、KillShell），就给参数原文，免得手机上空着让人盲批
  if (!detail) detail = JSON.stringify(input);
  const target = detail;
  // 改文件的：路径下面带上要写的内容或改动，照着点同意的人得看到改了什么
  if (kind === "edit") {
    const body = editBody(tool, input);
    if (body.length) detail = [detail, ...body].join("\n");
  }
  // 保留换行，路径里的 UUID 不当密钥遮
  const opts = { keepNewlines: true, keepUuid: true };
  return { kind, title, detail: redact(detail, DETAIL_MAX, opts), target: redact(target, DETAIL_MAX, opts) };
}

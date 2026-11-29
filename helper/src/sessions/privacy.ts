// 内容档位：电脑端是第一道闸，没选"详细"时命令、文件名、标题根本不离开电脑
import type { ContentLevel } from "../types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 遮掉看起来像密钥的串，再截断到 max 字。
 * opts.keepNewlines：保留换行，只把每行里的连续空白压成一个空格；opts.keepUuid：标准 UUID 不当密钥遮。
 * 不给 opts 时行为和原来完全一样
 */
export function redact(s: string, max = 80, opts: { keepNewlines?: boolean; keepUuid?: boolean } = {}): string {
  let x = opts.keepNewlines
    ? s
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((l) => l.replace(/\s+/g, " ").trimEnd())
        .join("\n")
        .trim()
    : s.replace(/\s+/g, " ").trim();
  // 保留换行时，关键字和值之间的分隔只认空格和 tab，免得把换行连同下一行的第一个词当成密钥吞掉。
  // 引号里的值照 shell 的规矩：遮到闭合引号为止，跨行也遮；没闭合就遮到最后。宁可多遮，不能漏
  const bearer = opts.keepNewlines ? /\b(Bearer|Basic|token)[ \t]+[^\s"'`]+/gi : /\b(Bearer|Basic|token)\s+[^\s"'`]+/gi;
  const assign = opts.keepNewlines
    ? /\b([A-Za-z0-9_]*(?:KEY|TOKEN|PASSWORD|PASSWD|SECRET|PWD)[A-Za-z0-9_]*)[ \t]*[=:][ \t]*("[^"]*"?|'[^']*'?|[^\s"'`]+)/gi
    : /\b([A-Za-z0-9_]*(?:KEY|TOKEN|PASSWORD|PASSWD|SECRET|PWD)[A-Za-z0-9_]*)\s*[=:]\s*("[^"]*"|'[^']*'|[^\s"'`]+)/gi;
  x = x
    .replace(bearer, "$1 ***")
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|xox[abp]|AKIA)[-_A-Za-z0-9]{8,}/g, "$1-***")
    .replace(assign, "$1=***")
    .replace(/(--?(?:password|token|key|secret|api-key)[= ])\S+/gi, "$1***")
    // 长的 hex / base64 串（至少 32 位、带数字），路径里的 / 不算在内，免得把普通路径遮掉
    .replace(/[A-Za-z0-9+_=-]{32,}/g, (m) => {
      // 整段正好是一个 UUID（路径按 / 已经切开，比如会话目录名）才不遮；粘着别的东西照旧遮
      if (opts.keepUuid && UUID.test(m)) return m;
      return /\d/.test(m) && /[A-Za-z]/.test(m) ? "***" : m;
    });
  return [...x].length > max ? [...x].slice(0, max - 1).join("") + "…" : x;
}

const PATH_ERROR_MAX = 200;
/** 路径里不会出现的字符：空白、引号、尖括号、竖线和常见的中文标点 */
const PATH_STOP = `\\s"'\`<>|，。；：、！？（）()【】「」`;
/** Windows 盘符路径、~/ 开头、或前面不是字母数字和 : / . 的 /开头（网址里的 // 不算） */
const PATH_RE = new RegExp(`[A-Za-z]:\\\\[^${PATH_STOP}]*|~[\\\\/][^${PATH_STOP}]*|(?<![\\w:./~-])/[^${PATH_STOP}]+`, "g");

/** 把消息里电脑上的绝对路径抹成最后一段文件名，整条截到 200 字。给手机看的报错、聊天记录里的 system 文字都过一遍 */
export function scrubPaths(msg: string): string {
  const out = msg.replace(PATH_RE, (p) => {
    const parts = p.split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] ?? "";
  });
  return Array.from(out).slice(0, PATH_ERROR_MAX).join("");
}

export function allows(level: ContentLevel, need: "project" | "detail") {
  if (need === "project") return level === "project" || level === "detail";
  return level === "detail";
}

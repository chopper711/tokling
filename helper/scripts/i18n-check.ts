// 多语言检查：找出 src 里含中文、却没有英文对照的字符串字面量。
// 认为“有对照”的：在 tr(…) 调用里；在 console.* 里（日志可以只有中文）；
// 或者那一行（或上一行）带 `i18n-ok` 注释（给 AI 的提示词、审计记录、和外部输出比对用的正则等）。
// 用法：bun run scripts/i18n-check.ts   有漏的会列出来并以 1 退出
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..", "src");
/** 只在终端里给开发者看的命令行输出，整份不查 */
const SKIP_FILES = new Set(["cli.ts", "sessions/cli.ts", "sessions/backtest.ts"]);
const CJK = /[一-鿿]/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(n) && !n.endsWith(".test.ts") ? [p] : [];
  });
}

type Hit = { line: number; text: string };

/** 简单词法：跳过注释，按调用栈记下每个字符串字面量外面套着哪些函数调用 */
function scan(src: string): { hit: Hit; calls: string[] }[] {
  const out: { hit: Hit; calls: string[] }[] = [];
  const stack: string[] = []; // 每层括号前面的标识符（没有就是空串）
  const tplDepth: number[] = []; // 模板字符串里 ${ 的括号深度
  let i = 0;
  let line = 1;
  const lineAt = (p: number) => src.slice(0, p).split("\n").length;
  const prevIdent = (p: number) => {
    let j = p - 1;
    while (j >= 0 && /\s/.test(src[j]!)) j--;
    let e = j + 1;
    while (j >= 0 && /[\w$.]/.test(src[j]!)) j--;
    return src.slice(j + 1, e);
  };
  const readTemplate = (start: number): number => {
    // 从 ` 后面开始读，遇到 ${ 递归交给主循环处理；这里简化成把 ${…} 里的内容也当普通代码扫
    let j = start;
    let buf = "";
    while (j < src.length) {
      const c = src[j]!;
      if (c === "\\") {
        buf += src.slice(j, j + 2);
        j += 2;
        continue;
      }
      if (c === "`") {
        if (CJK.test(buf)) out.push({ hit: { line: lineAt(start), text: buf }, calls: [...stack] });
        return j + 1;
      }
      if (c === "$" && src[j + 1] === "{") {
        if (CJK.test(buf)) out.push({ hit: { line: lineAt(start), text: buf }, calls: [...stack] });
        buf = "";
        // 扫到配对的 }
        j = scanCode(j + 2, true);
        continue;
      }
      buf += c;
      j++;
    }
    return j;
  };
  function scanCode(p: number, untilBrace: boolean): number {
    let depth = 0;
    while (p < src.length) {
      const c = src[p]!;
      const n = src[p + 1];
      if (c === "/" && n === "/") {
        const e = src.indexOf("\n", p);
        p = e < 0 ? src.length : e;
        continue;
      }
      if (c === "/" && n === "*") {
        const e = src.indexOf("*/", p + 2);
        p = e < 0 ? src.length : e + 2;
        continue;
      }
      if (c === '"' || c === "'") {
        let j = p + 1;
        while (j < src.length && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
        const s = src.slice(p + 1, j);
        if (CJK.test(s)) out.push({ hit: { line: lineAt(p), text: s }, calls: [...stack] });
        p = j + 1;
        continue;
      }
      if (c === "`") {
        p = readTemplate(p + 1);
        continue;
      }
      // 正则字面量：前面是运算符或括号时当正则跳过
      if (c === "/" && /[(,=:[!&|?{};]\s*$|return\s*$/.test(src.slice(Math.max(0, p - 10), p))) {
        let j = p + 1;
        let cls = false;
        while (j < src.length && src[j] !== "\n") {
          if (src[j] === "\\") j += 2;
          else if (src[j] === "[") (cls = true), j++;
          else if (src[j] === "]") (cls = false), j++;
          else if (src[j] === "/" && !cls) break;
          else j++;
        }
        const s = src.slice(p + 1, j);
        if (CJK.test(s)) out.push({ hit: { line: lineAt(p), text: s }, calls: [...stack, "<regex>"] });
        p = j + 1;
        continue;
      }
      if (c === "(") stack.push(prevIdent(p));
      else if (c === ")") stack.pop();
      else if (c === "{") depth++;
      else if (c === "}") {
        if (untilBrace && depth === 0) return p + 1;
        depth--;
      }
      p++;
    }
    return p;
  }
  void line;
  void tplDepth;
  scanCode(0, false);
  return out;
}

const bad: string[] = [];
let total = 0;

/**
 * 面板页面是一整段模板字符串（HTML + <script>）：模板本身不按字面量查，
 * 改成把 <script> 里的代码单独当代码扫（页面里的翻译函数叫 T），<script> 外的 HTML 不许有中文（静态文字由脚本填）
 */
function splitPage(src: string): { code: string; scripts: { text: string; line: number }[]; html: { text: string; line: number }[] } {
  const start = src.indexOf("/* html */ `");
  if (start < 0) return { code: src, scripts: [], html: [] };
  const end = src.indexOf("</html>`", start);
  const page = src.slice(start, end);
  const lineOf = (i: number) => src.slice(0, i).split("\n").length;
  const scripts: { text: string; line: number }[] = [];
  const html: { text: string; line: number }[] = [];
  let i = 0;
  for (;;) {
    const s = page.indexOf("<script>", i);
    html.push({ text: page.slice(i, s < 0 ? page.length : s), line: lineOf(start + i) });
    if (s < 0) break;
    const e = page.indexOf("</script>", s);
    scripts.push({ text: page.slice(s + 8, e).replace(/\$\{[^}]*\}/g, "null"), line: lineOf(start + s) });
    i = e;
  }
  // 原文件里把整段页面换成同样行数的空模板，免得被当成一个大字面量
  const blank = "`" + page.replace(/[^\n]/g, "") + "`";
  return { code: src.slice(0, start) + blank + src.slice(end + "</html>`".length), scripts, html };
}

for (const f of files(ROOT)) {
  const rel = relative(ROOT, f);
  if (SKIP_FILES.has(rel)) continue;
  const raw = readFileSync(f, "utf8");
  const { code: src, scripts, html } = splitPage(raw);
  const lines = raw.split("\n");
  for (const h of html) {
    h.text.split("\n").forEach((l, k) => {
      const noComment = l.replace(/\/\*.*?\*\//g, "");
      if (CJK.test(noComment)) {
        total++;
        bad.push(`${rel}:${h.line + k}: （页面 HTML）${l.trim().slice(0, 80)}`);
      }
    });
  }
  for (const sc of scripts) {
    for (const { hit, calls } of scan(sc.text)) {
      total++;
      if (calls.some((c) => c === "T")) continue;
      const ln = sc.line + hit.line - 1;
      if ((lines[ln - 1] ?? "").includes("i18n-ok")) continue;
      bad.push(`${rel}:${ln}: （页面脚本）${hit.text.slice(0, 80)}`);
    }
  }
  for (const { hit, calls } of scan(src)) {
    total++;
    if (calls.some((c) => c === "tr" || c.endsWith(".tr") || c === "localized")) continue;
    if (calls.some((c) => /^console\.\w+$/.test(c) || c === "log" || c === "warn")) continue;
    const here = lines[hit.line - 1] ?? "";
    const above = lines[hit.line - 2] ?? "";
    if (here.includes("i18n-ok") || above.includes("i18n-ok")) continue;
    bad.push(`${rel}:${hit.line}: ${hit.text.slice(0, 80)}`);
  }
}
console.log(`含中文的字面量 ${total} 处，没有英文对照的 ${bad.length} 处`);
for (const b of bad) console.log("  " + b);
process.exit(bad.length ? 1 : 0);

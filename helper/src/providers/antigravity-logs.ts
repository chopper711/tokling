// Antigravity 的本地用量：会话存在 ~/.gemini/antigravity-cli/conversations/<id>.db（SQLite），
// steps 表每条模型回复的 metadata（protobuf）里带 ModelUsageStats：输入、输出（含思考）、缓存读写。
// 字段号对照 agy 自带的 proto 描述（exa.codeium_common_pb.ModelUsageStats）：
//   1 model（枚举） 2 input_tokens 3 output_tokens 4 cache_write_tokens 5 cache_read_tokens 7 message_id
// 输入不含缓存读取（两者分开记）。模型枚举到名字的对照在同一个库的 gen_metadata 里（.1.4.1 → .1.19）。
// CodexBar 不算 Antigravity 的花费（"Antigravity cost summary is not supported"），这里自己算。
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_DIR, HOME } from "../config";
import { projectName, type Rec } from "../logscan";

const KEEP_DAYS = 35;
const VERSION = 1;
const CACHE = join(CACHE_DIR, "scan-antigravity.json");

/** 命令行版和编辑器版的会话目录（编辑器版目前是空的，格式一样就一起读） */
export const ANTIGRAVITY_DIRS = [".gemini/antigravity-cli/conversations", ".gemini/antigravity/conversations", ".gemini/antigravity-ide/conversations"].map((d) => join(HOME, d));

// ───── 最小的 protobuf 读取：只认 varint 和长度前缀两种，够用 ─────

type Field = { n: number; v: number | Uint8Array };

function varint(b: Uint8Array, i: number): [number, number] {
  let r = 0,
    mul = 1;
  for (;;) {
    if (i >= b.length) throw new Error("eof");
    const c = b[i++];
    r += (c & 0x7f) * mul;
    if (c < 0x80) return [r, i];
    mul *= 128;
  }
}

/** 解一层 protobuf；格式不对返回 null */
export function pbFields(b: Uint8Array): Field[] | null {
  const out: Field[] = [];
  let i = 0;
  try {
    while (i < b.length) {
      const [key, j] = varint(b, i);
      i = j;
      const n = Math.floor(key / 8),
        wt = key % 8;
      if (n === 0) return null;
      if (wt === 0) {
        const [v, k] = varint(b, i);
        i = k;
        out.push({ n, v });
      } else if (wt === 2) {
        const [len, k] = varint(b, i);
        if (k + len > b.length) return null;
        out.push({ n, v: b.subarray(k, k + len) });
        i = k + len;
      } else if (wt === 1) i += 8;
      else if (wt === 5) i += 4;
      else return null;
    }
    return out;
  } catch {
    return null;
  }
}

const get = (fs: Field[] | null, n: number) => fs?.find((f) => f.n === n)?.v;
const num = (fs: Field[] | null, n: number) => {
  const v = get(fs, n);
  return typeof v === "number" ? v : 0;
};
const sub = (fs: Field[] | null, n: number) => {
  const v = get(fs, n);
  return v instanceof Uint8Array ? pbFields(v) : null;
};
const str = (fs: Field[] | null, n: number) => {
  const v = get(fs, n);
  return v instanceof Uint8Array ? new TextDecoder().decode(v) : undefined;
};

/** 模型名去掉 Antigravity 自己加的档位后缀：claude-opus-5-5-high → claude-opus-5-5，gemini-3.8-flash-n → gemini-3.8-flash */
export function normalizeModel(m: string): string {
  return m.toLowerCase().replace(/-(high|medium|low|thinking|n)$/, "");
}

interface FileState {
  size: number;
  mtimeMs: number;
  recs: Rec[];
}

/** 一个会话库 → 记录。库被 agy 占着时只读打开，读不了就跳过这次 */
export function readConversation(path: string, models: Map<number, string>): Rec[] {
  const db = new Database(path, { readonly: true });
  try {
    for (const row of db.query("select data from gen_metadata").all() as { data: Uint8Array }[]) {
      const g = sub(pbFields(row.data), 1);
      const e = num(sub(g, 4), 1);
      const name = str(g, 19);
      if (e && name) models.set(e, normalizeModel(name));
    }
    let project: string | undefined;
    const tm = db.query("select data from trajectory_metadata_blob limit 1").get() as { data: Uint8Array } | null;
    if (tm) {
      const uri = str(sub(pbFields(tm.data), 1), 1) ?? str(pbFields(tm.data), 7);
      if (uri?.startsWith("file://")) project = projectName(decodeURIComponent(uri.slice(7)));
    }
    const id = path.split(/[\\/]/).pop()!.replace(/\.db$/, "");
    const out: Rec[] = [];
    for (const row of db.query("select idx, metadata from steps").all() as { idx: number; metadata: Uint8Array | null }[]) {
      if (!row.metadata) continue;
      const md = pbFields(row.metadata);
      const u = sub(md, 9);
      if (!u) continue;
      const i = num(u, 2),
        o = num(u, 3),
        cw = num(u, 4),
        cr = num(u, 5);
      if (!i && !o && !cr && !cw) continue;
      // 时间：回复完成的时间（7），没有就用开始时间（1）
      const t = (num(sub(md, 7), 1) || num(sub(md, 1), 1)) * 1000;
      if (!t) continue;
      const e = num(u, 1);
      out.push({ k: `ag:${id}:${row.idx}`, t, m: models.get(e) ?? "", i, o, cr, cw, cw1: 0, ctx: i + cr + cw, p: project });
    }
    return out;
  } finally {
    db.close();
  }
}

let files: Record<string, FileState> = {};
try {
  const raw = JSON.parse(readFileSync(CACHE, "utf8"));
  if (raw.version === VERSION) files = raw.files ?? {};
} catch {}
let lastRecs: Rec[] = [];

/** 增量扫：库文件（连同 -wal）大小和修改时间没变就用缓存，变了整个库重读（单个库很小） */
export function scanAntigravityRecs(): Rec[] {
  const cutoff = Date.now() - KEEP_DAYS * 86400e3;
  const models = new Map<number, string>();
  const next: Record<string, FileState> = {};
  for (const dir of ANTIGRAVITY_DIRS) {
    if (!existsSync(dir)) continue;
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".db"));
    } catch {}
    for (const n of names) {
      const p = join(dir, n);
      let size = 0,
        mtimeMs = 0;
      try {
        const st = statSync(p);
        size = st.size;
        mtimeMs = st.mtimeMs;
        if (existsSync(p + "-wal")) {
          const w = statSync(p + "-wal");
          size += w.size;
          mtimeMs = Math.max(mtimeMs, w.mtimeMs);
        }
      } catch {
        continue;
      }
      if (mtimeMs < cutoff) continue;
      const old = files[p];
      if (old && old.size === size && old.mtimeMs === mtimeMs) {
        next[p] = old;
        continue;
      }
      try {
        next[p] = { size, mtimeMs, recs: readConversation(p, models).filter((r) => r.t >= cutoff) };
      } catch {
        if (old) next[p] = old; // 正被写着、读失败：先用旧的
      }
    }
  }
  files = next;
  try {
    writeFileSync(CACHE, JSON.stringify({ version: VERSION, files }));
  } catch {}
  lastRecs = Object.values(files).flatMap((f) => f.recs.filter((r) => r.t >= cutoff));
  return lastRecs;
}

export const antigravityRecsCached = () => lastRecs;

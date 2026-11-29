// Codex 的终端钩子：钩子写在 $CODEX_HOME/hooks.json（格式和 Claude Code 的 settings.json 一样，装卸复用 hook.ts），
// 但 Codex 不跑没被"信任"过的钩子：信任记在 config.toml 的 [hooks.state."<hooks.json 路径>:permission_request:<组>:<条>"]，
// 值是 Codex 自己算的 trusted_hash，钩子的命令、超时一改就得重新信任。
// 我们不自己写 config.toml、也不猜哈希：起一个临时的 `codex app-server`，用 hooks/list 拿到我们那条的 key 和 currentHash，
// 再用 config/batchWrite 让 Codex 自己写（它用的是保留格式的 TOML 编辑器，实测写入、删除后文件和原来逐字节一致；
// config.toml 解析不了时它拒绝写入，正好也是"读不懂就不动"）。
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CODEX_UPGRADE_CMD } from "../services";
import { isOurs } from "./hook";
import { tr } from "../i18n";

export function codexHome(env: Record<string, string | undefined> = process.env): string {
  return env.CODEX_HOME || join(homedir(), ".codex");
}

export function codexHooksPath(env: Record<string, string | undefined> = process.env): string {
  return join(codexHome(env), "hooks.json");
}

/** 跑一串 app-server 请求的函数（codex-driver.ts 的 codexCall 绑好 bin 和 env）；测试里换成假的 */
export type CodexRpc = (calls: (done: unknown[]) => { method: string; params: unknown } | null) => Promise<unknown[]>;

/** hooks/list 回来的一条钩子里我们用到的字段（Codex 0.169 实测） */
interface ListedHook {
  key: string;
  eventName: string;
  command: string;
  sourcePath: string;
  currentHash: string;
  trustStatus: string;
}

function asObj(x: unknown): Record<string, unknown> | null {
  return typeof x === "object" && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
}

/** 从 hooks/list 的回复里挑出所有钩子；结构不对就当没有 */
export function listedHooks(res: unknown): ListedHook[] {
  const out: ListedHook[] = [];
  const data = asObj(res)?.data;
  if (!Array.isArray(data)) return out;
  for (const entry of data) {
    const hooks = asObj(entry)?.hooks;
    if (!Array.isArray(hooks)) continue;
    for (const h of hooks) {
      const o = asObj(h);
      if (!o) continue;
      const { key, eventName, command, sourcePath, currentHash, trustStatus } = o;
      if ([key, eventName, command, sourcePath, currentHash, trustStatus].every((v) => typeof v === "string")) {
        out.push({ key, eventName, command, sourcePath, currentHash, trustStatus } as ListedHook);
      }
    }
  }
  return out;
}

/** 同一个文件：有一边是软链接、/tmp 和 /private/tmp 也算一个 */
function samePath(a: string, b: string): boolean {
  const canon = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return resolve(a) === resolve(b) || canon(a) === canon(b);
}

/** hooks.json 里我们的那几条（按 Codex 自己给的 key） */
function oursIn(list: ListedHook[], hooksPath: string, command: string): ListedHook[] {
  // 去重：hooks/list 按工作目录分组，同一条可能出现几次
  const seen = new Set<string>();
  return list.filter((h) => {
    if (h.eventName !== "permissionRequest" || !isOurs(h.command, command) || !samePath(h.sourcePath, hooksPath)) return false;
    if (seen.has(h.key)) return false;
    seen.add(h.key);
    return true;
  });
}

/** keyPath 里带引号的一段：反斜杠和引号转义 */
function quoted(key: string): string {
  return `"${key.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// ---------- 我们写过哪些信任记录 ----------

/** 记着我们让 Codex 信任过的 key，卸载时一并删掉（路径换过、条目挪过位置的旧 key 也不留下） */
const TRUSTED_FILE = "codex-trusted.json";

function trustedKeys(backupDir: string): string[] {
  try {
    const x = JSON.parse(readFileSync(join(backupDir, TRUSTED_FILE), "utf8"));
    return Array.isArray(x) ? x.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

function saveTrustedKeys(backupDir: string, keys: string[]): void {
  const file = join(backupDir, TRUSTED_FILE);
  try {
    if (keys.length === 0) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(file, JSON.stringify([...new Set(keys)], null, 2) + "\n");
  } catch {}
}

/** config.toml 是我们第一次写信任时才有的：卸载后它要是空了就删掉，不留个空文件 */
const CREATED_TOML = "codex-created-config.json";

function backupToml(home: string, backupDir: string): string | null {
  const toml = join(home, "config.toml");
  try {
    mkdirSync(backupDir, { recursive: true });
    if (!existsSync(toml)) {
      writeFileSync(join(backupDir, CREATED_TOML), JSON.stringify(resolve(toml)) + "\n");
      return null;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    copyFileSync(toml, join(backupDir, `codex-config-${stamp}.toml`));
    return null;
  } catch (e) {
    return tr(`备份 ${toml} 失败，没有改动：${(e as Error).message}`, `Couldn’t back up ${toml}, so nothing was changed: ${(e as Error).message}`);
  }
}

function removeTomlIfWeCreatedEmpty(home: string, backupDir: string): void {
  const marker = join(backupDir, CREATED_TOML);
  try {
    const p = JSON.parse(readFileSync(marker, "utf8"));
    const toml = join(home, "config.toml");
    if (p === resolve(toml) && existsSync(toml) && statSync(toml).size === 0) rmSync(toml);
    rmSync(marker, { force: true });
  } catch {}
}

// ---------- 信任、撤销信任 ----------

export type TrustResult = { ok: true; keys: string[] } | { ok: false; error: string };

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 让 Codex 信任 hooks.json 里我们那条钩子（已经信任的不重写）。
 * 先 hooks/list，再对还没信任的发 config/batchWrite，最后再列一次确认真的信任上了。
 * 找不到我们那条（比如 Codex 太旧、不认 hooks.json）或者 Codex 不认这些方法，都返回失败原因
 */
export async function trustCodexHook(opts: {
  rpc: CodexRpc;
  hooksPath?: string;
  command: string;
  backupDir: string;
  home?: string;
}): Promise<TrustResult> {
  const hooksPath = opts.hooksPath ?? codexHooksPath();
  const home = opts.home ?? codexHome();
  let listed: ListedHook[];
  try {
    const [res] = await opts.rpc((done) => (done.length === 0 ? { method: "hooks/list", params: {} } : null));
    listed = oursIn(listedHooks(res), hooksPath, opts.command);
  } catch (e) {
    return { ok: false, error: tr(`问 Codex 钩子列表失败：${errText(e)}`, `Couldn’t get the hook list from Codex: ${errText(e)}`) };
  }
  if (listed.length === 0) return { ok: false, error: tr(`Codex 没认出我们加的钩子，可能版本太旧。在终端里运行 ${CODEX_UPGRADE_CMD} 升级后，关掉开关再打开`, `Codex didn’t recognize our hook; it may be too old. Run ${CODEX_UPGRADE_CMD} in Terminal to update, then turn the switch off and on again.`) };
  const todo = listed.filter((h) => h.trustStatus !== "trusted");
  if (todo.length > 0) {
    const err = backupToml(home, opts.backupDir);
    if (err) return { ok: false, error: err };
    // 先记下要写的 key：写到一半出错，卸载时也能找到它们
    saveTrustedKeys(opts.backupDir, [...trustedKeys(opts.backupDir), ...todo.map((h) => h.key)]);
    const edits = todo.map((h) => ({ keyPath: `hooks.state.${quoted(h.key)}.trusted_hash`, value: h.currentHash, mergeStrategy: "upsert" }));
    let after: ListedHook[];
    try {
      const out = await opts.rpc((done) =>
        done.length === 0 ? { method: "config/batchWrite", params: { edits } } : done.length === 1 ? { method: "hooks/list", params: {} } : null,
      );
      after = oursIn(listedHooks(out[1]), hooksPath, opts.command);
    } catch (e) {
      return { ok: false, error: tr(`让 Codex 信任钩子失败：${errText(e)}`, `Couldn’t get Codex to trust the hook: ${errText(e)}`) };
    }
    if (after.length === 0 || after.some((h) => h.trustStatus !== "trusted")) {
      return { ok: false, error: tr("已经替你在 Codex 里信任了钩子，但 Codex 仍显示没信任", "We trusted the hook in Codex for you, but Codex still shows it as untrusted") };
    }
  }
  return { ok: true, keys: listed.map((h) => h.key) };
}

/**
 * 撤掉我们写过的信任记录：hooks.json 里现在我们那几条的 key，加上记下的旧 key。
 * 要在从 hooks.json 删掉我们那条之前调用（删了之后 hooks/list 就列不出来了）。
 * 失败不影响卸载：留下的只是一条指向不存在钩子的信任记录，Codex 不会因此跑任何东西
 */
export async function untrustCodexHook(opts: {
  rpc: CodexRpc;
  hooksPath?: string;
  command: string;
  backupDir: string;
  home?: string;
}): Promise<string | null> {
  const hooksPath = opts.hooksPath ?? codexHooksPath();
  const home = opts.home ?? codexHome();
  const keys = new Set(trustedKeys(opts.backupDir));
  try {
    const [res] = await opts.rpc((done) => (done.length === 0 ? { method: "hooks/list", params: {} } : null));
    for (const h of oursIn(listedHooks(res), hooksPath, opts.command)) keys.add(h.key);
  } catch {
    // 列不出来就只删记下的
  }
  if (keys.size === 0) return null;
  const edits = [...keys].map((k) => ({ keyPath: `hooks.state.${quoted(k)}`, value: null, mergeStrategy: "replace" }));
  try {
    await opts.rpc((done) => (done.length === 0 ? { method: "config/batchWrite", params: { edits } } : null));
  } catch (e) {
    return tr(`从 Codex 的 config.toml 里删信任记录失败：${errText(e)}`, `Couldn’t remove the trust entry from Codex’s config.toml: ${errText(e)}`);
  }
  saveTrustedKeys(opts.backupDir, []);
  removeTomlIfWeCreatedEmpty(home, opts.backupDir);
  return null;
}

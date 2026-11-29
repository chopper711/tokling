// tokenpet hook permission [codex]：Claude Code / Codex 每次要确认权限时都会跑这个子命令。
// 把钩子输入原样转给本机小助手，等手机上的决定，再翻译成钩子要的标准输出（两家格式一样）。
// 铁律：不能弄坏用户的会话，更不能意外放行。出任何问题都返回空串（不表态），工具会照常在终端里问
import { hookStdout, type HookReply, type HookTool } from "./hook";

const DEFAULT_TIMEOUT_MS = 870_000; // 比钩子的 900 秒超时短一点，保证我们先放手

/**
 * 让连 127.0.0.1 不走代理：用户常开着 HTTP_PROXY，Bun 的 fetch 连本机也会走代理，钩子内容（命令原文）不该经过代理，代理回的东西也不该信。
 * NO_PROXY 和 no_proxy 里已有的值合并去重后再追加 127.0.0.1，两个变量写成一样的，哪个都不丢
 */
export function bypassProxyForLoopback(env: Record<string, string | undefined> = process.env): void {
  const hosts: string[] = [];
  for (const v of [env.NO_PROXY, env.no_proxy]) {
    for (const part of (v ?? "").split(",")) {
      const h = part.trim();
      if (h && !hosts.includes(h)) hosts.push(h);
    }
  }
  if (!hosts.includes("127.0.0.1")) hosts.push("127.0.0.1");
  env.NO_PROXY = env.no_proxy = hosts.join(",");
}

/** 只认这三种形状，其余一律当作不合法 */
function parseReply(x: unknown): HookReply | null {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  if (r.decision === "allow") return { decision: "allow" };
  if (r.decision === "none") return { decision: "none" };
  if (r.decision === "deny" && typeof r.message === "string") return { decision: "deny", message: r.message };
  return null;
}

/** 读完标准输入，问本机小助手，返回要打到标准输出的东西。任何失败都返回 ""。永不抛 */
export async function runPermissionHook(
  stdin: string,
  opts: { port?: number; env?: Record<string, string | undefined>; timeoutMs?: number; tool?: HookTool } = {},
): Promise<string> {
  try {
    const env = opts.env ?? process.env;
    // 托管会话的批准走 canUseTool / app-server 的批准请求，这里再问一次就成了两条，直接不表态
    if (env.TOKENPET_MANAGED === "1") return "";
    const port = opts.port ?? 47615;
    const query = opts.tool === "codex" ? "?tool=codex" : "";
    const res = await fetch(`http://127.0.0.1:${port}/local/hook/permission${query}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stdin,
      // 小助手从不跳转；回了跳转说明端口上不是我们，跟过去拿到的"同意"不能信
      redirect: "error",
      signal: AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (res.status !== 200) return "";
    const reply = parseReply(JSON.parse(await res.text()));
    return reply ? hookStdout(reply) : "";
  } catch {
    return "";
  }
}

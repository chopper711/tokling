// 下发给手机的有序工具名单（设计 4.2）：手机照着显示工具名、颜色、能做什么、怎么装，不再在 App 里写死。
// ACP 工具能不能列历史会话，看 initialize 返回的能力；探测结果缓存 10 分钟，没探测过先按“能”（老行为）。
import { tmpdir } from "node:os";
import { augmentedPath } from "../config";
import type { ToolListItem, ToolStatus } from "../types";
import { acpConfig, connectAcp, type AcpConnect } from "./acp";
import { binInfo } from "./bins";
import { REGISTRY, toolDef } from "./registry";

export interface AcpCaps {
  list: boolean;
  load: boolean;
  resume: boolean;
}

/** initialize 的返回 → 能力 */
export function capsFromInit(init: any): AcpCaps {
  const a = init?.agentCapabilities ?? {};
  const s = a.sessionCapabilities ?? {};
  return { list: !!s.list, load: !!a.loadSession, resume: !!s.resume };
}

/** 按登记表顺序拼名单：装了的、或者没装也要列的才发 */
export function buildToolList(info: Record<string, ToolStatus | undefined>, capsOf: (tool: string) => AcpCaps | null): ToolListItem[] {
  const out: ToolListItem[] = [];
  for (const d of REGISTRY) {
    const st = info[d.id] ?? { installed: false };
    if (!st.installed && !d.listWhenMissing) continue;
    const caps = d.kind === "acp" ? capsOf(d.id) : null;
    const install = d.install();
    const hints = d.resumeHints?.();
    out.push({
      id: d.id,
      name: d.name,
      ...(d.shortName ? { shortName: d.shortName } : {}),
      color: d.color,
      installed: st.installed,
      ...(st.version ? { version: st.version } : {}),
      listWhenMissing: d.listWhenMissing,
      canFork: d.canFork,
      ...(d.acp?.editsNeverAsk ? { asksBeforeEdits: false } : {}),
      hasHistory: caps ? caps.list && (caps.load || caps.resume) : true,
      hasModels: true,
      hasEffort: true,
      ...(d.resumeCommand ? { resumeCommand: d.resumeCommand } : {}),
      ...(hints && Object.keys(hints).length ? { resumeHints: hints } : {}),
      install: { before: install.before, ...(install.command ? { command: install.command } : {}), after: install.after },
    });
  }
  return out;
}

const TTL_MS = 10 * 60_000;
const PROBE_MS = 15_000;
const capsCache = new Map<string, { at: number; caps: AcpCaps }>();
const probing = new Set<string>();

/** 只给测试用 */
export function _resetCapsCache(): void {
  capsCache.clear();
  probing.clear();
}

/** 缓存里的能力；过期或没有时在后台探测一次（起进程、initialize、关掉），这次先回缓存里的或 null */
export function acpCaps(tool: string, deps: { connect?: AcpConnect; bin?: () => string | null; now?: () => number } = {}): AcpCaps | null {
  const now = (deps.now ?? Date.now)();
  const hit = capsCache.get(tool);
  if (hit && now - hit.at < TTL_MS) return hit.caps;
  const def = toolDef(tool);
  const bin = deps.bin ?? (() => binInfo(tool).path ?? null);
  if (def?.kind === "acp" && !probing.has(tool) && bin()) {
    probing.add(tool);
    const cfg = acpConfig(def, bin, { ...process.env, PATH: augmentedPath() });
    const connect = deps.connect ?? connectAcp;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void Promise.race([
      connect(cfg, tmpdir(), { onUpdate: () => {}, onPermission: async () => ({ outcome: { outcome: "cancelled" } }) }).then((l) => {
        l.close();
        capsCache.set(tool, { at: (deps.now ?? Date.now)(), caps: capsFromInit(l.init) });
      }),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error("timeout")), PROBE_MS);
        (timer as any).unref?.();
      }),
    ])
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        probing.delete(tool);
      });
  }
  return hit?.caps ?? null;
}

// 已配对手机的增删：同一台手机重复配对时替换旧记录，不再一台手机占好几行
import type { PairedDevice } from "./config";
import { systemLang, type Lang } from "./i18n";

export interface PairInput {
  name: string;
  /** 手机上 TokenPet 的固定编号；老版本 App 不带 */
  installId?: string;
  token: string;
  newId: () => string;
  now?: Date;
}

/**
 * 记下一次配对。返回新的设备列表、这次用的记录、被并掉的旧记录 id（调用方要把它们的遥控连接断掉）。
 * - 带 installId、已经有同编号的：就地换令牌和名字，id 和遥控授权都留着
 * - 带 installId、没有同编号但有同名的老记录（老版本 App 配的，没有编号）：认作这台手机以前配的，
 *   接着用最近那条（保留授权），其余同名老记录删掉
 * - 不带 installId（老版本 App）：照旧加一条
 */
export function upsertPairedDevice(devices: PairedDevice[], p: PairInput): { devices: PairedDevice[]; device: PairedDevice; removed: string[] } {
  const pairedAt = (p.now ?? new Date()).toISOString();
  const installId = p.installId?.trim().slice(0, 64) || undefined;
  if (!installId) {
    const device: PairedDevice = { id: p.newId(), token: p.token, name: p.name, pairedAt };
    return { devices: [...devices, device], device, removed: [] };
  }
  const same = devices.filter((d) => d.installId === installId);
  const legacy = devices.filter((d) => !d.installId && d.name === p.name);
  const candidates = same.length ? same : legacy;
  // 留最近用过（或最近配对）的那条
  const keep = [...candidates].sort((a, b) => stamp(b) - stamp(a))[0];
  const drop = new Set([...same, ...legacy].map((d) => d.id));
  if (keep) drop.delete(keep.id);
  const device: PairedDevice = keep
    ? { ...keep, token: p.token, name: p.name, pairedAt, installId }
    : { id: p.newId(), token: p.token, name: p.name, pairedAt, installId };
  const out = devices.filter((d) => !drop.has(d.id)).map((d) => (d.id === device.id ? device : d));
  if (!keep) out.push(device);
  return { devices: out, device, removed: [...drop] };
}

type DeviceStamp = Pick<PairedDevice, "id" | "name" | "pairedAt" | "lastSeenAt">;
const stamp = (d: DeviceStamp) => Math.max(Date.parse(d.lastSeenAt ?? "") || 0, Date.parse(d.pairedAt) || 0);

/** 多久没来取数据就算不在用了 */
export const STALE_MS = 24 * 3600_000;

/**
 * 面板“清理重复”要删的记录：同名的几条里，留最近用过的那条，其余一天没来过的都算重复。
 * 一天内来过的不删（可能真是两台同名手机）
 */
export function staleDuplicates(devices: DeviceStamp[], now = Date.now()): string[] {
  const groups = new Map<string, DeviceStamp[]>();
  for (const d of devices) groups.set(d.name, [...(groups.get(d.name) ?? []), d]);
  const out: string[] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const [, ...rest] = [...g].sort((a, b) => stamp(b) - stamp(a));
    for (const d of rest) if (now - (Date.parse(d.lastSeenAt ?? "") || 0) > STALE_MS) out.push(d.id);
  }
  return out;
}

/** 这台手机该用的语言：记过的用记下的，没记过（老版本 App、找不到这台）用电脑的系统语言 */
export function deviceLang(devices: Pick<PairedDevice, "id" | "lang">[], id: string | undefined): Lang {
  return devices.find((d) => d.id === id)?.lang ?? systemLang();
}

/** 最近在用的、记过语言的那台手机的语言；给不知道发给谁的文字（后台刷新、广播）用。都没记过返回 null */
export function recentLang(devices: (DeviceStamp & Pick<PairedDevice, "lang">)[]): Lang | null {
  const withLang = devices.filter((d) => d.lang);
  if (!withLang.length) return null;
  return [...withLang].sort((a, b) => stamp(b) - stamp(a))[0]!.lang!;
}

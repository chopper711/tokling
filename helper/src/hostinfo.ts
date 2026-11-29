// 这台电脑本身的一些情况：局域网地址、是什么系统、是不是从压缩包里直接打开的
import { networkInterfaces, tmpdir } from "node:os";

type Ifaces = ReturnType<typeof networkInterfaces>;

/**
 * 手机手动填地址用：只列 IPv4，去掉回环（127.x）、链路本地（169.254.x，没拿到路由器分配的地址时才有）
 * 和 198.18.x / 198.19.x（代理、VPN 软件的虚拟网卡常用这一段，手机连不上）
 */
export function lanAddresses(ifaces: Ifaces = networkInterfaces()): string[] {
  const out: string[] = [];
  for (const list of Object.values(ifaces)) {
    for (const a of list ?? []) {
      // 老版本 Node 的 family 是数字 4
      const v4 = a.family === "IPv4" || (a.family as unknown) === 4;
      if (!v4 || a.internal || a.address.startsWith("127.") || a.address.startsWith("169.254.") || /^198\.1[89]\./.test(a.address)) continue;
      if (!out.includes(a.address)) out.push(a.address);
    }
  }
  return out;
}

/** 给手机看的平台：Windows 的确认框按钮是“是 / 否”，Mac 是“允许 / 拒绝”，手机据此改文案 */
export type PlatformTag = "mac" | "win" | "other";

export function platformTag(p: string = process.platform): PlatformTag {
  return p === "darwin" ? "mac" : p === "win32" ? "win" : "other";
}

/**
 * Windows 上直接在压缩包里双击 exe，系统会把它解到临时目录里跑（比如 …\AppData\Local\Temp\Temp1_TokenPet.zip\…）。
 * 这样跑起来的小助手关掉后文件就没了，开机自启也会指向一个不存在的地方，要提醒用户先解压
 */
export function runningFromTemp(exe: string = process.execPath, platform: string = process.platform, tmp: string = tmpdir()): boolean {
  if (platform !== "win32") return false;
  // 用 bun 跑源码时不算
  if (/[\\/]bun(\.exe)?$/i.test(exe)) return false;
  const e = exe.replace(/\//g, "\\").toLowerCase();
  const t = tmp.replace(/\//g, "\\").toLowerCase().replace(/\\+$/, "");
  if (t && e.startsWith(t + "\\")) return true;
  return e.includes("\\appdata\\local\\temp\\") || /\\temp\d*_[^\\]*\.zip\\/.test(e);
}

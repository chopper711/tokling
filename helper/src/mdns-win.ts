// Windows 上用系统自带的服务发现广播自己（dnsapi.dll 的 DnsServiceRegister，Windows 10 1809 起有）。
// 为什么不用 bonjour-service：Windows 自己的 mDNS 服务（Dnscache）占着 UDP 5353，防火墙自带的“mDNS (UDP-In)”规则也只放行它，
// 自己再开一个 5353 常常收不到手机的查询，手机上就一直找不到电脑，只能手动输 IP。交给系统广播就没这些问题。
// 注册失败（系统太旧、接口报错）返回 null，调用方改用 bonjour-service
import { hostname } from "node:os";

export interface WinServiceOpts {
  name: string;
  type: string;
  port: number;
  /** 电脑名，不带 .local；默认取系统的 */
  host?: string;
  txt: Record<string, string>;
}

/** 和 dnsapi 打交道的那几个函数，测试里换成假的 */
export interface WinDnsFfi {
  /** DnsServiceConstructInstance，失败返回 0 或 null */
  construct(service: string, host: string, port: number, keys: string[], values: string[]): number | bigint | null;
  /** DnsServiceRegister，成功返回 DNS_REQUEST_PENDING（9506） */
  register(instance: number | bigint): number;
  deregister(): void;
  free(instance: number | bigint): void;
}

const DNS_REQUEST_PENDING = 9506;

export const serviceFullName = (o: WinServiceOpts) => `${o.name}._${o.type}._tcp.local`;

/** 注册成功返回注销函数，失败返回 null */
export function registerWinService(o: WinServiceOpts, ffi?: WinDnsFfi): (() => void) | null {
  try {
    const f = ffi ?? nativeFfi();
    const keys = Object.keys(o.txt);
    const inst = f.construct(serviceFullName(o), `${o.host ?? hostname()}.local`, o.port, keys, keys.map((k) => o.txt[k]));
    if (!inst) return null;
    const st = f.register(inst);
    if (st !== DNS_REQUEST_PENDING) {
      console.error(`系统服务发现注册失败（${st}），改用自己广播`);
      f.free(inst);
      return null;
    }
    return () => {
      try {
        f.deregister();
        f.free(inst);
      } catch {}
    };
  } catch (e: any) {
    console.error("系统服务发现用不了，改用自己广播：", e?.message ?? e);
    return null;
  }
}

/** 真正的 dnsapi 调用。传进去的字符串、数组、请求结构体都留着引用，免得被回收后系统还在读 */
function nativeFfi(): WinDnsFfi {
  // 只在 Windows 上加载
  const { dlopen, FFIType, JSCallback, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const lib = dlopen("dnsapi.dll", {
    DnsServiceConstructInstance: {
      args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u16, FFIType.u16, FFIType.u16, FFIType.u32, FFIType.ptr, FFIType.ptr],
      returns: FFIType.ptr,
    },
    DnsServiceRegister: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
    DnsServiceDeRegister: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.u32 },
    DnsServiceFreeInstance: { args: [FFIType.ptr], returns: FFIType.void },
  });
  const wide = (s: string) => Buffer.from(s + "\0", "utf16le");
  const keep: unknown[] = [];
  // 注册完成的回调（系统在别的线程调，只是告诉结果，这里不用管）
  const done = new JSCallback(() => {}, { args: [FFIType.u32, FFIType.ptr, FFIType.ptr], returns: FFIType.void, threadsafe: true });
  keep.push(done);
  let req: Buffer | null = null;
  return {
    construct(service, host, port, keys, values) {
      const s = wide(service), h = wide(host);
      const ks = keys.map(wide), vs = values.map(wide);
      const kp = new BigUint64Array(ks.map((b) => BigInt(ptr(b))));
      const vp = new BigUint64Array(vs.map((b) => BigInt(ptr(b))));
      keep.push(s, h, ks, vs, kp, vp);
      return lib.symbols.DnsServiceConstructInstance(ptr(s), ptr(h), null, null, port, 0, 0, keys.length, keys.length ? ptr(kp) : null, keys.length ? ptr(vp) : null);
    },
    register(inst) {
      // DNS_SERVICE_REGISTER_REQUEST（x64）：Version、InterfaceIndex（0=所有网卡）、pServiceInstance、回调、pQueryContext、hCredentials、unicastEnabled
      req = Buffer.alloc(48);
      req.writeUInt32LE(1, 0); // DNS_QUERY_REQUEST_VERSION1
      req.writeUInt32LE(0, 4);
      req.writeBigUInt64LE(BigInt(inst), 8);
      req.writeBigUInt64LE(BigInt(done.ptr!), 16);
      keep.push(req);
      return lib.symbols.DnsServiceRegister(ptr(req), null);
    },
    deregister() {
      if (req) lib.symbols.DnsServiceDeRegister(ptr(req), null);
    },
    free(inst) {
      lib.symbols.DnsServiceFreeInstance(Number(inst) as any);
    },
  };
}

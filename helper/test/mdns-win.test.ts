// Windows 上用系统自带的服务发现（dnsapi 的 DnsServiceRegister）广播自己：
// Windows 自己的 mDNS 服务占着 UDP 5353，防火墙也只给它开了口子，自己开 5353 手机常常找不到电脑
import { expect, test } from "bun:test";
import { registerWinService, serviceFullName } from "../src/mdns-win";

const opts = { name: "Tokling 小明的电脑", type: "tokenpet", port: 47615, host: "DESKTOP-1", txt: { id: "abc", name: "小明的电脑", v: "1" } };

test("服务全名：实例名._tokenpet._tcp.local", () => {
  expect(serviceFullName(opts)).toBe("Tokling 小明的电脑._tokenpet._tcp.local");
});

test("注册成功（返回 DNS_REQUEST_PENDING）：带上名字、主机名、端口和 txt，返回注销函数", () => {
  const calls: any = {};
  const r = registerWinService(opts, {
    construct: (svc, host, port, keys, values) => {
      Object.assign(calls, { svc, host, port, keys, values });
      return 1n;
    },
    register: () => 9506,
    deregister: () => (calls.dereg = true),
    free: () => (calls.freed = true),
  });
  expect(r).not.toBeNull();
  expect(calls).toMatchObject({ svc: "Tokling 小明的电脑._tokenpet._tcp.local", host: "DESKTOP-1.local", port: 47615, keys: ["id", "name", "v"], values: ["abc", "小明的电脑", "1"] });
  r!();
  expect(calls.dereg).toBe(true);
});

test("注册失败或系统没这个接口：返回 null，改用自己广播", () => {
  const ffi = { construct: () => 1n, register: () => 87, deregister: () => {}, free: () => {} };
  expect(registerWinService(opts, ffi)).toBeNull();
  expect(registerWinService(opts, { ...ffi, construct: () => 0n })).toBeNull();
  expect(registerWinService(opts, { ...ffi, construct: () => { throw new Error("no dnsapi"); } })).toBeNull();
});

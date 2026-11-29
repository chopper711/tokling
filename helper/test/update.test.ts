import { describe, expect, test } from "bun:test";
import { compareVersions } from "../src/version";
import { pickUpdate, UpdateChecker } from "../src/update";

describe("版本比较", () => {
  test("按数字比，不按字符串", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
    expect(compareVersions("v0.3.0", "0.2.9")).toBeGreaterThan(0);
    expect(compareVersions("0.2.0", "0.2.1")).toBeLessThan(0);
  });
});

describe("挑新版本", () => {
  const m = { version: "0.3.0", notes: "修了几个 bug", mac: "https://x.example/a.dmg", win: "https://x.example/a.zip", url: "https://x.example/" };
  test("比当前新才算", () => {
    expect(pickUpdate(m, "0.3.0")).toBeNull();
    expect(pickUpdate(m, "0.4.0")).toBeNull();
    expect(pickUpdate(m, "0.2.0", "darwin")).toEqual({ version: "0.3.0", notes: "修了几个 bug", url: "https://x.example/a.dmg" });
  });
  test("按平台挑安装包，没有就用下载页", () => {
    expect(pickUpdate(m, "0.2.0", "win32")?.url).toBe("https://x.example/a.zip");
    expect(pickUpdate(m, "0.2.0", "linux")?.url).toBe("https://x.example/");
    expect(pickUpdate({ version: "0.3.0" }, "0.2.0", "darwin")).toEqual({ version: "0.3.0" });
  });
  test("不是 http(s) 的地址丢掉", () => {
    expect(pickUpdate({ version: "0.3.0", mac: "file:///etc/passwd", url: "javascript:alert(1)" }, "0.2.0", "darwin")?.url).toBeUndefined();
  });
  test("格式不对返回空", () => {
    expect(pickUpdate(null)).toBeNull();
    expect(pickUpdate({ version: 3 })).toBeNull();
    expect(pickUpdate({ version: "最新版" })).toBeNull();
  });
});

describe("检查器", () => {
  test("没配地址就不发请求", async () => {
    const c = new UpdateChecker(() => "");
    expect(c.enabled).toBe(false);
    expect(await c.check()).toBeNull();
  });
  test("从地址读清单", async () => {
    const server = Bun.serve({ port: 0, fetch: () => Response.json({ version: "99.0.0", url: "https://x.example/" }) });
    try {
      const c = new UpdateChecker(() => `http://127.0.0.1:${server.port}/latest.json`);
      expect((await c.check())?.version).toBe("99.0.0");
      expect(c.available?.url).toBe("https://x.example/");
    } finally {
      server.stop(true);
    }
  });
});

// 后台刷新出的快照、会话事件双语写，回复时按请求的语言挑：手机切语言后立刻跟上
import { describe, expect, test } from "bun:test";
import { bilingual, resolveDeep, resolveText, tr, withLang } from "../src/i18n";
import { reasonText } from "../src/sessions/machine";
import { localizeSnapshot } from "../src/snapshot";
import type { Snapshot } from "../src/types";

describe("双语写、按请求挑", () => {
  test("双语模式下 tr 两种都写，按语言挑出来", () => {
    const s = bilingual(() => tr("额度用完", "Out of quota"));
    expect(withLang("zh", () => resolveText(s))).toBe("额度用完");
    expect(withLang("en", () => resolveText(s))).toBe("Out of quota");
  });

  test("一句里套着另一句、前后还有别的字", () => {
    const s = bilingual(() => "Codex：" + tr(`登录过期（${tr("五小时", "5h")}）`, `Sign-in expired (${tr("五小时", "5h")})`));
    expect(withLang("zh", () => resolveText(s))).toBe("Codex：登录过期（五小时）");
    expect(withLang("en", () => resolveText(s))).toBe("Codex：Sign-in expired (5h)");
  });

  test("两种写法一样就不加记号；普通请求里 tr 照旧", () => {
    expect(bilingual(() => tr("Codex", "Codex"))).toBe("Codex");
    expect(withLang("en", () => tr("中", "en"))).toBe("en");
  });

  test("异步回调里也是双语", async () => {
    const s = await bilingual(async () => {
      await new Promise((r) => setTimeout(r, 1));
      return tr("没拉到", "Couldn’t fetch");
    });
    expect(withLang("en", () => resolveText(s))).toBe("Couldn’t fetch");
  });

  test("快照里的报错、说明按请求的语言出，不用等下一轮刷新", () => {
    const raw = bilingual(
      () =>
        ({
          providers: [{ id: "claude", name: "Claude Code", kind: "subscription", status: "ok", error: tr("登录过期了", "Sign-in expired"), note: tr("先显示旧数据", "Showing old data"), windows: [{ id: "five_hour", label: tr("5 小时", "5-hour"), usedPercent: 10 }] }],
        }) as unknown as Snapshot,
    );
    const en = withLang("en", () => localizeSnapshot(raw)).providers[0]!;
    expect([en.error, en.note, en.windows[0]!.label]).toEqual(["Sign-in expired", "Showing old data", "5-hour"]);
    const zh = withLang("zh", () => localizeSnapshot(raw)).providers[0]!;
    expect([zh.error, zh.note, zh.windows[0]!.label]).toEqual(["登录过期了", "先显示旧数据", "5 小时"]);
  });

  test("resolveDeep 不动数字、null 和没有记号的字", () => {
    expect(resolveDeep({ a: 1, b: null, c: ["x", { d: true }] })).toEqual({ a: 1, b: null, c: ["x", { d: true }] });
  });

  test("会话出错原因存原因码，发出去时按语言出字", () => {
    expect(withLang("en", () => reasonText("quota"))).toBe("Out of quota");
    expect(withLang("zh", () => reasonText("apiError"))).toBe("接口报错");
    expect(reasonText("interrupted")).toBe("interrupted");
  });
});

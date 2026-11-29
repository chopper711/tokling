// 待批准表：登记、处理、超时、撤销、onChange 顺序
import { describe, expect, spyOn, test } from "bun:test";
import { Approvals } from "../src/control/approvals";
import type { Approval } from "../src/types";

type Input = Omit<Approval, "id" | "createdAt" | "expiresAt">;

function item(over: Partial<Input> = {}): Input {
  return {
    sessionKey: "claude:s1",
    source: "hook",
    tool: "Bash",
    kind: "shell",
    title: "运行命令",
    detail: "ls -la",
    canAllowForSession: true,
    ...over,
  };
}

describe("Approvals", () => {
  test("登记后在列表里，同意后 done 得到结果并从列表消失", async () => {
    const t = new Approvals();
    const { approval, done } = t.add(item());
    expect(approval.id).toBeTruthy();
    expect(approval.createdAt).toBeTruthy();
    expect(approval.expiresAt).toBeUndefined();
    expect(t.list().map((a) => a.id)).toEqual([approval.id]);
    expect(t.decide(approval.id, "allow", "d1")).toBe(true);
    expect(await done).toEqual({ decision: "allow", by: "d1" });
    expect(t.list()).toEqual([]);
  });

  test("拒绝同理", async () => {
    const t = new Approvals();
    const { approval, done } = t.add(item());
    expect(t.decide(approval.id, "deny", "d1")).toBe(true);
    expect(await done).toEqual({ decision: "deny", by: "d1" });
    expect(t.list()).toEqual([]);
  });

  test("allowSession 在不能整会话放行的条目上按 allow 处理", async () => {
    const t = new Approvals();
    const a = t.add(item({ canAllowForSession: false }));
    const b = t.add(item({ canAllowForSession: true }));
    t.decide(a.approval.id, "allowSession", "d1");
    t.decide(b.approval.id, "allowSession", "d1");
    expect(await a.done).toEqual({ decision: "allow", by: "d1" });
    expect(await b.done).toEqual({ decision: "allowSession", by: "d1" });
  });

  test("处理过的再处理返回 false，done 只有一个结果", async () => {
    const t = new Approvals();
    const { approval, done } = t.add(item());
    expect(t.decide(approval.id, "allow", "d1")).toBe(true);
    expect(t.decide(approval.id, "deny", "d2")).toBe(false);
    expect(t.withdraw(approval.id, "withdrawn")).toBe(false);
    expect(await done).toEqual({ decision: "allow", by: "d1" });
  });

  test("超时得到 {decision:\"none\",reason:\"timeout\"}", async () => {
    const t = new Approvals();
    const { approval, done } = t.add(item(), 20);
    expect(approval.expiresAt).toBeTruthy();
    await Bun.sleep(40);
    expect(await done).toEqual({ decision: "none", reason: "timeout" });
    expect(t.list()).toEqual([]);
    expect(t.decide(approval.id, "allow", "d1")).toBe(false);
  });

  test("expiresAt 按注入的时钟算", () => {
    const t = new Approvals({ now: () => 1_000_000 });
    const { approval } = t.add(item(), 5000);
    expect(approval.createdAt).toBe(new Date(1_000_000).toISOString());
    expect(approval.expiresAt).toBe(new Date(1_005_000).toISOString());
    t.withdraw(approval.id, "withdrawn");
  });

  test("withdrawSession 只结束那个会话的", async () => {
    const t = new Approvals();
    const a1 = t.add(item({ sessionKey: "claude:a" }));
    const a2 = t.add(item({ sessionKey: "claude:a" }));
    const b = t.add(item({ sessionKey: "claude:b" }));
    expect(t.withdrawSession("claude:a")).toBe(2);
    expect(await a1.done).toEqual({ decision: "none", reason: "elsewhere" });
    expect(await a2.done).toEqual({ decision: "none", reason: "elsewhere" });
    expect(t.list().map((a) => a.id)).toEqual([b.approval.id]);
    expect(t.withdrawSession("claude:a")).toBe(0);
  });

  test("releaseHooks 不动 managed 来源的", async () => {
    const t = new Approvals();
    const h = t.add(item({ source: "hook" }));
    const m = t.add(item({ source: "managed" }));
    expect(t.releaseHooks()).toBe(1);
    expect(await h.done).toEqual({ decision: "none", reason: "offline" });
    expect(t.list().map((a) => a.id)).toEqual([m.approval.id]);
    expect(t.decide(m.approval.id, "deny", "d1")).toBe(true);
    expect(await m.done).toEqual({ decision: "deny", by: "d1" });
  });

  test("onChange 的顺序", async () => {
    const events: string[] = [];
    const t = new Approvals({
      onChange: (e) => events.push(e.op === "add" ? `add:${e.approval.id}` : `remove:${e.id}:${e.reason}`),
    });
    const a = t.add(item()).approval.id;
    const b = t.add(item()).approval.id;
    const c = t.add(item(), 10).approval.id;
    const d = t.add(item()).approval.id;
    const e = t.add(item({ sessionKey: "claude:x" })).approval.id;
    const f = t.add(item({ sessionKey: "claude:y" })).approval.id;
    t.decide(a, "allow", "d1");
    t.decide(b, "deny", "d1");
    await Bun.sleep(30);
    t.withdraw(d, "withdrawn");
    t.withdrawSession("claude:x");
    t.releaseHooks();
    expect(events).toEqual([
      `add:${a}`,
      `add:${b}`,
      `add:${c}`,
      `add:${d}`,
      `add:${e}`,
      `add:${f}`,
      `remove:${a}:allowed`,
      `remove:${b}:denied`,
      `remove:${c}:timeout`,
      `remove:${d}:withdrawn`,
      `remove:${e}:elsewhere`,
      `remove:${f}:offline`,
    ]);
  });

  test("不存在的 id 返回 false 不抛", () => {
    const t = new Approvals();
    expect(t.decide("nope", "allow", "d1")).toBe(false);
    expect(t.withdraw("nope", "withdrawn")).toBe(false);
    expect(t.withdrawSession("nope")).toBe(0);
    expect(t.releaseHooks()).toBe(0);
  });

  test("onChange 抛错不影响结局", async () => {
    const err = spyOn(console, "error").mockImplementation(() => {});
    const t = new Approvals({
      onChange: () => {
        throw new Error("坏了");
      },
    });
    const { approval, done } = t.add(item());
    expect(t.decide(approval.id, "deny", "d1")).toBe(true);
    expect(await done).toEqual({ decision: "deny", by: "d1" });
    expect(err).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });
});

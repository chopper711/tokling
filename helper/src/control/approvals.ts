// 待批准表：内存里记着等手机处理的工具调用，没有任何 I/O。
// 每条只会有一个结局；超时、撤销、断线一律"不表态"，绝不会变成同意。
import { randomUUID } from "node:crypto";
import type { Approval, ApprovalDecision, ApprovalOutcome } from "../types";

type NoneReason = Extract<ApprovalOutcome, { decision: "none" }>["reason"];
type RemoveReason = "allowed" | "denied" | NoneReason;

export type ApprovalChange = { op: "add"; approval: Approval } | { op: "remove"; id: string; reason: string };

interface Entry {
  approval: Approval;
  resolve: (o: ApprovalOutcome) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class Approvals {
  private readonly now: () => number;
  private readonly onChange?: (e: ApprovalChange) => void;
  private readonly entries = new Map<string, Entry>();

  constructor(opts: { now?: () => number; onChange?: (e: ApprovalChange) => void } = {}) {
    this.now = opts.now ?? Date.now;
    this.onChange = opts.onChange;
  }

  /** 登记并等结局。timeoutMs 不传就一直等 */
  add(
    a: Omit<Approval, "id" | "createdAt" | "expiresAt">,
    timeoutMs?: number,
  ): { approval: Approval; done: Promise<ApprovalOutcome> } {
    const t = this.now();
    const approval: Approval = {
      ...a,
      id: randomUUID(),
      createdAt: new Date(t).toISOString(),
      ...(timeoutMs !== undefined ? { expiresAt: new Date(t + timeoutMs).toISOString() } : {}),
    };
    let resolve!: (o: ApprovalOutcome) => void;
    const done = new Promise<ApprovalOutcome>((r) => (resolve = r));
    const entry: Entry = { approval, resolve };
    this.entries.set(approval.id, entry);
    if (timeoutMs !== undefined) {
      entry.timer = setTimeout(() => this.finish(approval.id, { decision: "none", reason: "timeout" }, "timeout"), timeoutMs);
    }
    this.emit({ op: "add", approval });
    return { approval, done };
  }

  list(): Approval[] {
    return [...this.entries.values()].map((e) => e.approval);
  }

  /** 手机处理。找不到或已经处理过返回 false */
  decide(id: string, decision: ApprovalDecision, deviceId: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    // 这条不允许整会话放行时，allowSession 只算这一次同意
    const d: ApprovalDecision =
      decision === "allowSession" && !entry.approval.canAllowForSession ? "allow" : decision;
    return this.finish(id, { decision: d, by: deviceId }, d === "deny" ? "denied" : "allowed");
  }

  /** 不表态地结束一条 */
  withdraw(id: string, reason: "withdrawn" | "elsewhere" | "offline"): boolean {
    return this.finish(id, { decision: "none", reason }, reason);
  }

  /** 某个会话名下所有未处理的都不表态地结束（默认按 elsewhere），返回结束了几条 */
  withdrawSession(sessionKey: string, reason: "withdrawn" | "elsewhere" = "elsewhere"): number {
    return this.withdrawWhere((a) => a.sessionKey === sessionKey, reason);
  }

  /** 所有 source==="hook" 的按 offline 结束 */
  releaseHooks(): number {
    return this.withdrawWhere((a) => a.source === "hook", "offline");
  }

  private withdrawWhere(pred: (a: Approval) => boolean, reason: "withdrawn" | "elsewhere" | "offline"): number {
    let n = 0;
    for (const e of [...this.entries.values()]) {
      if (pred(e.approval) && this.withdraw(e.approval.id, reason)) n++;
    }
    return n;
  }

  /** 先从表里删掉再给结局，保证每条只结束一次 */
  private finish(id: string, outcome: ApprovalOutcome, reason: RemoveReason): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    entry.resolve(outcome);
    this.emit({ op: "remove", id, reason });
    return true;
  }

  private emit(e: ApprovalChange): void {
    try {
      this.onChange?.(e);
    } catch (err) {
      console.error("待批准表通知出错：", err);
    }
  }
}

// 遥控日志：谁在什么时候批准、拒绝了什么、发起了哪个对话，一行一个 JSON，只追加
// 只记动作和名字，不记命令、文件内容这类正文
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR } from "../config";

export type AuditAction =
  | "enroll"
  | "revoke"
  | "allow"
  | "deny"
  | "enable"
  | "disable"
  | "hookInstall"
  | "hookUninstall"
  // 手机发起对话、发消息、停止、删除；照旧只记会话 key 和工具，不记正文
  | "start"
  | "message"
  | "interrupt"
  | "delete"
  // 接着聊电脑上的会话（第三版）
  | "adopt"
  // 中途切换批准模式（1.1.2）
  | "mode";
export interface AuditLine {
  at: string;
  device?: string;
  deviceName?: string;
  action: AuditAction;
  session?: string;
  tool?: string;
}

export class Audit {
  /** 已存在的旧日志可能是 0644：第一次写之前改成 0600 */
  private checked = false;

  constructor(
    private path = join(DATA_DIR, "control.log"),
    private maxBytes = 5 * 1024 * 1024,
  ) {}

  write(l: Omit<AuditLine, "at">): void {
    // 只挑白名单里的字段，调用方多塞的东西一律不落盘
    const rec: AuditLine = { at: new Date().toISOString(), action: l.action };
    if (l.device) rec.device = l.device;
    if (l.deviceName) rec.deviceName = l.deviceName;
    if (l.session) rec.session = l.session;
    if (l.tool) rec.tool = l.tool;
    const line = JSON.stringify(rec) + "\n";
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      if (!this.checked && existsSync(this.path)) chmodSync(this.path, 0o600);
      this.checked = true;
      if (existsSync(this.path) && statSync(this.path).size + Buffer.byteLength(line) > this.maxBytes) {
        renameSync(this.path, this.path + ".1");
      }
      // 记着谁批准了什么，只给自己看
      appendFileSync(this.path, line, { mode: 0o600 });
    } catch (e) {
      console.error("遥控日志写不进去：", (e as Error).message);
    }
  }

  recent(n = 50): AuditLine[] {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch {
      return [];
    }
    const out: AuditLine[] = [];
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
      const s = lines[i]!.trim();
      if (!s) continue;
      try {
        out.push(JSON.parse(s) as AuditLine);
      } catch {
        // 坏行跳过
      }
    }
    return out;
  }
}

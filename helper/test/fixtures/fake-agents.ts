// 测试用的假驱动：不起真的 claude / codex，不花额度。
// 收到一条消息后依次发 session（只在第一次）、一条 text（"收到：<原话>"）、turnEnd done；
// 消息里有"批准"两个字时先 ask 一次：同意了照常回，拒绝或不表态就回"被拒绝了"。
// 消息里有"崩溃"：起一个工具调用、要一次批准，不等结局就 fatal（像进程半路没了）。
// 消息里有"卡住"：这一轮一直不结束（用来测小助手重启时还在跑）。
// log 记下打开、发送、批准结局、停止、关闭，单元测试直接看数组，子进程里写到文件给外面看。
// 第三版：fork 时给新 id；带了 fork / model / effort 时多记一行 opts，中途换模型记 configure
import { randomUUID } from "node:crypto";
import type { AgentDriver, AgentEvent, AgentHandle } from "../../src/control/agent";
import type { Tool } from "../../src/types";

type OpenOpts = Parameters<AgentDriver["open"]>[0];

class FakeAgent implements AgentHandle {
  private announced = false;
  private closed = false;
  private turnSeq = 0;
  /** 正在跑的那一轮；没有是 null */
  private running: number | null = null;
  private aborted = new Set<number>();
  private queue: Promise<void> = Promise.resolve();
  private readonly sid: string;

  constructor(
    private readonly tool: Tool,
    private readonly opts: OpenOpts,
    private readonly log: (line: string) => void,
  ) {
    // 接着聊用原 id；分一份（fork）出来的是新 id
    this.sid = opts.resumeId && !opts.fork ? opts.resumeId : `fake-${randomUUID()}`;
  }

  configure(m: { model?: string; effort?: string }): void {
    this.log(`configure ${this.tool} ${m.model ?? "-"} ${m.effort ?? "-"}`);
  }

  private emit(e: AgentEvent): void {
    if (!this.closed) this.opts.onEvent(e);
  }

  send(text: string): void {
    this.log(`send ${this.tool} ${text}`);
    const t = ++this.turnSeq;
    this.queue = this.queue.then(() => this.run(t, text)).catch(() => {});
  }

  private async run(t: number, text: string): Promise<void> {
    await Promise.resolve();
    if (this.closed) return;
    this.running = t;
    if (!this.announced) {
      this.announced = true;
      this.emit({ k: "session", id: this.sid });
    }
    if (text.includes("崩溃")) {
      this.emit({ k: "activity", kind: "shell", summary: "make build", status: "running", id: `act-${t}` });
      void this.opts.ask({ tool: "Bash", kind: "shell", title: "要运行命令", detail: "make build", canAllowForSession: true }).then((o) => this.log(`ask ${this.tool} ${o.decision}`));
      await new Promise((r) => setTimeout(r, 30));
      this.emit({ k: "fatal", reason: "假驱动崩溃了，日志在 /Users/someone/secret/crash.log" });
      return;
    }
    if (text.includes("卡住")) return;
    let reply = `收到：${text}`;
    if (text.includes("批准")) {
      const o = await this.opts.ask({ tool: "Bash", kind: "shell", title: "要运行命令", detail: "echo 批准", canAllowForSession: true });
      this.log(`ask ${this.tool} ${o.decision}`);
      if (this.closed || this.aborted.has(t)) return;
      if (o.decision !== "allow" && o.decision !== "allowSession") reply = "被拒绝了";
    }
    if (this.closed || this.aborted.has(t)) return;
    this.emit({ k: "text", text: reply });
    this.running = null;
    this.emit({ k: "turnEnd", outcome: "done" });
  }

  async interrupt(): Promise<void> {
    this.log(`interrupt ${this.tool}`);
    const t = this.running;
    if (t === null) return;
    this.aborted.add(t);
    this.running = null;
    this.emit({ k: "turnEnd", outcome: "aborted" });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.log(`close ${this.tool}`);
  }
}

/** 两家的假驱动；log 每个动作一行 */
export function fakeDrivers(log: (line: string) => void = () => {}): Record<Tool, AgentDriver> {
  const make = (tool: Tool): AgentDriver => ({
    tool,
    open: (opts) => {
      log(`open ${tool} ${opts.mode} ${opts.resumeId ?? "-"}`);
      // 第三版的选项只在带了的时候多记一行，老测试的日志不变
      if (opts.fork || opts.model || opts.effort) log(`opts ${tool} fork=${opts.fork ? 1 : 0} model=${opts.model ?? "-"} effort=${opts.effort ?? "-"}`);
      return new FakeAgent(tool, opts, log);
    },
  });
  return { claude: make("claude"), codex: make("codex") };
}

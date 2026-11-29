// 测试用的假 ACP agent 子进程：标准输入输出上说 ACP。initialize 回协议版本 1；
// session/new 时顺手试着让客户端读文件（应该被拒），把结果放进 sessionId；session/prompt 往 stderr 写一句后退出
import { agent, ndJsonStream } from "@agentclientprotocol/sdk";

const stdin = new ReadableStream<Uint8Array>({
  async start(c) {
    for await (const chunk of Bun.stdin.stream()) c.enqueue(chunk);
    c.close();
  },
});
const stdout = new WritableStream<Uint8Array>({
  write(chunk) {
    process.stdout.write(chunk);
  },
});
agent()
  .onRequest("initialize", () => ({ protocolVersion: 1 }))
  .onRequest("session/new", async (cx) => {
    let r = "ok";
    try {
      await cx.client.request("fs/read_text_file", { sessionId: "x", path: "/etc/hosts" });
    } catch (e: any) {
      r = "rejected:" + e?.code;
    }
    return { sessionId: r };
  })
  .onRequest("session/prompt", () => {
    process.stderr.write("Authentication required\n");
    setTimeout(() => process.exit(3), 20);
    return new Promise(() => {});
  })
  .connect(ndJsonStream(stdout, stdin));

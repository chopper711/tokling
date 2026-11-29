// 测试用：在子进程里起一个真实的小助手。目录、端口由测试通过环境变量给（TOKENPET_HOME 等），
// 所有服务关掉不取数，遥控和配对的确认框换成自动"允许"，不弹框。
// TOKENPET_FAKE_AGENTS=1 时换成假驱动（不起真的 claude / codex），动作记到 $TOKENPET_HOME/fake-agents.log
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, loadConfig } from "../../src/config";
import { Helper } from "../../src/server";
import { PROVIDER_IDS } from "../../src/snapshot";
import { fakeDrivers } from "./fake-agents";

const cfg = loadConfig();
for (const id of PROVIDER_IDS) cfg.enabled[id] = false;
const fake = process.env.TOKENPET_FAKE_AGENTS === "1";
const log = (line: string) => appendFileSync(join(DATA_DIR, "fake-agents.log"), line + "\n");
new Helper(cfg, {
  confirmControl: async () => "allow",
  // 手机配对的确认框也换掉，不弹真对话框
  confirmPair: async () => "allow",
  ...(fake ? { drivers: fakeDrivers(log), bins: () => ({ installed: true, version: "0.0.0-fake" }) } : {}),
}).start();

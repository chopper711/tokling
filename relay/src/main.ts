// 中转服务入口。环境变量：RELAY_PORT（默认 8787）、RELAY_HOST（默认 127.0.0.1，前面由 Caddy 管 HTTPS）、RELAY_DATA（编号表目录）
import { join } from "node:path";
import { serve } from "./relay";

const port = Number(process.env.RELAY_PORT ?? 8787);
const hostname = process.env.RELAY_HOST ?? "127.0.0.1";
const dataDir = process.env.RELAY_DATA ?? join(process.cwd(), "data");

const { server } = serve({ port, hostname, storePath: join(dataDir, "hosts.json") });
console.log(`Tokling 中转已启动：http://${hostname}:${server.port}`);

const stop = () => {
  server.stop(true);
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

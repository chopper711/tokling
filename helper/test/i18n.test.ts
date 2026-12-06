// 多语言：tr / 请求语言 / 每台手机记下的语言 / 英文路径
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDriver, AgentEvent, AgentHandle } from "../src/control/agent";
import { Approvals } from "../src/control/approvals";
import { activityText, Chats, settledActivity } from "../src/control/chats";
import { describeTool } from "../src/control/describe";
import { clientName, openOnPc } from "../src/control/pc-log";
import { deviceLang, recentLang } from "../src/devices";
import { currentLang, detached, localized, osLang, parseLang, relabel, requestLang, setChosenLang, setFallbackLang, systemLang, tr, withLang } from "../src/i18n";
import { LEVEL_TEXT } from "../src/status";
import { SERVICE_INFO, toolInstall } from "../src/services";

describe("语言解析", () => {
  test("Accept-Language：zh 开头（简繁）是中文，其他是英文，没带是 null", () => {
    expect(parseLang("zh-Hans-CN,zh;q=0.9")).toBe("zh");
    expect(parseLang("zh-TW")).toBe("zh");
    expect(parseLang("ZH")).toBe("zh");
    expect(parseLang("en-US,en;q=0.9")).toBe("en");
    expect(parseLang("ja-JP")).toBe("en");
    expect(parseLang("")).toBeNull();
    expect(parseLang(null)).toBeNull();
    expect(parseLang("*")).toBeNull();
  });

  test("请求没带 Accept-Language 当中文（老版本 App）", () => {
    expect(requestLang(new Request("http://x/"))).toBe("zh");
    expect(requestLang(new Request("http://x/", { headers: { "accept-language": "en" } }))).toBe("en");
  });

  test("TOKENPET_LANG 能指定系统语言", () => {
    const old = process.env.TOKENPET_LANG;
    process.env.TOKENPET_LANG = "en";
    expect(systemLang()).toBe("en");
    process.env.TOKENPET_LANG = old;
    expect(systemLang()).toBe("zh");
  });

  test("osLang 只看系统语言，不受面板上手动选的影响", () => {
    const old = process.env.TOKENPET_LANG;
    process.env.TOKENPET_LANG = "en";
    setChosenLang("zh");
    expect(osLang()).toBe("en");
    setChosenLang(null);
    process.env.TOKENPET_LANG = old;
    expect(osLang()).toBe("zh");
  });

  test("面板上手动选的语言盖过系统语言，选回跟随系统就恢复", () => {
    const old = process.env.TOKENPET_LANG;
    delete process.env.TOKENPET_LANG;
    try {
      setChosenLang("en");
      expect(systemLang()).toBe("en");
      setChosenLang("zh");
      expect(systemLang()).toBe("zh");
    } finally {
      setChosenLang(null);
      process.env.TOKENPET_LANG = old;
    }
  });
});

describe("tr / withLang", () => {
  test("withLang 里按指定语言；跨定时器、Promise 都还在", async () => {
    expect(tr("中", "en")).toBe("中");
    await withLang("en", async () => {
      expect(tr("中", "en")).toBe("en");
      await new Promise((r) => setTimeout(r, 5));
      expect(currentLang()).toBe("en");
      // detached 跳出请求的语言，落到兜底
      expect(detached(() => currentLang())).toBe("zh");
    });
  });

  test("没有当前语言时用兜底（Helper 设成最近用过的手机的语言）", () => {
    setFallbackLang(() => "en");
    try {
      expect(tr("中", "en")).toBe("en");
      expect(withLang("zh", () => tr("中", "en"))).toBe("中");
    } finally {
      setFallbackLang(() => systemLang());
    }
  });

  test("localized 的表按读的时候的语言出", () => {
    const m = localized({ a: ["甲", "A"] });
    expect(m.a).toBe("甲");
    expect(withLang("en", () => m.a)).toBe("A");
    expect(withLang("en", () => LEVEL_TEXT.ok)).toBe("Operational");
    expect(LEVEL_TEXT.ok).toBe("正常");
  });
});

describe("每台手机的语言", () => {
  const devs = [
    { id: "a", name: "A", pairedAt: "2026-11-01T00:00:00Z", lastSeenAt: "2026-11-20T00:00:00Z", lang: "en" as const },
    { id: "b", name: "B", pairedAt: "2026-11-01T00:00:00Z", lastSeenAt: "2026-11-25T00:00:00Z", lang: "zh" as const },
    { id: "c", name: "C", pairedAt: "2026-11-27T00:00:00Z" },
  ];
  test("记过的用记下的，没记过用系统语言", () => {
    expect(deviceLang(devs, "a")).toBe("en");
    expect(deviceLang(devs, "b")).toBe("zh");
    expect(deviceLang(devs, "c")).toBe(systemLang());
    expect(deviceLang(devs, "nope")).toBe(systemLang());
  });
  test("广播用最近在用、记过语言的那台", () => {
    expect(recentLang(devs)).toBe("zh");
    expect(recentLang([devs[0]!, devs[2]!])).toBe("en");
    expect(recentLang([devs[2]!])).toBeNull();
  });
});

describe("英文文案", () => {
  test("批准说明", () => {
    const d = withLang("en", () => describeTool("Bash", { command: "ls -la" }));
    expect(d.title).toBe("Wants to run a command");
    expect(describeTool("Bash", { command: "ls" }).title).toBe("要运行命令");
    const p = withLang("en", () => describeTool("apply_patch", { command: "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch" }));
    expect(p.title).toBe("Wants to edit files");
    expect(p.detail.split("\n")[0]).toBe("Add a.txt");
  });

  test("工具调用那一行：进行时 → 过去式，两种语言都能收尾", () => {
    expect(withLang("en", () => activityText("read", "src/a.ts", "running"))).toBe("Reading src/a.ts");
    expect(withLang("en", () => activityText("shell", "npm test", "ok"))).toBe("Ran npm test");
    expect(withLang("en", () => activityText("agent", "", "running"))).toBe("Using a subtask");
    expect(withLang("en", () => activityText("shell", "rm x", "denied"))).toBe("Denied: rm x");
    expect(settledActivity("Reading src/a.ts")).toBe("Read src/a.ts");
    expect(settledActivity("Looking up example.com")).toBe("Looked up example.com");
    expect(settledActivity("Using Task")).toBe("Used Task");
    expect(settledActivity("正在读 src/a.ts")).toBe("读了 src/a.ts");
  });

  test("电脑上开着这个对话", () => {
    expect(withLang("en", () => openOnPc(clientName("codex", "terminal")))).toBe("Codex in Terminal has this chat open");
    expect(openOnPc(clientName("codex", "terminal"))).toBe("电脑上终端里的 Codex 正开着这个对话");
  });

  test("额度窗口名：两种语言互认", () => {
    expect(withLang("en", () => relabel("5 小时"))).toBe("5-hour");
    expect(withLang("en", () => relabel("Opus 本周"))).toBe("Opus weekly");
    expect(withLang("en", () => relabel("Gemini Pro 5 小时"))).toBe("Gemini Pro 5-hour");
    expect(relabel("Weekly")).toBe("本周");
    expect(relabel("3-day")).toBe("3 天");
    expect(relabel("primary")).toBe("primary");
  });

  test("服务说明按读的时候的语言（getter）", () => {
    expect(SERVICE_INFO.codex!.fix).toBe("在终端里登录 Codex");
    expect(withLang("en", () => SERVICE_INFO.codex!.fix)).toBe("Sign In to Codex in Terminal");
    const t = withLang("en", () => toolInstall());
    expect(t.codex.cmd).toBe("npm install -g @openai/codex");
    expect(t.codex.after).toBe("then run codex login");
  });
});

// ───── 对话里后来补的说明按发起对话的手机的语言 ─────

class Handle implements AgentHandle {
  constructor(public opts: Parameters<AgentDriver["open"]>[0]) {}
  send() {}
  async interrupt() {}
  close() {}
  ev(e: AgentEvent) {
    this.opts.onEvent(e);
  }
}

describe("对话：按发起对话的手机的语言写说明", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  test("驱动事件不在请求里，也按 langOf 查到的语言写“已停止”“出错了”", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tp-i18n-chats-"));
    dirs.push(dir);
    const opens: Handle[] = [];
    const driver: AgentDriver = {
      open(opts) {
        const h = new Handle(opts);
        opens.push(h);
        return h;
      },
    };
    const langs: Record<string, "zh" | "en"> = { phoneEn: "en", phoneZh: "zh" };
    const chats = new Chats({ drivers: { claude: driver }, approvals: new Approvals(), dir, emit: () => {}, langOf: (id) => langs[id] ?? "zh" });
    const project = { id: "p", name: "demo", path: "/tmp/demo", tools: ["claude" as const] };

    // 在中文请求里发起，但发起的是英文手机：后来的事件按英文
    const p1 = withLang("zh", () => chats.start({ tool: "claude", project, mode: "ask", text: "hi", clientMsgId: "m1", deviceId: "phoneEn" }));
    opens[0]!.ev({ k: "session", id: "s1" });
    await p1;
    detached(() => opens[0]!.ev({ k: "turnEnd", outcome: "aborted" }));
    detached(() => opens[0]!.ev({ k: "turnEnd", outcome: "failed", reason: "boom" }));
    const en = chats.items("claude:s1").items.filter((i) => i.role === "system").map((i) => i.text);
    expect(en).toEqual(["Stopped", "Error: boom"]);

    const p2 = chats.start({ tool: "claude", project, mode: "ask", text: "你好", clientMsgId: "m2", deviceId: "phoneZh" });
    opens[1]!.ev({ k: "session", id: "s2" });
    await p2;
    withLang("en", () => opens[1]!.ev({ k: "turnEnd", outcome: "aborted" }));
    expect(chats.items("claude:s2").items.filter((i) => i.role === "system").map((i) => i.text)).toEqual(["已停止"]);

    // 电脑上关掉遥控：每个对话按自己的手机的语言记
    langs.phoneEn = "en";
    chats.send("claude:s1", "again", "m3");
    chats.shutdown(() => tr("电脑上关掉了遥控", "Remote Control was turned off on your computer"));
    const last = chats.items("claude:s1").items.filter((i) => i.role === "system").map((i) => i.text);
    expect(last).toContain("Remote Control was turned off on your computer");
  });
});

// ───── 真实小助手：回复按请求语言，手机的语言记进配置 ─────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const p = s.port!;
  s.stop(true);
  return p;
}

describe("小助手：回复按请求语言，记下每台手机的语言", () => {
  let root = "";
  let home = "";
  let base = "";
  let child: ReturnType<typeof Bun.spawn> | null = null;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "tp-i18n-"));
    home = join(root, "tokenpet");
    const user = join(root, "user");
    for (const d of [home, join(root, "claude"), user]) mkdirSync(d, { recursive: true });
    writeFileSync(join(home, "config.json"), JSON.stringify({ hostId: "h1", hostName: "测试电脑", devices: [] }));
    const port = freePort();
    base = `http://127.0.0.1:${port}`;
    const env: Record<string, string | undefined> = {
      ...process.env,
      TOKENPET_HOME: home,
      TOKENPET_PORT: String(port),
      TOKENPET_LANG: "zh",
      CLAUDE_CONFIG_DIR: join(root, "claude"),
      HOME: user,
      CODEX_HOME: join(user, ".codex"),
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      http_proxy: "http://127.0.0.1:9",
      https_proxy: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      TOKENPET_FAKE_AGENTS: "1",
    };
    delete env.TOKENPET_UPDATE_URL;
    child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "control-server.ts")], { cwd: join(import.meta.dir, ".."), env, stdout: "ignore", stderr: "ignore" });
    const until = Date.now() + 15_000;
    for (;;) {
      try {
        if ((await fetch(`${base}/v1/hello`)).ok) break;
      } catch {}
      if (Date.now() > until) throw new Error("小助手没起来");
      await sleep(50);
    }
  });

  afterAll(async () => {
    child?.kill("SIGTERM");
    const done = await Promise.race([child?.exited.then(() => true), sleep(3000).then(() => false)]);
    if (!done) child?.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  });

  const devices = () => JSON.parse(readFileSync(join(home, "config.json"), "utf8")).devices as { name: string; lang?: string; token: string }[];

  test("没配对的请求：按请求语言回，没带当中文", async () => {
    const zh = (await (await fetch(`${base}/v1/snapshot`)).json()) as any;
    expect(zh.error).toBe("未配对");
    const en = (await (await fetch(`${base}/v1/snapshot`, { headers: { "accept-language": "en-US,en;q=0.9" } })).json()) as any;
    expect(en.error).toBe("Not paired");
  });

  test("配对时带的语言记下来；之后带别的语言就更新，不带不动", async () => {
    const r = await fetch(`${base}/v1/pair/request`, {
      method: "POST",
      headers: { "content-type": "application/json", "accept-language": "en" },
      body: JSON.stringify({ deviceName: "英文手机", installId: "i-en" }),
    });
    const { id } = (await r.json()) as any;
    let token = "";
    for (let i = 0; i < 80 && !token; i++) {
      const s = (await (await fetch(`${base}/v1/pair/request/${id}`)).json()) as any;
      if (s.status === "allow") token = s.token;
      else await sleep(25);
    }
    expect(token).toBeTruthy();
    expect(devices().find((d) => d.name === "英文手机")?.lang).toBe("en");

    const auth = { authorization: `Bearer ${token}` };
    // 不带语言：回中文（老版本 App 的行为），但记下的语言不动
    const zh = (await (await fetch(`${base}/v1/sessions/nope`, { headers: auth })).json()) as any;
    expect(zh.error).toBe("没有这个会话");
    expect(devices().find((d) => d.name === "英文手机")?.lang).toBe("en");
    // 带中文：回中文，记下的改成中文
    await fetch(`${base}/v1/sessions/nope`, { headers: { ...auth, "accept-language": "zh-Hans" } });
    expect(devices().find((d) => d.name === "英文手机")?.lang).toBe("zh");
    // 带英文：回英文
    const en = (await (await fetch(`${base}/v1/sessions/nope`, { headers: { ...auth, "accept-language": "en" } })).json()) as any;
    expect(en.error).toBe("No such session");
    expect(devices().find((d) => d.name === "英文手机")?.lang).toBe("en");
  });

  test("面板：页面带两种语言的文案，接口按 Accept-Language 出", async () => {
    const html = await (await fetch(`${base}/ui`)).text();
    expect(html).toContain('"en":{"TOOL_INSTALL"');
    expect(html).toContain("then run codex login");
    expect(html).toContain("装完运行 codex login");
    const st = (await (await fetch(`${base}/local/state`, { headers: { "accept-language": "en" } })).json()) as any;
    const zh = (await (await fetch(`${base}/local/state`, { headers: { "accept-language": "zh-CN" } })).json()) as any;
    const err = (await (await fetch(`${base}/local/service`, { method: "POST", headers: { "accept-language": "en", "content-type": "application/json" }, body: "{}" })).json()) as any;
    expect(err.error).toBe("No such service");
    expect(st.hostName).toBe(zh.hostName);
    expect(st.services.find((x: any) => x.id === "kimi").name).toBe("Kimi Open Platform");
    expect(zh.services.find((x: any) => x.id === "kimi").name).toBe("Kimi 开放平台");
  });
});

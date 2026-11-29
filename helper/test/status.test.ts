import { describe, expect, test } from "bun:test";
import { parseGoogle, parseStatuspage, TARGETS } from "../src/status";

const claude = TARGETS.find((t) => t.id === "claude")! as any;
const codex = TARGETS.find((t) => t.id === "codex")! as any;
const google = TARGETS.find((t) => t.id === "antigravity")! as any;

describe("服务状态解析", () => {
  test("Statuspage：只看关心的组件，最坏的决定等级", () => {
    const s = parseStatuspage(claude, {
      components: [
        { name: "claude.ai", status: "degraded_performance" },
        { name: "Claude Code", status: "operational" },
        { name: "Claude for Government", status: "major_outage" },
      ],
      incidents: [],
    });
    expect(s.level).toBe("minor");
    expect(s.components.map((c) => c.name)).toEqual(["claude.ai", "Claude Code"]);
    expect(s.summary).toContain("claude.ai变慢");
  });

  test("Statuspage：已解决的事件不算，相关事件按影响定级", () => {
    const s = parseStatuspage(codex, {
      components: [{ name: "Codex in ChatGPT Desktop", status: "operational" }],
      incidents: [
        { name: "Codex Cloud elevated errors", impact: "major", status: "identified", updated_at: "2026-11-25T12:00:00Z", incident_updates: [{ body: "working on it" }] },
        { name: "Sora video slow", impact: "critical", status: "investigating", updated_at: "2026-11-25T12:00:00Z" },
        { name: "Codex old", impact: "critical", status: "resolved", updated_at: "2026-11-25T12:00:00Z" },
      ],
    });
    expect(s.level).toBe("minor"); // 组件都正常，事件只算"部分变慢或报错"
    expect(s.incidents).toHaveLength(1);
    expect(s.incidents[0].update).toBe("working on it");
  });

  test("Google：只看没结束、影响 Gemini 的事件", () => {
    const s = parseGoogle(google, [
      { end: null, severity: "high", affected_products: [{ title: "Gemini" }], external_desc: "**Summary:**\nGemini errors", modified: "x" },
      { end: null, severity: "high", affected_products: [{ title: "Gmail" }], external_desc: "Gmail down" },
      { end: "2026-01-01", severity: "high", affected_products: [{ title: "Gemini" }], external_desc: "old" },
    ]);
    expect(s.level).toBe("major");
    expect(s.incidents[0].name).toBe("Gemini errors");
  });

  test("全部正常", () => {
    const s = parseStatuspage(claude, { components: [{ name: "Claude Code", status: "operational" }], incidents: [] });
    expect(s.level).toBe("ok");
    expect(s.summary).toBe("正常");
  });
});

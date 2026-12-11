import {
  agentAccessLabel,
  canCreateWriteAgent,
  canManageAllAgents,
  formatLastUsed,
  mcpEndpointUrl,
} from "@/lib/agents";

describe("lib/agents", () => {
  it("builds the /mcp URL without double slashes", () => {
    expect(mcpEndpointUrl("https://keeper-api-edge-stage.cookpool.workers.dev")).toBe(
      "https://keeper-api-edge-stage.cookpool.workers.dev/mcp",
    );
    expect(mcpEndpointUrl("https://api.example.com///")).toBe("https://api.example.com/mcp");
  });

  it("formats access labels and role capabilities", () => {
    expect(agentAccessLabel("read")).toBe("Read");
    expect(agentAccessLabel("write")).toBe("Can edit");
    expect(canCreateWriteAgent("owner")).toBe(true);
    expect(canCreateWriteAgent("admin")).toBe(true);
    expect(canCreateWriteAgent("builder")).toBe(true);
    expect(canCreateWriteAgent("viewer")).toBe(false);
    expect(canManageAllAgents("owner")).toBe(true);
    expect(canManageAllAgents("admin")).toBe(true);
    expect(canManageAllAgents("builder")).toBe(false);
    expect(canManageAllAgents("viewer")).toBe(false);
  });

  it("formats lastUsedAt relative to now", () => {
    const now = new Date("2026-12-11T12:00:00.000Z");
    expect(formatLastUsed(null, now)).toBe("Never");
    expect(formatLastUsed("2026-12-11T11:59:30.000Z", now)).toBe("Just now");
    expect(formatLastUsed("2026-12-11T11:45:00.000Z", now)).toBe("15m ago");
    expect(formatLastUsed("2026-12-11T09:30:00.000Z", now)).toBe("2h ago");
    expect(formatLastUsed("2026-12-08T12:00:00.000Z", now)).toBe("3d ago");
  });
});

import { COVER_PRESETS } from "@saas/contracts/pages";
import { COVER_PRESET_SPECS, parseCover, presetCoverValue } from "@/lib/covers";

describe("lib/covers", () => {
  it("defines light and dark gradients for all six contract presets", () => {
    expect(COVER_PRESET_SPECS.map((s) => s.id)).toEqual([...COVER_PRESETS]);
    for (const spec of COVER_PRESET_SPECS) {
      expect(spec.light).toContain("linear-gradient");
      expect(spec.dark).toContain("linear-gradient");
    }
  });

  it("parses preset covers, file covers, null, and rejects unknown values", () => {
    const preset = parseCover(presetCoverValue("sky"));
    expect(preset.kind).toBe("preset");
    if (preset.kind === "preset") {
      expect(preset.preset).toBe("sky");
    }

    const fileId = "file_0123456789abcdef0123456789abcdef";
    expect(parseCover(fileId)).toEqual({ kind: "file", fileId });

    expect(parseCover(null)).toEqual({ kind: "none" });
    expect(parseCover("")).toEqual({ kind: "none" });
    expect(parseCover("preset:unknown")).toEqual({ kind: "none" });
    expect(parseCover("https://evil.example/a.png")).toEqual({ kind: "none" });
  });
});

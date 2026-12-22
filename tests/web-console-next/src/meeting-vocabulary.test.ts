import { followLabel, languageName, languageOptions, termsFromText, termsProblem } from "@web-console-next/lib/meetings/vocabulary";

// KV-3: the language menus and the vocabulary boxes.

describe("languages", () => {
  it("are named and sorted by name", () => {
    const options = languageOptions();
    expect(options.find((o) => o.value === "es")?.label).toBe("Spanish");
    expect(options.map((o) => o.label)).toEqual([...options.map((o) => o.label)].sort((a, b) => a.localeCompare(b)));
    expect(languageName("es", "es")).toBe("Español");
  });

  it("a meeting without one says what it follows", () => {
    expect(followLabel("es")).toBe("Spanish (your default)");
    expect(followLabel(null)).toBe("Detect language");
    expect(followLabel(undefined)).toBe("Detect language");
  });
});

describe("terms", () => {
  it("are the lines of the box, without blanks and repeats", () => {
    expect(termsFromText(" Orunbase \n\nZyntriq\nzyntriq\nAna  Ruiz")).toEqual(["Orunbase", "Zyntriq", "Ana Ruiz"]);
  });

  it("say what is wrong before they are sent", () => {
    expect(termsProblem(["Keeper"], 1)).toBeNull();
    expect(termsProblem(["a", "b"], 1)).toBe("That's 2 terms. Keep it to 1.");
    expect(termsProblem(["x".repeat(61)], 5)).toContain("too long");
  });
});

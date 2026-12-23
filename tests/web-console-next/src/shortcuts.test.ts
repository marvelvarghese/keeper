import { shortcutFor, shortcutHint } from "@web-console-next/lib/shortcuts";

const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("shortcutFor", () => {
  it("opens search on cmd-K or ctrl-K", () => {
    expect(shortcutFor(key("k", { metaKey: true }))).toBe("search");
    expect(shortcutFor(key("K", { ctrlKey: true }))).toBe("search");
  });
  it("toggles the sidebar on cmd-\\", () => {
    expect(shortcutFor(key("\\", { metaKey: true }))).toBe("sidebar");
  });
  it("opens the chat on cmd-J (KH-3)", () => {
    expect(shortcutFor(key("j", { metaKey: true }))).toBe("chat");
  });
  it("opens settings on cmd-,", () => {
    expect(shortcutFor(key(",", { metaKey: true }))).toBe("settings");
  });
  it("leaves plain typing and other chords alone", () => {
    expect(shortcutFor(key("k"))).toBeNull();
    expect(shortcutFor(key("k", { metaKey: true, shiftKey: true }))).toBeNull();
    expect(shortcutFor(key("k", { ctrlKey: true, altKey: true }))).toBeNull();
    expect(shortcutFor(key("u", { metaKey: true }))).toBeNull();
  });
});

describe("shortcutHint", () => {
  it("is written for the machine", () => {
    expect(shortcutHint("K", true)).toBe("⌘K");
    expect(shortcutHint("K", false)).toBe("Ctrl+K");
  });
});

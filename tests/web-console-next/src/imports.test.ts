import { unzipSync, strToU8 } from "fflate";
import {
  FolderTooLargeError,
  importProgress,
  importStatusLabel,
  isActiveImport,
  isImportableFile,
  problemCount,
  zipFolder,
} from "@web-console-next/lib/imports";

describe("Settings → Import (KR-5)", () => {
  it("zips a picked folder with its paths, keeping Markdown and images only", () => {
    const zip = zipFolder([
      { path: "Notes/a.md", bytes: strToU8("# A") },
      { path: "Notes/img/p.png", bytes: new Uint8Array([0x89, 0x50]) },
      { path: "Notes/.obsidian/config.json", bytes: strToU8("{}") },
      { path: "Notes/.DS_Store", bytes: strToU8("x") },
      { path: "Notes/report.pdf", bytes: strToU8("%PDF") },
    ]);
    expect(Object.keys(unzipSync(zip)).sort()).toEqual(["Notes/a.md", "Notes/img/p.png"]);
  });

  it("refuses a folder larger than an upload may be", () => {
    const big = new Uint8Array(60 * 1024 * 1024);
    expect(() => zipFolder([{ path: "a.png", bytes: big }, { path: "b.png", bytes: big }])).toThrow(FolderTooLargeError);
  });

  it("says where a job is", () => {
    expect(importStatusLabel({ state: "queued", total: 0, done: 0 })).toBe("Waiting to start");
    expect(importStatusLabel({ state: "running", total: 0, done: 0 })).toBe("Reading the zip…");
    expect(importStatusLabel({ state: "running", total: 50, done: 37 })).toBe("37 of 50");
    expect(importStatusLabel({ state: "done", total: 50, done: 50 })).toBe("Done");
    expect(importProgress({ state: "running", total: 50, done: 37 })).toBeCloseTo(0.74);
    expect(importProgress({ state: "running", total: 0, done: 0 })).toBe(0);
    expect(isActiveImport({ state: "running" })).toBe(true);
    expect(isActiveImport({ state: "failed" })).toBe(false);
    expect(problemCount(1)).toBe("1 problem");
    expect(problemCount(3)).toBe("3 problems");
    expect(isImportableFile("x/Y.MD")).toBe(true);
  });
});

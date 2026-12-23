import type { PublicChatPrompt } from "@saas/contracts/chat";
import { copyOf, draftProblem, mayChange, promptFailure, promptGroups, promptScope } from "@web-console-next/lib/chat/prompts";

const prompt = (kind: PublicChatPrompt["kind"], more: Partial<PublicChatPrompt> = {}): PublicChatPrompt => ({ id: kind, name: "Summarize", text: "Do", scope: "page", kind, ...more });
const PAGE = "pg_" + "a".repeat(32);

it("a prompt about the page asks over the one on screen, or everything where there is none", () => {
  expect(promptScope(prompt("own"), PAGE)).toEqual({ kind: "page", pageId: PAGE });
  expect(promptScope(prompt("own"), null)).toEqual({ kind: "all" });
  expect(promptScope(prompt("own", { scope: "all" }), PAGE)).toEqual({ kind: "all" });
});

it("groups them, the member's own first, and leaves out the empty groups", () => {
  expect(promptGroups([prompt("builtin"), prompt("own")]).map((g) => g.label)).toEqual(["Yours", "Built in"]);
  expect(promptGroups([])).toEqual([]);
});

it("a member changes their own, an admin the workspace's too, and anyone copies any", () => {
  expect((["own", "workspace", "builtin"] as const).map((kind) => [mayChange(prompt(kind), false), mayChange(prompt(kind), true)])).toEqual([[true, true], [false, true], [false, false]]);
  expect(copyOf(prompt("workspace"))).toEqual({ name: "Summarize (copy)", text: "Do", scope: "page", shared: false });
  expect(copyOf(prompt("own", { name: "x".repeat(80) })).name).toHaveLength(80);
});

it("says what is missing and why it was not saved", () => {
  const draft = { name: "a", text: "b", scope: "all" as const, shared: false };
  expect(draftProblem(draft)).toBeNull();
  expect([draftProblem({ ...draft, name: " " })?.field, draftProblem({ ...draft, text: "" })?.field, draftProblem({ ...draft, text: "x".repeat(8_001) })?.field]).toEqual(["name", "text", "text"]);
  expect(promptFailure({ code: "prompt_limit_reached" }, "save")).toMatch(/50/);
  expect(new Set([promptFailure({ code: "forbidden" }, "save"), promptFailure(null, "save"), promptFailure(null, "delete")]).size).toBe(3);
});

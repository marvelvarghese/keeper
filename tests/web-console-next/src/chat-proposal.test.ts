import type { ChatProposalChange, ChatProposalPart } from "@saas/contracts/chat";
import { toolsOf } from "@web-console-next/lib/chat/chat";
import { proposalReaders, proposalTarget, proposalTitle, proposalTrouble, proposalsOf } from "@web-console-next/lib/chat/proposal";

const part = (change: Partial<ChatProposalChange> & { kind: ChatProposalChange["kind"] }, state: ChatProposalPart["state"] = "open") => ({ type: "proposal", id: "1", state, change }) as unknown as ChatProposalPart;

it("says what it would do, and leads to what it is about, never to a page that is not there yet", () => {
  const append = part({ kind: "append", pageId: "pg_1", title: "Plan" });
  expect([proposalTitle(append), proposalTarget(append)]).toEqual(["Add to the end of", { pageId: "pg_1", title: "Plan" }]);
  const under = { kind: "create_page", pageId: "pg_new", title: "New", parentId: "pg_1", parentTitle: "Plan", teamspaceId: null } as const;
  expect([proposalTitle(part(under)), proposalTarget(part(under))]).toEqual(["New page in", { pageId: "pg_1", title: "Plan" }]);
  expect([proposalTitle(part(under, "applied")), proposalTarget(part(under, "applied"))]).toEqual(["New page", { pageId: "pg_new", title: "New" }]);
  const top = { ...under, parentId: null, parentTitle: null };
  expect(proposalTitle(part(top))).toMatch(/everyone in it can open/);
  expect(proposalTarget(part(top))).toBeNull();
  expect(proposalTitle(part({ ...top, teamspaceId: "prj_1" }), "Sales")).toBe("New page at the top of Sales");
  expect(proposalReaders(append)).toBeNull();
  expect(proposalReaders(part({ ...append.change, openTo: { public: true, guests: true } }))).toMatch(/public link/);
  expect(proposalReaders(part({ ...append.change, openTo: { public: false, guests: true } }))).toMatch(/Guests/);
  const rows = (kind: "add_rows" | "update_rows", n: number) => proposalTitle(part({ kind, databaseId: "pg_d", title: "Tasks", rows: Array(n).fill({}) } as never));
  expect([rows("add_rows", 1), rows("add_rows", 3), rows("update_rows", 1), rows("update_rows", 2)]).toEqual(["Add a row to", "Add 3 rows to", "Change a row of", "Change 2 rows of"]);
});

it("says why nothing was written", () => {
  expect(proposalTrouble("apply", "done")).toBeNull();
  const said = (["apply", "undo"] as const).flatMap((what) => (["changed", "gone", null] as const).map((outcome) => proposalTrouble(what, outcome)));
  expect(new Set(said).size).toBe(6);
  expect(said.every(Boolean)).toBe(true);
});

it("a proposal that was made is not a place it looked in; one that was refused is", () => {
  const tool = (name: string, status: "done" | "failed" | "running") => ({ type: "tool" as const, id: name + status, name, label: "", status });
  const parts = [tool("read_page", "done"), tool("propose_append", "done"), tool("propose_append", "failed"), part({ kind: "append" })];
  expect(toolsOf(parts).map((t) => t.id)).toEqual(["read_pagedone", "propose_appendfailed"]);
  expect(proposalsOf(parts)).toHaveLength(1);
});

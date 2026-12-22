// KT-4: groups in the share dialog and in "add people", and the refusals' words.

import { addableGroups, groupErrorMessage } from "@web-console-next/lib/groups";
import { accessRows, groupRows, suggestGroups, type AccessLike, type ShareGroup } from "@web-console-next/lib/sharing";
import { teamspaceErrorMessage } from "@web-console-next/lib/teamspaces";

const DESIGN: ShareGroup = { groupId: "grp_1", name: "Design", memberCount: 1 };
const SALES: ShareGroup = { groupId: "grp_2", name: "Sales design", memberCount: 4 };
const access = (canShare: boolean, inherited = false): AccessLike => ({
  level: "full",
  canShare,
  restricted: null,
  entries: [
    { grantId: "grt_1", principal: { userId: "usr_1" }, role: "full", from: "pg_1", fromTitle: "Plan", inherited: false },
    { grantId: "grt_2", principal: { groupId: "grp_1" }, role: "edit", from: "pg_0", fromTitle: "", inherited },
  ],
});

describe("groups in the share dialog", () => {
  test("a group is a row of its own, after the workspace, with how many people it brings", () => {
    const rows = accessRows(access(true), "Acme", [{ userId: "usr_1", name: "Rae", email: null }], { groups: [DESIGN] });
    expect(rows.map((r) => [r.kind, r.label, r.detail])).toEqual([["workspace", "Everyone at Acme", null], ["group", "Design", "1 person"], ["member", "Rae", null]]);
    expect(rows[1]).toMatchObject({ value: "edit", principal: { groupId: "grp_1" }, menu: { kind: "change", remove: true, options: ["full", "edit", "comment", "view"] } });
  });
  test("an inherited one is changed where it is from; without the right to share there is no menu", () => {
    expect(groupRows(access(true, true), [DESIGN])[0]).toMatchObject({ from: "from Untitled", menu: { kind: "inherited", fromPageId: "pg_0" } });
    expect(groupRows(access(false), [DESIGN])[0]!.menu).toEqual({ kind: "none" });
  });
  test("a deleted group can only be removed; one the app has not read is not called deleted", () => {
    expect(groupRows(access(true), [])[0]).toMatchObject({ label: "A deleted group", detail: null, menu: { kind: "change", options: [], remove: true } });
    expect(groupRows(access(true), null)[0]).toMatchObject({ label: "A group" });
  });
  test("suggested by name, but not when on the page already", () => {
    expect(suggestGroups("des", [DESIGN, SALES], null)).toEqual([DESIGN, SALES]);
    expect(suggestGroups("des", [DESIGN, SALES], access(true))).toEqual([SALES]);
    // From above it can still be given another level here.
    expect(suggestGroups("des", [DESIGN], access(true, true))).toEqual([DESIGN]);
    expect(suggestGroups(" ", [DESIGN], null)).toEqual([]);
  });
});

test("adding a group to a teamspace", () => {
  const groups = [{ id: "grp_1", name: "Design", memberCount: 1 }, { id: "grp_2", name: "Sales design", memberCount: 4 }];
  expect(addableGroups("DESIGN", groups, new Set(["grp_1"]))).toEqual([{ subjectId: "grp_2", name: "Sales design", detail: "Group, 4 people" }]);
  expect(addableGroups("", groups, new Set())).toEqual([]);
});

test("refusals say what to do", () => {
  expect(groupErrorMessage({ status: 409, details: { reason: "name_taken" } }, "x")).toMatch(/name already/);
  expect(groupErrorMessage({ status: 409, details: { reason: "managed_by_scim" } }, "x")).toMatch(/identity provider/);
  expect(groupErrorMessage(new Error("offline"), "Couldn't save")).toBe("Couldn't save");
  expect(teamspaceErrorMessage({ status: 409, details: { reason: "through_group" } }, "x")).toMatch(/from a group/);
});

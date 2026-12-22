// KA-7: a form's questions in the app (lib/database-forms.ts).

import type { PublicProperty } from "@saas/contracts/databases";
import { askable, defaultForm, missingRequired, moveQuestion, previewForm, toAnswers, withAccess } from "@/lib/database-forms";

const prop = (id: string, name: string, type: PublicProperty["type"], config: PublicProperty["config"] = {}): PublicProperty => ({ id, name, type, config, databaseId: "pg_db", position: "a0" });
const STATUS = prop("p_s", "Status", "status", { options: [{ id: "o1", name: "New", color: "gray", group: "To-do" }] });
const DB = {
  title: "Requests",
  properties: [STATUS, prop("p_e", "Email", "email"), prop("p_o", "Owner", "person"), prop("p_r", "Project", "relation"), prop("p_c", "Made", "created_time"), prop("p_f", "Score", "formula"), prop("p_n", "Points", "number")],
};

test("askable: the name, then what a form can ask; people and relations for members only", () => {
  expect(askable(DB, "members").map((p) => p.name)).toEqual(["Name", "Status", "Email", "Owner", "Project", "Points"]);
  expect(askable(DB, "public").map((p) => p.name)).toEqual(["Name", "Status", "Email", "Points"]);
});

test("a new form asks the name (required) and the first properties", () => {
  const f = defaultForm(DB);
  expect(f.title).toBe("Requests");
  expect(f.access).toBe("members");
  expect(f.questions.map((q) => [q.propertyId, q.required])).toEqual([
    ["title", true],
    ["p_s", false],
    ["p_e", false],
    ["p_o", false],
    ["p_r", false],
  ]);
});

test("reordering, and going public drops what the public cannot be asked", () => {
  const f = defaultForm(DB);
  expect(moveQuestion(f.questions, 1, -1).map((q) => q.propertyId).slice(0, 2)).toEqual(["p_s", "title"]);
  expect(moveQuestion(f.questions, 0, -1)).toEqual(f.questions);
  expect(withAccess(f, "public", DB.properties).questions.map((q) => q.propertyId)).toEqual(["title", "p_s", "p_e"]);
});

test("the preview is what the public route answers", () => {
  const f = { ...defaultForm(DB), questions: [{ propertyId: "title", label: "", help: "", required: true }, { propertyId: "p_s", label: "Stage", help: "h", required: false }] };
  expect(previewForm(f, DB, "Form").questions).toEqual([
    { id: "title", label: "Name", help: "", required: true, type: "text" },
    { id: "p_s", label: "Stage", help: "h", required: false, type: "status", options: [{ id: "o1", name: "New" }] },
  ]);
});

test("answers are typed by question, blanks left out; missing required ones are named", () => {
  const form = {
    questions: [
      { id: "title", label: "", help: "", required: true, type: "text" as const },
      { id: "p_n", label: "", help: "", required: false, type: "number" as const },
      { id: "p_d", label: "", help: "", required: false, type: "date" as const },
      { id: "p_c", label: "", help: "", required: false, type: "checkbox" as const },
      { id: "p_m", label: "", help: "", required: true, type: "multi_select" as const },
      { id: "p_o", label: "", help: "", required: false, type: "person" as const },
    ],
  };
  expect(toAnswers(form, { title: " Hi ", p_n: "3", p_d: "2026-12-24", p_c: true, p_m: ["o1"], p_o: "usr_1" })).toEqual({
    title: " Hi ",
    p_n: 3,
    p_d: { start: "2026-12-24" },
    p_c: true,
    p_m: ["o1"],
    p_o: ["usr_1"],
  });
  expect(toAnswers(form, { title: "  ", p_n: "", p_c: false, p_m: [] })).toEqual({});
  expect(missingRequired(form, { title: "", p_m: [] })).toEqual(["title", "p_m"]);
});

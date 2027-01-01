import { QueryClient } from "@tanstack/query-core";
import type { PublicRow } from "@saas/contracts/databases";
import { patchRowLists, type RowPages } from "@web-console-next/lib/database-row";
import { onRowOrder, rowOrderWith, rowSteps, sayRowOrder } from "@web-console-next/lib/row-order";

describe("the rows a view shows, stepped through beside it (KL-2)", () => {
  afterEach(() => {
    sayRowOrder("a", null);
    sayRowOrder("b", null);
  });

  it("gives the row before and after, and says where it is", () => {
    expect(rowSteps(["x", "y", "z"], "y")).toEqual({ before: "x", after: "z", at: 2, of: 3 });
    expect(rowSteps(["x", "y", "z"], "x")).toEqual({ before: null, after: "y", at: 1, of: 3 });
    expect(rowSteps(["x"], "x")).toBeNull();
    expect(rowSteps(["x", "y"], "elsewhere")).toBeNull();
    expect(rowSteps(null, "x")).toBeNull();
  });

  it("finds the view that shows the row, and says nothing when nothing changed", () => {
    let told = 0;
    const stop = onRowOrder(() => told++);
    sayRowOrder("a", ["x", "y"]);
    sayRowOrder("b", ["p", "q"]);
    const order = rowOrderWith("q");
    expect(order).toEqual(["p", "q"]);
    sayRowOrder("b", ["p", "q"]);
    expect(rowOrderWith("q")).toBe(order);
    expect(told).toBe(2);
    sayRowOrder("b", null);
    expect(rowOrderWith("q")).toBeNull();
    sayRowOrder("b", null);
    expect(told).toBe(3);
    stop();
  });
});

describe("a row changed on its own page (KL-2)", () => {
  const ORG = "org_1";
  const row = (id: string, title: string) => ({ id, title, icon: null, values: {} }) as unknown as PublicRow;
  const list = (...rows: PublicRow[]): RowPages => ({ pages: [{ rows, nextCursor: null }], pageParams: [undefined] });
  const view = ["databases", ORG, "db", "rows", "view_1"];
  const own = ["databases", ORG, "db", "rows", "row", "b"];
  const filled = () => {
    const qc = new QueryClient();
    qc.setQueryData(view, list(row("a", "One"), row("b", "Two")));
    qc.setQueryData(own, list(row("b", "Two")));
    // The database itself is under the same key and has no rows.
    qc.setQueryData(["databases", ORG, "db"], { id: "db", views: [] });
    return qc;
  };
  const titles = (qc: QueryClient, key: readonly unknown[]) => qc.getQueryData<RowPages>(key)!.pages.flatMap((p) => p.rows.map((r) => r.title));

  it("has its new name in every list", () => {
    const qc = filled();
    patchRowLists(qc, ORG, "b", { title: "Second" });
    expect(titles(qc, view)).toEqual(["One", "Second"]);
    expect(titles(qc, own)).toEqual(["Second"]);
  });

  it("leaves the lists when it goes to the trash, and keeps its own page whole", () => {
    const qc = filled();
    patchRowLists(qc, ORG, "b", null);
    expect(titles(qc, view)).toEqual(["One"]);
    expect(titles(qc, own)).toEqual(["Two"]);
  });
});

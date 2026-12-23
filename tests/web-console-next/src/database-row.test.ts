import { QueryClient } from "@tanstack/query-core";
import type { PublicRow, QueryDatabaseResponse } from "@saas/contracts/databases";
import { readRow, relatedOf } from "@web-console-next/lib/database-row";

const lists = ["databases", "org", "db", "rows"];
const answer = (state: string): QueryDatabaseResponse => ({ rows: [{ id: "pg_1", state } as unknown as PublicRow], nextCursor: null });
const stateOf = (r: Awaited<ReturnType<typeof readRow>>) => (r.pages[0]!.rows[0] as unknown as { state?: string } | undefined)?.state;

test("a row is shown from a list that is here, and read from the server from then on", async () => {
  const qc = new QueryClient() as unknown as Parameters<typeof readRow>[0];
  qc.setQueryData([...lists, "view"], { pages: [answer("open")], pageParams: [undefined] });
  let asked = 0;
  const read = (server: QueryDatabaseResponse) => readRow(qc, lists, "pg_1", async () => ((asked += 1), server), "Cart");
  const first = await read(answer("merged"));
  expect([stateOf(first), asked]).toEqual(["open", 0]);
  qc.setQueryData([...lists, "row", "pg_1"], first);
  expect([stateOf(await read(answer("merged"))), asked]).toEqual(["merged", 1]);
  // Renamed a moment ago: not found by its old name, and still shown.
  expect(stateOf(await read({ rows: [], nextCursor: null }))).toBe("open");
});

test("what it links to keeps its name, from a list that is here and from the server", async () => {
  const qc = new QueryClient() as unknown as Parameters<typeof readRow>[0];
  const named = (title: string): QueryDatabaseResponse => ({ ...answer("open"), related: { pg_2: { id: "pg_2", title, icon: null } } });
  const name = (r: Awaited<ReturnType<typeof readRow>>) => relatedOf(r).get("pg_2")?.title;
  expect(name(await readRow(qc, lists, "pg_1", async () => named("Acme"), "Ada"))).toBe("Acme");
  qc.setQueryData([...lists, "view"], { pages: [{ rows: [], nextCursor: "n" }, named("Acme, from a view")], pageParams: [undefined, "n"] });
  expect(name(await readRow(qc, lists, "pg_1", async () => named("Acme"), "Ada"))).toBe("Acme, from a view");
  expect(relatedOf(undefined).size).toBe(0);
});

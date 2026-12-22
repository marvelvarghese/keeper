import { QueryClient } from "@tanstack/query-core";
import type { PublicRow, QueryDatabaseResponse } from "@saas/contracts/databases";
import { readRow } from "@web-console-next/lib/database-row";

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

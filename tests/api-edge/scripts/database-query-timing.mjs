#!/usr/bin/env node
// KD-4: on stage, create a database with 5,000 rows through the edge and time
// a two-condition query. Needs a signed-in bearer token; it is read from the
// environment and never printed.
//
//   KEEPER_API=https://<edge> KEEPER_ORG=org_… KEEPER_TOKEN=… \
//     node tests/api-edge/scripts/database-query-timing.mjs
//
// The database it creates is moved to the trash at the end.

const api = process.env.KEEPER_API;
const org = process.env.KEEPER_ORG;
const token = process.env.KEEPER_TOKEN;
if (!api || !org || !token) {
  console.error("Set KEEPER_API, KEEPER_ORG and KEEPER_TOKEN.");
  process.exit(2);
}
const ROWS = Number(process.env.ROWS ?? 5000);
const LIMIT_MS = 300;
const base = `${api.replace(/\/$/, "")}/v1/organizations/${org}`;

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "idempotency-key": crypto.randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json?.error?.code ?? ""}`);
  return json.data;
}

const db = await call("POST", "/pages", { title: `KD-4 timing ${new Date().toISOString()}`, kind: "database" });
const dbId = db.id;
const points = await call("POST", `/databases/${dbId}/properties`, { name: "Points", type: "number" });
const done = await call("POST", `/databases/${dbId}/properties`, { name: "Done", type: "checkbox" });

let made = 0;
const workers = 8;
await Promise.all(
  Array.from({ length: workers }, async (_, w) => {
    for (let i = w; i < ROWS; i += workers) {
      await call("POST", `/databases/${dbId}/rows`, {
        title: `Row ${i}`,
        values: { [points.id]: i % 100, [done.id]: i % 3 === 0 },
      });
      made += 1;
      if (made % 500 === 0) console.log(`${made} rows`);
    }
  }),
);

const query = {
  filter: {
    and: [
      { property: points.id, op: ">", value: 50 },
      { property: done.id, op: "is", value: true },
    ],
  },
  sorts: [{ property: points.id, direction: "desc" }],
  limit: 50,
};
const times = [];
for (let i = 0; i < 5; i += 1) {
  const t0 = performance.now();
  await call("POST", `/databases/${dbId}/query`, query);
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const median = times[2];
console.log(`query over ${ROWS} rows: median ${median.toFixed(0)} ms (runs ${times.map((t) => t.toFixed(0)).join(", ")})`);

await call("DELETE", `/pages/${dbId}`).catch(() => {});
process.exit(median < LIMIT_MS ? 0 : 1);

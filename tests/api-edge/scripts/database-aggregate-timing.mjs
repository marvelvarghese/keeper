#!/usr/bin/env node
// KA-6: on stage, create a database with 5,000 rows through the edge and time
// the aggregate a bar chart of tasks per status asks for (limit 1 s). Needs a
// signed-in bearer token; it is read from the environment and never printed.
//
//   KEEPER_API=https://<edge> KEEPER_ORG=org_… KEEPER_TOKEN=… \
//     node tests/api-edge/scripts/database-aggregate-timing.mjs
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
const LIMIT_MS = 1000;
const base = `${api.replace(/\/$/, "")}/v1/organizations/${org}`;

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json?.error?.code ?? ""}`);
  return json.data;
}

const page = (await call("POST", "/pages", { title: `KA-6 timing ${new Date().toISOString()}`, kind: "database" })).page;
const db = (await call("GET", `/databases/${page.id}`)).database;
const status = db.properties[0];
const options = status.config.options.map((o) => o.id);

let made = 0;
const workers = 8;
await Promise.all(
  Array.from({ length: workers }, async (_, w) => {
    for (let i = w; i < ROWS; i += workers) {
      await call("POST", `/databases/${db.id}/rows`, { title: `Task ${i}`, values: { [status.id]: options[i % options.length] } });
      made += 1;
      if (made % 500 === 0) console.log(`${made} rows`);
    }
  }),
);

const times = [];
for (let i = 0; i < 5; i += 1) {
  const t0 = performance.now();
  await call("POST", `/databases/${db.id}/aggregate`, { groupByPropertyId: status.id, aggregate: { fn: "count" } });
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const median = times[2];
console.log(`aggregate over ${ROWS} rows by status: median ${median.toFixed(0)} ms (runs ${times.map((t) => t.toFixed(0)).join(", ")})`);

await call("DELETE", `/pages/${page.id}`).catch(() => {});
process.exit(median < LIMIT_MS ? 0 : 1);

/**
 * Deployment-config regression tests for config-worker and api-edge.
 *
 * BF6/BF6b: resource IDs are never committed. The committed artifact per
 * worker is wrangler.template.jsonc carrying @@wiring(...)@@ tokens; the
 * deployable wrangler.jsonc is rendered by tooling/wire/render.mjs (from
 * wiring.fixture.json offline, from the Secrets Manager manifest live).
 * These tests assert on the committed templates and on an offline fixture
 * render they perform themselves, so they are hermetic on a fresh checkout.
 *
 * Task 0057 — introduced after main CI run 26568163207 failed because
 * config-worker stage used a placeholder database id.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// ── Helpers ────────────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..", "..", "..");

function parseJsonc(raw: string): Record<string, unknown> {
  // Strip // comments, never inside a string: a value such as an origin
  // (https://…) holds a `//` that is not a comment (KR-10's
  // CONSOLE_EXTRA_ORIGINS broke the line-regex version this replaced).
  let out = "";
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\") out += raw[++i] ?? "";
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && raw[i + 1] === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
    } else {
      out += ch;
    }
  }
  return JSON.parse(out);
}

function readJsonc(relPath: string): Record<string, unknown> {
  return parseJsonc(fs.readFileSync(path.join(ROOT, relPath), "utf-8"));
}

function readYaml(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf-8");
}

/**
 * Offline fixture render of a worker's committed template, exactly as the
 * composition's wire-fixture step does it (same script, same fixture).
 */
function renderFromFixture(appDir: string): Record<string, unknown> {
  const outFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "wire-render-")),
    "wrangler.jsonc",
  );
  const result = spawnSync(
    process.execPath,
    [
      path.join(ROOT, "tooling", "wire", "render.mjs"),
      "--template",
      path.join(ROOT, appDir, "wrangler.template.jsonc"),
      "--out",
      outFile,
      "--map",
      path.join(ROOT, appDir, "wiring.fixture.json"),
    ],
    { encoding: "utf-8" },
  );
  if (result.status !== 0) {
    throw new Error(`wire render failed for ${appDir}: ${result.stderr}`);
  }
  return parseJsonc(fs.readFileSync(outFile, "utf-8"));
}

// Valid Cloudflare D1 database ID: a UUID, or the 32-hex form the offline
// wiring fixture uses.
const D1_ID_RE = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLACEHOLDER_RE = /PLACEHOLDER/i;
const WIRING_TOKEN_RE = /^@@wiring\(cloudflare-d1\/(stage|prod):d1_database_id\)@@$/;

// ── Workers bound to the platform database ─────────────────────

const D1_WORKER_TEMPLATES = [
  "apps/api-edge/wrangler.template.jsonc",
  "apps/admin-worker/wrangler.template.jsonc",
  "apps/billing-worker/wrangler.template.jsonc",
  "apps/config-worker/wrangler.template.jsonc",
  "apps/events-worker/wrangler.template.jsonc",
  "apps/identity-worker/wrangler.template.jsonc",
  "apps/integrations-worker/wrangler.template.jsonc",
  "apps/meetings-worker/wrangler.template.jsonc",
  "apps/membership-worker/wrangler.template.jsonc",
  "apps/metering-worker/wrangler.template.jsonc",
  "apps/notifications-worker/wrangler.template.jsonc",
  "apps/pages-worker/wrangler.template.jsonc",
  "apps/projects-worker/wrangler.template.jsonc",
  "apps/webhooks-worker/wrangler.template.jsonc",
];

// ── config-worker D1 wiring ────────────────────────────────────

describe("config-worker D1 wiring", () => {
  type D1Binding = { binding: string; database_name?: string; database_id: string };
  type WranglerEnvs = { env: Record<string, { d1_databases?: D1Binding[] }> };

  const template = readJsonc("apps/config-worker/wrangler.template.jsonc") as WranglerEnvs;
  const rendered = renderFromFixture("apps/config-worker") as unknown as WranglerEnvs;

  test("committed template carries wiring tokens, not literal IDs", () => {
    for (const envName of ["stage", "prod"]) {
      const bindings = template.env[envName]?.d1_databases ?? [];
      const db = bindings.find((b) => b.binding === "PLATFORM_DB");
      expect(db).toBeDefined();
      expect(db!.database_id).toMatch(WIRING_TOKEN_RE);
      expect(db!.database_id).not.toMatch(D1_ID_RE);
    }
  });

  test("fixture render binds stage PLATFORM_DB to a valid database ID", () => {
    const bindings = rendered.env.stage?.d1_databases ?? [];
    const db = bindings.find((b) => b.binding === "PLATFORM_DB");
    expect(db).toBeDefined();
    expect(db!.database_id).toMatch(D1_ID_RE);
  });

  test("fixture render binds prod PLATFORM_DB to a valid ID distinct from stage", () => {
    const stageDb = (rendered.env.stage?.d1_databases ?? []).find(
      (b) => b.binding === "PLATFORM_DB",
    );
    const prodDb = (rendered.env.prod?.d1_databases ?? []).find((b) => b.binding === "PLATFORM_DB");
    expect(prodDb).toBeDefined();
    expect(prodDb!.database_id).toMatch(D1_ID_RE);
    expect(prodDb!.database_id).not.toBe(stageDb!.database_id);
  });

  test("each environment binds its own database, never another environment's", () => {
    for (const envName of ["stage", "prod"]) {
      const db = (rendered.env[envName]?.d1_databases ?? []).find(
        (b) => b.binding === "PLATFORM_DB",
      );
      expect(db!.database_name).toBe(`keeper-${envName}`);
    }
  });

  test("no placeholder database IDs in any rendered environment", () => {
    for (const envName of Object.keys(rendered.env)) {
      for (const entry of rendered.env[envName]?.d1_databases ?? []) {
        expect(entry.database_id).not.toMatch(PLACEHOLDER_RE);
      }
    }
  });

  test("all rendered database IDs are a valid ID format", () => {
    for (const envName of Object.keys(rendered.env)) {
      for (const entry of rendered.env[envName]?.d1_databases ?? []) {
        expect(entry.database_id).toMatch(D1_ID_RE);
      }
    }
  });
});

// ── Cross-worker template scan ─────────────────────────────────

describe("no placeholder or committed resource IDs in any Worker template", () => {
  for (const templatePath of D1_WORKER_TEMPLATES) {
    const fullPath = path.join(ROOT, templatePath);
    // BF6b rolls out in batches; skip workers not yet templated.
    if (!fs.existsSync(fullPath)) continue;

    test(`${templatePath} has no PLACEHOLDER or committed 32-hex IDs`, () => {
      // Scan config values only — strip `//` comments so benign prose (e.g. the
      // identity-worker OAuth setup notes that mention "placeholders") doesn't
      // false-positive. The intent is to catch placeholder resource *IDs*.
      const stripped = fs.readFileSync(fullPath, "utf-8").replace(/\/\/.*$/gm, "");
      expect(stripped).not.toMatch(PLACEHOLDER_RE);
      // BF6 guard (mirrors the composition's verify-worker-structure step):
      // templates must never carry committed resource IDs.
      expect(stripped).not.toMatch(/"(id|database_id)":\s*"[0-9a-f]{32}"/);
    });
  }
});

// ── api-edge CONFIG_WORKER service bindings ────────────────────
//
// Skipped when api-edge is absent: incremental forks copy config-worker
// (batch 14 of the fork order) before api-edge (batch 16).

const HAS_API_EDGE = fs.existsSync(path.join(ROOT, "apps", "api-edge", "component.yaml"));

(HAS_API_EDGE ? describe : describe.skip)("api-edge CONFIG_WORKER service bindings", () => {
  const rendered = (
    HAS_API_EDGE ? renderFromFixture("apps/api-edge") : { env: {} }
  ) as unknown as {
    env: Record<string, { services?: Array<{ binding: string; service: string }> }>;
  };

  test("stage binds CONFIG_WORKER to keeper-config-worker-stage", () => {
    const svc = rendered.env.stage?.services ?? [];
    const cw = svc.find((s) => s.binding === "CONFIG_WORKER");
    expect(cw).toBeDefined();
    expect(cw!.service).toBe("keeper-config-worker-stage");
  });

  test("prod binds CONFIG_WORKER to keeper-config-worker-prod", () => {
    const svc = rendered.env.prod?.services ?? [];
    const cw = svc.find((s) => s.binding === "CONFIG_WORKER");
    expect(cw).toBeDefined();
    expect(cw!.service).toBe("keeper-config-worker-prod");
  });
});

// ── api-edge component.yaml depends on config-worker ───────────

(HAS_API_EDGE ? describe : describe.skip)("api-edge component.yaml dependency on config-worker", () => {
  test("dependsOn includes config-worker", () => {
    const yaml = readYaml("apps/api-edge/component.yaml");
    expect(yaml).toContain("component: config-worker");
  });
});

// ── mcp-worker MEETINGS_WORKER (KG-9) ──────────────────────────
//
// The meeting tools reach meetings-worker over a service binding in stage
// and prod; the binding is a declared dependsOn edge, and meetings-worker
// does not bind mcp-worker back (no cycle to acknowledge).

const HAS_MCP_MEETINGS =
  fs.existsSync(path.join(ROOT, "apps", "mcp-worker", "component.yaml")) &&
  fs.existsSync(path.join(ROOT, "apps", "meetings-worker", "component.yaml"));

(HAS_MCP_MEETINGS ? describe : describe.skip)("mcp-worker MEETINGS_WORKER binding (KG-9)", () => {
  const template = (
    HAS_MCP_MEETINGS ? parseJsonc(fs.readFileSync(path.join(ROOT, "apps/mcp-worker/wrangler.template.jsonc"), "utf-8")) : { env: {} }
  ) as unknown as { env: Record<string, { services?: Array<{ binding: string; service: string }> }> };

  for (const envName of ["stage", "prod"] as const) {
    test(`${envName} binds MEETINGS_WORKER to keeper-meetings-worker-${envName}`, () => {
      const svc = (template.env[envName]?.services ?? []).find((s) => s.binding === "MEETINGS_WORKER");
      expect(svc?.service).toBe(`keeper-meetings-worker-${envName}`);
    });
  }

  test("mcp-worker declares meetings-worker; meetings-worker does not bind mcp-worker", () => {
    expect(readYaml("apps/mcp-worker/component.yaml")).toContain("component: meetings-worker");
    expect(fs.readFileSync(path.join(ROOT, "apps/meetings-worker/wrangler.template.jsonc"), "utf-8")).not.toContain(
      "mcp-worker",
    );
  });
});

// ── sync-worker: the live room (KC-1) ──────────────────────────
//
// One SQLite-backed PageRoom namespace in every environment, each with the
// migration that creates it, and a binding to pages-worker, through which
// the room loads documents and saves each person's edits.

const HAS_SYNC_WORKER = fs.existsSync(path.join(ROOT, "apps", "sync-worker", "component.yaml"));

(HAS_SYNC_WORKER ? describe : describe.skip)("sync-worker PageRoom (KC-1)", () => {
  type SyncEnv = {
    durable_objects?: { bindings?: Array<{ name: string; class_name: string }> };
    migrations?: Array<{ tag: string; new_sqlite_classes?: string[] }>;
    services?: Array<{ binding: string; service: string }>;
  };
  const template = (
    HAS_SYNC_WORKER ? parseJsonc(fs.readFileSync(path.join(ROOT, "apps/sync-worker/wrangler.template.jsonc"), "utf-8")) : { env: {} }
  ) as unknown as { env: Record<string, SyncEnv> };

  for (const envName of ["dev", "stage", "prod"] as const) {
    test(`${envName} has the SQLite PageRoom namespace`, () => {
      const env = template.env[envName];
      expect(env?.durable_objects?.bindings).toEqual([{ name: "PAGE_ROOM", class_name: "PageRoom" }]);
      expect(env?.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["PageRoom"] }]);
    });
  }

  for (const envName of ["stage", "prod"] as const) {
    test(`${envName} binds PAGES_WORKER to keeper-pages-worker-${envName}`, () => {
      const svc = (template.env[envName]?.services ?? []).find((s) => s.binding === "PAGES_WORKER");
      expect(svc?.service).toBe(`keeper-pages-worker-${envName}`);
    });
  }

  test("sync-worker declares pages-worker", () => {
    expect(readYaml("apps/sync-worker/component.yaml")).toContain("component: pages-worker");
  });

  // KC-2: the edge reaches the rooms, and pages-worker pushes writes into them.
  const services = (file: string, envName: string) =>
    (
      (parseJsonc(fs.readFileSync(path.join(ROOT, file), "utf-8")) as unknown as {
        env: Record<string, { services?: Array<{ binding: string; service: string }> }>;
      }).env[envName]?.services ?? []
    ).find((s) => s.binding === "SYNC_WORKER")?.service;

  for (const envName of ["stage", "prod"] as const) {
    test(`${envName}: api-edge and pages-worker bind SYNC_WORKER to keeper-sync-worker-${envName}`, () => {
      expect(services("apps/api-edge/wrangler.template.jsonc", envName)).toBe(`keeper-sync-worker-${envName}`);
      expect(services("apps/pages-worker/wrangler.template.jsonc", envName)).toBe(`keeper-sync-worker-${envName}`);
    });
  }

  test("api-edge declares sync-worker; sync-worker's ticket secret is generated before it deploys", () => {
    expect(readYaml("apps/api-edge/component.yaml")).toContain("component: sync-worker");
    const component = readYaml("apps/sync-worker/component.yaml");
    // One owner: the pre-deploy step, which stops on a failed list rather than overwrite.
    expect(component).not.toContain("runtimeSecrets");
    expect(component).not.toContain("optionalSecretEnv");
    expect(component).toContain("wrangler secret put ROOM_TICKET_SECRET");
    expect(component).toContain("if ! list=$(pnpm exec wrangler secret list");
  });
});

// ── service bindings must be declared dependsOn edges ──────────
//
// A wrangler service binding is a deploy-time prerequisite (Cloudflare
// rejects a deploy whose bound service does not exist), so the component
// DAG must declare it — otherwise fresh-account convergence and
// per-component forks deploy in the wrong order. Two binding edges form
// cycles and cannot be declared in an acyclic DAG; they are acknowledged
// here. On a fresh account policy-worker's pre-deploy places every binding
// target before any binding holder deploys (tooling/deploy/fleet-stubs.mjs),
// so the cycle never has to be deployed in an order.

const ACKNOWLEDGED_BINDING_CYCLES = new Set([
  "billing-worker -> membership-worker", // mutual pair: billing <-> membership
  "membership-worker -> notifications-worker", // cycle: membership -> notifications -> events -> membership
  "membership-worker -> pages-worker", // mutual pair (KT-2): pages-worker asks who the caller is; membership-worker tells it a teamspace's people changed
  "web-console-next -> api-edge", // not a cycle: the app deploys beside the edge on purpose (its component.yaml says why)
  "pages-worker -> integrations-worker", // mutual pair (KU-7): pages-worker asks what a pull request is like; integrations-worker tells it which ones changed
  "integrations-worker -> pages-worker",
  "pages-worker -> sync-worker", // mutual pair (KC-2): the room loads and saves through pages-worker; pages-worker pushes outside writes to the room
]);

describe("every wrangler service binding is a declared dependsOn edge", () => {
  const appsDir = path.join(ROOT, "apps");
  for (const app of fs.readdirSync(appsDir)) {
    const wrangler = ["wrangler.template.jsonc", "wrangler.jsonc"]
      .map((f) => path.join(appsDir, app, f))
      .find((f) => fs.existsSync(f));
    if (!wrangler) continue;

    test(`${app} declares its service-binding prerequisites`, () => {
      const raw = fs.readFileSync(wrangler, "utf-8");
      // Deployed worker names may be brand-prefixed (<brand>-<component>-<env>),
      // but the orun component / dependsOn identity is the bare <component>.
      // Derive this worker's brand prefix from its own top-level name vs its
      // app directory, then strip it (and the env suffix) to recover the
      // component — keeping the test brand-agnostic across forks.
      const ownName = (raw.match(/"name":\s*"([a-z][a-z0-9-]*)"/) ?? [])[1] ?? app;
      const brandPrefix = ownName.endsWith(app)
        ? ownName.slice(0, ownName.length - app.length)
        : "";
      const bound = new Set(
        [...raw.matchAll(/"service":\s*"([a-z-]+?)-(?:dev|stage|prod)"/g)].map((m) => {
          const name = m[1] ?? "";
          return brandPrefix && name.startsWith(brandPrefix)
            ? name.slice(brandPrefix.length)
            : name;
        }),
      );
      const componentYaml = readYaml(`apps/${app}/component.yaml`);
      const declared = new Set(
        [...componentYaml.matchAll(/component: ([a-z-]+)/g)].map((m) => m[1]),
      );
      const missing = [...bound].filter(
        (b) => !declared.has(b) && !ACKNOWLEDGED_BINDING_CYCLES.has(`${app} -> ${b}`),
      );
      expect(missing).toEqual([]);
    });
  }
});


// Only the edge and the app are public. Every other Worker trusts the
// x-actor-* headers the edge sets, so a public workers.dev address on any of
// them lets a caller claim to be anyone. This pins `workers_dev: false` in the
// environments that deploy (stage, prod) for every worker under apps/ except
// the two public ones.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), "..", "..", "..");
const PUBLIC = new Set(["api-edge", "web-console-next"]);
const DEPLOYED_ENVS = ["stage", "prod"] as const;

/** JSONC → JSON: drops // and /* *\/ comments and trailing commas, never inside a string. */
function parseJsonc(raw: string): Record<string, unknown> {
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
    } else if (ch === "/" && raw[i + 1] === "*") {
      i = raw.indexOf("*/", i + 2) + 1;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")) as Record<string, unknown>;
}

const internalWorkers = fs
  .readdirSync(path.join(ROOT, "apps"))
  .filter((name) => !PUBLIC.has(name))
  .filter((name) => fs.existsSync(path.join(ROOT, "apps", name, "wrangler.template.jsonc")));

describe("internal workers have no public workers.dev address", () => {
  it("finds the fleet", () => {
    expect(internalWorkers).toEqual(expect.arrayContaining(["identity-worker", "membership-worker", "pages-worker", "meetings-worker"]));
  });

  it.each(internalWorkers)("%s sets workers_dev: false in stage and prod", (worker) => {
    const config = parseJsonc(
      fs.readFileSync(path.join(ROOT, "apps", worker, "wrangler.template.jsonc"), "utf-8"),
    );
    const envs = (config.env ?? {}) as Record<string, Record<string, unknown>>;
    for (const env of DEPLOYED_ENVS) {
      const block = envs[env];
      if (!block) continue; // a worker that does not deploy to this env
      const value = block.workers_dev ?? config.workers_dev;
      expect({ worker, env, workers_dev: value }).toEqual({ worker, env, workers_dev: false });
    }
  });
});

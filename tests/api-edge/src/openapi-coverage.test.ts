// KU-1: docs/api/openapi.yaml is written by hand; this is what keeps it true.
// Every route in it exists at the edge, and every route pages-worker answers
// is in it or on UNDOCUMENTED below, with a reason. A new route fails here
// until someone decides which.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import worker from "@api-edge/index";
import { isAuthRoute } from "@api-edge/auth-facade";
import type { Env } from "@api-edge/env";
import { isMeetingsRoute } from "@api-edge/meetings-facade";
import { isOrgRoute } from "@api-edge/org-facade";
import { ROUTES } from "@api-edge/pages-facade";
import { isWebhooksRoute } from "@api-edge/webhooks-facade";
import { __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
type Json = Record<string, unknown>;
interface Operation extends Json {
  operationId: string;
  summary: string;
  parameters?: Json[];
}
const doc = parse(readFileSync(resolve(root, "docs/api/openapi.yaml"), "utf8")) as {
  paths: Record<string, Record<string, Operation>>;
} & Json;

const VERBS = ["get", "post", "put", "patch", "delete"];
const documented = Object.entries(doc.paths).flatMap(([path, item]) =>
  Object.entries(item)
    .filter(([verb]) => VERBS.includes(verb))
    .map(([verb, operation]) => ({ path, method: verb.toUpperCase(), sample: path.replace(/\{[^}]+\}/g, "x_1"), operation })),
);

const EDITOR = "the editor's own protocol (Yjs updates, BlockNote blocks), which changes with it";
const PERSON = "a person's own state in the app; a key has none";
const LATER = "works, but its shape may still change; not promised yet";
/** A route pattern's path, from its regular expression → why it is not in the document. */
const UNDOCUMENTED: Record<string, string> = {
  "GET pages/*/doc": EDITOR,
  "POST pages/*/doc": EDITOR,
  "GET pages/*/blocks": EDITOR,
  "POST pages/*/seed": EDITOR,
  "GET pages/*/versions/*": EDITOR,
  "POST synced-blocks": EDITOR,
  "GET synced-blocks/*": EDITOR,
  "GET synced-blocks/*/doc": EDITOR,
  "POST synced-blocks/*/doc": EDITOR,
  "GET embeds/resolve": EDITOR,
  "POST link-previews": EDITOR,
  "POST formulas/check": EDITOR,
  "GET inbox": PERSON,
  "POST inbox/read-all": PERSON,
  "PATCH inbox/*": PERSON,
  "GET my-tasks": PERSON,
  "GET reminders": PERSON,
  "GET recents": PERSON,
  "GET shared": PERSON,
  "GET /v1/shared-with-me": PERSON,
  "GET agent-connections": PERSON,
  "POST agent-connections": PERSON,
  "DELETE agent-connections/*": PERSON,
  "GET pages/*/access": LATER,
  "PUT pages/*/grants": LATER,
  "DELETE pages/*/grants/*": LATER,
  "PUT pages/*/restriction": LATER,
  "DELETE pages/*/restriction": LATER,
  "POST pages/*/access/reclaim": LATER,
  "GET guests": LATER,
  "DELETE guests/*": LATER,
  "GET restricted-pages": LATER,
  "GET pages/*/public-link": LATER,
  "PUT pages/*/public-link": LATER,
  "DELETE pages/*/public-link": LATER,
  "PUT databases/*/views/*/form-link": LATER,
  "DELETE databases/*/views/*/form-link": LATER,
  "POST databases/*/views/*/submissions": LATER,
  "GET imports": LATER,
  "POST imports": LATER,
  "GET imports/*": LATER,
  "POST imports/*/cancel": LATER,
  "PUT pages/*/template": LATER,
  "DELETE pages/*/template": LATER,
  "GET templates": LATER,
  "GET workspace-settings": PERSON,
  "PATCH workspace-settings": PERSON,
  "POST workspace-settings/unpublish-all": PERSON,
  "GET pages/*/linked": LATER,
  "DELETE pages/*/linked/*": LATER,
  "GET pages/*/share": LATER,
  "POST pages/*/share": LATER,
  "GET pages/*/merge/*": LATER,
  "POST pages/*/merge/*": LATER,
  "GET knowledge": PERSON,
  "POST knowledge": PERSON,
  "PUT knowledge/*": PERSON,
  "DELETE knowledge/*": PERSON,
  "GET note-posts": PERSON,
  "PUT note-posts": PERSON,
  "POST teamspaces": PERSON,
  "PATCH teamspaces/*": PERSON,
  "POST teamspaces/*/archive": PERSON,
  "POST teamspaces/*/unarchive": PERSON,
  "POST teamspaces/*/join": PERSON,
  "POST templates/*/use": LATER,
};

/** A readable name for a pattern: `^\/v1\/organizations\/[^/]+\/pages\/[^/]+$` → `pages/*`. */
function nameOf(pattern: RegExp): string {
  const path = pattern.source
    .replace(/^\^|\$$/g, "")
    .replace(/\\\//g, "/")
    .replace(/\[\^\/\]\+/g, "*");
  return path.replace(/^\/v1\/organizations\/\*\//, "");
}

describe("the OpenAPI document and the edge", () => {
  it("documents only routes that exist, with their method", () => {
    const missing = documented.filter(({ sample, method }) => {
      const page = ROUTES.find((r) => r.pattern.test(sample));
      if (page) return !page.methods.has(method);
      return !(isOrgRoute(sample) || isWebhooksRoute(sample) || isMeetingsRoute(sample) || isAuthRoute(sample));
    });
    expect(missing.map((m) => `${m.method} ${m.path}`)).toEqual([]);
  });

  it("every pages route is documented, or listed with a reason, and not both", () => {
    const undecided: string[] = [];
    const both: string[] = [];
    const seen = new Set<string>();
    for (const { pattern, methods } of ROUTES) {
      // `(properties|views)` is one pattern for two routes: each must be there.
      const names = /\(([^)]+)\)/.exec(pattern.source)?.[1]?.split("|") ?? [""];
      for (const method of methods) {
        for (const name of names) {
          const key = `${method} ${nameOf(pattern).replace(/\([^)]+\)/, name)}`;
          seen.add(key);
          const inDoc = documented.some(
            (d) => d.method === method && ROUTES.find((r) => r.pattern.test(d.sample))?.pattern === pattern && d.sample.includes(name),
          );
          if (!inDoc && !UNDOCUMENTED[key]) undecided.push(key);
          if (inDoc && UNDOCUMENTED[key]) both.push(key);
        }
      }
    }
    expect({ undecided, both }).toEqual({ undecided: [], both: [] });
    expect(Object.keys(UNDOCUMENTED).filter((key) => !seen.has(key))).toEqual([]);
  });

  it("is well formed: unique operation ids, every $ref there, every path parameter declared", () => {
    const ids = documented.map((d) => d.operation.operationId);
    expect(ids.filter((id, i) => !id || ids.indexOf(id) !== i)).toEqual([]);

    const at = (ref: string) => ref.slice(2).split("/").reduce<unknown>((node, key) => (node as Json | undefined)?.[key], doc);
    const broken: string[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object") return;
      const ref = (node as Json).$ref;
      if (typeof ref === "string" && at(ref) === undefined) broken.push(ref);
      Object.values(node).forEach(walk);
    };
    walk(doc);
    expect(broken).toEqual([]);

    for (const [path, item] of Object.entries(doc.paths)) {
      const names = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      const declared = ((item.parameters ?? []) as unknown as Json[])
        .map((p) => (typeof p.$ref === "string" ? (at(p.$ref) as Json) : p))
        .filter((p) => p.in === "path")
        .map((p) => p.name);
      expect({ path, declared: [...declared].sort() }).toEqual({ path, declared: [...names].sort() });
    }
  });
});

describe("GET /v1/openapi.json", () => {
  beforeEach(() => __resetRateLimitMemoryForTest());
  const env = { ENVIRONMENT: "stage" } as unknown as Env;

  it("answers signed out with the document as it is in docs/api", async () => {
    const res = await worker.fetch(new Request("https://api.test/v1/openapi.json"), env);
    expect(res.status).toBe(200);
    // Behind the YAML? Run: pnpm --filter @saas/api-edge openapi
    expect(await res.json()).toEqual(doc);
  });

  it("is a GET, limited per address", async () => {
    expect((await worker.fetch(new Request("https://api.test/v1/openapi.json", { method: "POST" }), env)).status).toBe(405);
    let last = 200;
    for (let i = 0; i < 61; i++) {
      last = (await worker.fetch(new Request("https://api.test/v1/openapi.json", { headers: { "cf-connecting-ip": "203.0.113.9" } }), env)).status;
    }
    expect(last).toBe(429);
  });
});

#!/usr/bin/env node
// KU-1: docs/api/openapi.yaml → src/generated/openapi.json, which the Worker
// serves at GET /v1/openapi.json, so it bundles no YAML parser. The file is
// committed; openapi-coverage.test.ts fails when it is behind the YAML.
//
//   pnpm --filter @saas/api-edge openapi
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const source = fileURLToPath(new URL("../../../docs/api/openapi.yaml", import.meta.url));
const target = fileURLToPath(new URL("../src/generated/openapi.json", import.meta.url));
writeFileSync(target, `${JSON.stringify(parse(readFileSync(source, "utf8")))}\n`);

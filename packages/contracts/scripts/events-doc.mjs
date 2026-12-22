#!/usr/bin/env node
// KU-3: packages/contracts/src/keeper-events.ts → docs/api/events.md. The file
// is committed; tests/pages-worker/src/keeper-events.test.ts fails when it is
// behind the list. Needs a Node that strips types (22.18 or later).
//
//   pnpm --filter @saas/contracts events-doc
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as catalogue from "../src/keeper-events.ts";
import { renderEventsDoc } from "./render-events-doc.mjs";

writeFileSync(fileURLToPath(new URL("../../../docs/api/events.md", import.meta.url)), renderEventsDoc(catalogue));

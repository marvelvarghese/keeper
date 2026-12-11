// Where the app is served, for links the API sends in email (KP-6).
//
// An invitation email links to `<app origin>/invite/<token>`. The worker that
// writes the invitation does not know the app's address; the edge does, from
// the same source it answers CORS with (./cors.ts and ./app-config.ts): the
// environment's console workers.dev origin, and CONSOLE_CUSTOM_DOMAIN when a
// domain is set. Nothing here names a hostname of its own.
//
//   - The request came from the app (it carries an `Origin` the CORS
//     allow-list accepts): that origin. An invitation sent from the custom
//     domain links back to the custom domain; one sent from the workers.dev
//     address links there.
//   - No allowed `Origin` (an API key, a script): the console's custom
//     domain when a real one is configured (not the reserved placeholder the
//     template ships), else the first of CONSOLE_EXTRA_ORIGINS, else the
//     environment's console workers.dev origin, which is always live.
//   - Local development origins (`http://localhost:*`) are answered by CORS
//     in every environment so a local app can use stage. They are accepted as
//     a link target only outside dev, stage and prod: a deployed API never
//     mails a link to somebody's localhost.
//
// The result goes downstream in `x-app-origin`. The facades build their
// downstream headers from an allow-list, so a client cannot send that header
// through the edge.

import type { Env } from "./env";
import { consoleWorkersDevOrigin } from "./app-config";
import { extraConsoleOrigins, isAllowedOrigin } from "./cors";

export const APP_ORIGIN_HEADER = "x-app-origin";

const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const DEPLOYED: ReadonlySet<string> = new Set(["dev", "stage", "prod"]);

function isDeployed(env: Env): boolean {
  return DEPLOYED.has(env.ENVIRONMENT);
}

/** The app origin to build links on for this request, or null when none is known. */
export function resolveAppOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get("origin");
  if (origin && isAllowedOrigin(origin, env)) {
    if (!(LOCAL_ORIGIN_RE.test(origin) && isDeployed(env))) return origin;
  }
  if (!isDeployed(env)) return null;
  const customDomain = configuredCustomDomain(env);
  if (customDomain) return `https://${customDomain}`;
  // Then the first extra origin (memorize.work on prod): the address people use.
  return extraConsoleOrigins(env)[0] ?? consoleWorkersDevOrigin(env.ENVIRONMENT);
}

// The template ships CONSOLE_CUSTOM_DOMAIN as `stage.`/`prod.` + the reserved
// `keeper.example.com` until a real domain is wired (ai/context/operations.md,
// "Setting the domain later"). A reserved name (RFC 2606) is a placeholder,
// not a configured domain: linking to it would mail a dead link.
const RESERVED_DOMAIN_RE = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/i;

function configuredCustomDomain(env: Env): string | null {
  const domain = env.CONSOLE_CUSTOM_DOMAIN?.trim().toLowerCase();
  if (!domain || RESERVED_DOMAIN_RE.test(domain)) return null;
  return domain;
}

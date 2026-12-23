import { CLIENT_NETWORK_HEADER } from "@saas/contracts/auth";
import type { RequestContext } from "./services/auth.js";

export function extractRequestContext(request: Request, requestId: string): RequestContext {
  return {
    requestId,
    ip: request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for") ?? null,
    userAgent: request.headers.get("user-agent") ?? null,
    // Set by api-edge alone, which forwards no header of the client's by this name.
    clientNetwork: request.headers.get(CLIENT_NETWORK_HEADER)?.slice(0, 64) || null,
  };
}

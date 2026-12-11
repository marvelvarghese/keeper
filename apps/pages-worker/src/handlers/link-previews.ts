import { denied, isAllowed, requireBindings } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { fetchLinkPreview, validatePreviewUrl } from "../link-preview.js";
import { readSmallJsonObject, type RouteContext } from "./shared.js";

// ── POST /v1/organizations/{org}/link-previews ───────────────

export async function handleLinkPreview(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readSmallJsonObject(ctx.request, requestId);
  if (body instanceof Response) return body;

  if (typeof body.url !== "string") {
    return validationError(requestId, { url: ["Must be a public http or https URL"] });
  }
  const validated = validatePreviewUrl(body.url.trim());
  if (!validated) {
    return validationError(requestId, { url: ["Must be a public http or https URL"] });
  }

  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId))) {
    return denied(requestId);
  }

  const preview = await fetchLinkPreview(validated, {
    fetchImpl: ctx.env.PREVIEW_FETCH,
    timeoutMs: ctx.env.PREVIEW_TIMEOUT_MS,
  });

  return successResponse({ preview }, requestId);
}

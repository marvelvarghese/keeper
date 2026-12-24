// keeper-followup KX-7: Keeper's public API as the Zapier app uses it. Plain
// functions over whatever sends a request, with nothing of Zapier in them and
// nothing of the Workers, so the app can be moved to a repository of its own.

export interface HttpRequest {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  /** A header's value by its lower-case name, or null. */
  header(name: string): string | null;
  text: string;
}

/** Sends one request and answers with any status; it throws only when there was no answer. */
export type Send = (request: HttpRequest) => Promise<HttpResponse>;

export interface Places {
  /** The API, without a slash at the end. */
  api: string;
  /** The app, for links to pages. */
  app: string;
}

export const PROD: Places = {
  api: "https://keeper-api-edge-prod.cookpool.workers.dev",
  app: "https://keeper-web-console-next-prod.cookpool.workers.dev",
};

export interface Keeper {
  send: Send;
  /** The API key, as it was shown when it was made. */
  key: string;
  places: Places;
  /** Stands in for waiting in tests. */
  wait?: (ms: number) => Promise<void>;
}

/** The workspace a key belongs to. `authorize` answers with it, and every other call takes it. */
export interface Workspace {
  id: string;
  name: string;
  slug: string;
}

/**
 * What went wrong, for whoever runs the Zap:
 * - `sign_in`: the key is not valid any more; the account has to be connected again
 * - `slow_down`: too many requests; try again after `retryAfterSeconds`
 * - `refused`: the request as it is will not work, for the reason in the message
 * - `unavailable`: Keeper did not answer, or failed; trying again later may work
 */
export type ProblemKind = "sign_in" | "slow_down" | "refused" | "unavailable";

export class KeeperProblem extends Error {
  constructor(
    readonly kind: ProblemKind,
    message: string,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = "KeeperProblem";
  }
}

const RETRY_AFTER_DEFAULT_SECONDS = 60;

/** What the API says is wrong with each field, as one sentence a person can act on. */
function fieldsOf(details: unknown): string {
  const fields = (details as { fields?: unknown } | null)?.fields;
  if (!fields || typeof fields !== "object") return "";
  return Object.entries(fields as Record<string, unknown>)
    .map(([name, reasons]) => `${name}: ${Array.isArray(reasons) ? reasons.join(", ") : String(reasons)}`)
    .join("; ");
}

export function problemOf(response: HttpResponse): KeeperProblem {
  let error: { message?: unknown; details?: unknown } = {};
  try {
    error = (JSON.parse(response.text) as { error?: typeof error }).error ?? {};
  } catch {
    // Not from the API itself: what stands in front of it answers in HTML.
  }
  const message = typeof error.message === "string" ? error.message : "";
  switch (response.status) {
    case 401:
      return new KeeperProblem("sign_in", "Keeper does not accept this API key any more. Connect the account again with a new key.");
    case 429: {
      const seconds = Number(response.header("retry-after"));
      return new KeeperProblem("slow_down", "Keeper got too many requests from this key.", Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : RETRY_AFTER_DEFAULT_SECONDS);
    }
    case 404:
      return new KeeperProblem("refused", "Keeper has no such page or database, or this API key may not open or change it.");
    default:
      if (response.status >= 500) return new KeeperProblem("unavailable", "Keeper is not available right now.");
      return new KeeperProblem("refused", [message || "Keeper refused the request.", fieldsOf(error.details)].filter(Boolean).join(" "));
  }
}

export interface CallOptions {
  body?: unknown;
  /** For a write: the same write sent again with the same key is done once. */
  idempotencyKey?: string;
}

/** The answer whatever its status, except that no answer at all is a `KeeperProblem`. */
export async function ask(keeper: Keeper, method: HttpRequest["method"], path: string, { body, idempotencyKey }: CallOptions = {}): Promise<HttpResponse> {
  try {
    return await keeper.send({
      method,
      url: `${keeper.places.api}${path}`,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${keeper.key}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(idempotencyKey === undefined ? {} : { "idempotency-key": idempotencyKey }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new KeeperProblem("unavailable", "Keeper could not be reached.");
  }
}

export function dataOf<T>(response: HttpResponse): T {
  if (response.status >= 300 || response.status < 200) throw problemOf(response);
  try {
    return (JSON.parse(response.text) as { data: T }).data;
  } catch {
    throw new KeeperProblem("unavailable", "Keeper's answer could not be read.");
  }
}

export async function call<T>(keeper: Keeper, method: HttpRequest["method"], path: string, options?: CallOptions): Promise<T> {
  return dataOf<T>(await ask(keeper, method, path, options));
}

export const inWorkspace = (workspace: Pick<Workspace, "id">, path: string): string => `/v1/organizations/${workspace.id}${path}`;
export const pageLink = (keeper: Keeper, workspace: Workspace, pageId: string): string => `${keeper.places.app}/w/${workspace.slug}/p/${pageId}`;

const ORG_UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Whose key this is. A person's own session is not a key, and has no workspace of its own. */
export async function authorize(keeper: Keeper): Promise<Workspace> {
  const { actor } = await call<{ actor: { actorType: string; orgId?: string } }>(keeper, "GET", "/v1/auth/resolve");
  if (actor.actorType !== "service_principal" || !ORG_UUID_RE.test(actor.orgId ?? "")) {
    throw new KeeperProblem("sign_in", "That is not an API key of a workspace. Make one in Keeper under Settings, API keys.");
  }
  const id = `org_${actor.orgId!.replace(/-/g, "")}`;
  const { organization } = await call<{ organization: { name: string; slug: string } }>(keeper, "GET", `/v1/organizations/${id}`);
  return { id, name: organization.name, slug: organization.slug };
}

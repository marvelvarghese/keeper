// Proof that the person completing a GitHub connect can access the
// installation (KU-9).
//
// GitHub's install redirect carries `installation_id` as a plain query
// parameter: anyone can write any id there, and the App-authenticated lookup
// only proves the installation exists, not that the browser belongs to it.
// GitHub's own guidance is to authorize the user during the install
// ("Request user authorization (OAuth) during installation" on the App) and
// check the id against GET /user/installations with that user's token, which
// lists only this App's installations the user can access. The token is used
// for that one check and then revoked; Keeper keeps no GitHub user token.

import type { FetchLike } from "./github-app.js";

const API_BASE = "https://api.github.com";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const USER_AGENT = "keeper-integrations-worker";
/** 100 per page × 10 pages: a user who can access more installations of one App than that is not a case to serve. */
const MAX_PAGES = 10;

export interface GithubOAuthClient {
  clientId: string;
  clientSecret: string;
}

/** Exchange the install redirect's code for a user-to-server token; null on any refusal. */
export async function exchangeGithubUserCode(
  client: GithubOAuthClient,
  code: string,
  fetchImpl: FetchLike,
): Promise<string | null> {
  let res: Response;
  try {
    res = await fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": USER_AGENT,
      },
      body: new URLSearchParams({
        client_id: client.clientId,
        client_secret: client.clientSecret,
        code,
      }).toString(),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  try {
    const data = (await res.json()) as Record<string, unknown>;
    return typeof data.access_token === "string" && data.access_token ? data.access_token : null;
  } catch {
    return null;
  }
}

/**
 * Whether `installationId` is among the App's installations the user can
 * access. Answers false on any failure (fail closed).
 */
export async function userCanAccessInstallation(
  userToken: string,
  installationId: number,
  fetchImpl: FetchLike,
): Promise<boolean> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    let res: Response;
    try {
      res = await fetchImpl(`${API_BASE}/user/installations?per_page=100&page=${page}`, {
        method: "GET",
        headers: userHeaders(userToken),
      });
    } catch {
      return false;
    }
    if (!res.ok) return false;
    let installations: unknown[];
    try {
      const data = (await res.json()) as Record<string, unknown>;
      installations = Array.isArray(data.installations) ? data.installations : [];
    } catch {
      return false;
    }
    if (installations.some((i) => (i as Record<string, unknown> | null)?.id === installationId)) return true;
    if (installations.length < 100) return false;
  }
  return false;
}

function userHeaders(userToken: string): Record<string, string> {
  return {
    authorization: `Bearer ${userToken}`,
    accept: "application/vnd.github+json",
    "user-agent": USER_AGENT,
  };
}

async function getJson(url: string, userToken: string, fetchImpl: FetchLike): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchImpl(url, { method: "GET", headers: userHeaders(userToken) });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Whether the user owns the account the App is installed on: the account
 * itself for a user installation, an active admin of the organization for an
 * organization's. Access to one repository is not enough: an installation
 * can reach repositories its claimant cannot see. Fails closed, so the App
 * needs the organization permission "Members: read" for org installations.
 */
export async function userAdministersAccount(
  userToken: string,
  account: { accountLogin: string | null; accountType: string | null },
  fetchImpl: FetchLike,
): Promise<boolean> {
  const login = account.accountLogin;
  if (!login) return false;
  if (account.accountType === "User") {
    const me = await getJson(`${API_BASE}/user`, userToken, fetchImpl);
    return typeof me?.login === "string" && me.login.toLowerCase() === login.toLowerCase();
  }
  if (account.accountType === "Organization") {
    const membership = await getJson(
      `${API_BASE}/user/memberships/orgs/${encodeURIComponent(login)}`,
      userToken,
      fetchImpl,
    );
    return membership?.state === "active" && membership.role === "admin";
  }
  return false;
}

/** DELETE /applications/{client_id}/token — best effort; Keeper never keeps the token. */
export async function revokeGithubUserToken(
  client: GithubOAuthClient,
  userToken: string,
  fetchImpl: FetchLike,
): Promise<void> {
  try {
    await fetchImpl(`${API_BASE}/applications/${encodeURIComponent(client.clientId)}/token`, {
      method: "DELETE",
      headers: {
        authorization: `Basic ${btoa(`${client.clientId}:${client.clientSecret}`)}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": USER_AGENT,
      },
      body: JSON.stringify({ access_token: userToken }),
    });
  } catch {
    // Best effort: the token expires on its own.
  }
}

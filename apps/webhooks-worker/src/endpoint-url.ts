import { isPublicHostname } from "@saas/contracts/public-host";

export const ENDPOINT_URL_MAX = 2048;

/** An endpoint's URL: `https`, a public host name, no credentials in it (KU-3). */
export function isDeliverableUrl(raw: string): boolean {
  if (raw.length > ENDPOINT_URL_MAX) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !url.username && !url.password && isPublicHostname(url.hostname);
}

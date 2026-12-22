/**
 * KU-3: Settings → Webhooks. What an endpoint subscribes to is a set of
 * strings: one type (`page.created`), an area (`page.*`) or everything (`*`).
 * The picker shows types; whole areas are stored as one subscription, so a
 * type Keeper adds later is included. Dependency-free but for the catalogue.
 */

import { KEEPER_EVENT_AREAS, KEEPER_EVENTS, subscriptionMatches, type KeeperEventArea } from "@saas/contracts/keeper-events";
import { isPublicHostname } from "@saas/contracts/public-host";

export const AREAS = Object.keys(KEEPER_EVENT_AREAS) as KeeperEventArea[];
export const eventsOf = (area: KeeperEventArea) => KEEPER_EVENTS.filter((e) => e.type.startsWith(`${area}.`));

/** What is wrong with an endpoint's URL, or null. The server checks the same. */
export function endpointUrlError(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "Enter the endpoint's URL";
  }
  if (url.protocol !== "https:") return "The URL must start with https://";
  if (url.username || url.password) return "Leave the user name and password out of the URL";
  return isPublicHostname(url.hostname) ? null : "Use a public host name";
}

/** `*` as the areas it covers; subscriptions to other services' events stay as they are. */
export function normalizeSelection(subscriptions: Iterable<string>): Set<string> {
  const all = [...subscriptions];
  return new Set(all.includes("*") ? AREAS.map((a) => `${a}.*`) : all);
}

export function isSelected(selected: ReadonlySet<string>, type: string): boolean {
  return [...selected].some((s) => subscriptionMatches(s, type));
}

export function areaState(selected: ReadonlySet<string>, area: KeeperEventArea): "all" | "some" | "none" {
  const on = eventsOf(area).filter((e) => isSelected(selected, e.type)).length;
  return on === 0 ? "none" : on === eventsOf(area).length ? "all" : "some";
}

export function toggleArea(selected: ReadonlySet<string>, area: KeeperEventArea): Set<string> {
  const rest = [...selected].filter((s) => !s.startsWith(`${area}.`));
  return new Set(areaState(selected, area) === "all" ? rest : [...rest, `${area}.*`]);
}

export function toggleEvent(selected: ReadonlySet<string>, area: KeeperEventArea, type: string): Set<string> {
  const rest = [...selected].filter((s) => !s.startsWith(`${area}.`));
  const types = eventsOf(area).map((e) => e.type as string);
  const on = types.filter((t) => (t === type ? !isSelected(selected, t) : isSelected(selected, t)));
  return new Set([...rest, ...(on.length === types.length ? [`${area}.*`] : on)]);
}

export interface SubscriptionLike {
  id: string;
  eventType: string;
  enabled: boolean;
}

/** What the picker shows ticked: a subscription that is off is not. */
export function selectionOf(current: ReadonlyArray<SubscriptionLike>): Set<string> {
  return normalizeSelection(current.filter((s) => s.enabled).map((s) => s.eventType));
}

/**
 * The writes that turn an endpoint's subscriptions into the selection. A
 * selection nobody changed writes nothing: `*` covers more than the picker
 * shows. One that is off is turned on when picked, and otherwise left.
 */
export function subscriptionChanges(current: ReadonlyArray<SubscriptionLike>, selected: ReadonlySet<string>): { add: string[]; enable: string[]; remove: string[] } {
  const was = selectionOf(current);
  if (was.size === selected.size && [...was].every((t) => selected.has(t))) return { add: [], enable: [], remove: [] };
  const have = new Set(current.map((s) => s.eventType));
  return {
    add: [...selected].filter((t) => !have.has(t)),
    enable: current.filter((s) => !s.enabled && selected.has(s.eventType)).map((s) => s.id),
    remove: current.filter((s) => s.enabled && !selected.has(s.eventType)).map((s) => s.id),
  };
}

/** "All page events, 2 comment events": what an endpoint gets. */
export function eventCountText(subscriptions: ReadonlyArray<SubscriptionLike>): string {
  const on = normalizeSelection(subscriptions.filter((s) => s.enabled).map((s) => s.eventType));
  const known = KEEPER_EVENTS.filter((e) => isSelected(on, e.type)).length;
  if (known === KEEPER_EVENTS.length) return "All events";
  const others = [...on].filter((s) => !AREAS.some((a) => s.startsWith(`${a}.`))).length;
  const n = known + others;
  return n === 0 ? "No events" : n === 1 ? "1 event" : `${n} events`;
}

export function endpointStatusText(endpoint: { status: string; disabledReason: string | null }): string {
  if (endpoint.status === "active") return "Active";
  if (endpoint.disabledReason === "repeated_delivery_failures") return "Turned off after failing repeatedly";
  return endpoint.status === "pending" ? "Pending" : "Turned off";
}

export interface DeliveryLike {
  status: string;
  httpStatusCode: number | null;
  failureReason: string | null;
}

const REASONS: Record<string, string> = {
  timeout: "No answer in 10 seconds",
  endpoint_disabled: "Endpoint was off",
  endpoint_not_found: "Endpoint was deleted",
  url_not_allowed: "URL not allowed",
  signing_unavailable: "Couldn't sign it",
  outcome_unknown: "Result not recorded",
};

/** A delivery's result: "200", "500, trying again", "No answer in 10 seconds". */
export function deliveryResultText(d: DeliveryLike): string {
  if (d.status === "pending") return "Sending";
  const what = d.httpStatusCode !== null ? String(d.httpStatusCode) : (REASONS[d.failureReason ?? ""] ?? "Couldn't connect");
  return d.status === "retrying" ? `${what}, trying again` : what;
}

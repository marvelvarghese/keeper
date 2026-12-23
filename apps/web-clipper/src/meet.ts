// On Google Meet's pages, once the member has turned names on (popup). Does
// nothing until the background worker asks, which it does only while the app
// records, and stops MEET_NAMES_LEASE_MS after the last time it was asked.

import { cleanName, MEET_NAMES_LEASE_MS, type SpokenName } from "@saas/contracts/meetings-names";
import { inCall, people, readable, Speaking } from "./meet-page.js";
import type { MeetTabAnswer, MeetTabCall } from "./messages.js";

const STEP_MS = 250;
/** A call whose tiles cannot be read for this long: Meet's page has changed. */
const LOST_AFTER_MS = 10_000;

declare global {
  // Set once: the script may be put into a page that has it.
  var keeperMeet: true | undefined;
}

if (window === window.top && !globalThis.keeperMeet) {
  globalThis.keeperMeet = true;
  let watch: { until: number; stop: () => void; take: () => SpokenName[]; readAt: number } | null = null;

  const begin = () => {
    const speaking = new Speaking();
    let spoken: SpokenName[] = [];
    let last = Date.now();
    const observer = new MutationObserver((records) => {
      const now = Date.now();
      // Once a batch: many changes at one time are one movement.
      for (const el of new Set(records.map((record) => record.target as Element))) speaking.changed(el, now);
    });
    observer.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["class"] });
    const step = () => {
      const now = Date.now();
      if (!watch || now > watch.until) return end();
      if (readable(document)) watch.readAt = now;
      // A page out of sight is run once a second or less: no longer stretch than that is claimed.
      const from = Math.max(last, now - 1_500);
      last = now;
      for (const raw of speaking.names(now)) {
        const name = cleanName(raw);
        const before = spoken.find((s) => s.name === name && s.toMs === from);
        if (before) before.toMs = now;
        else if (name) spoken.push({ name, fromMs: from, toMs: now });
      }
    };
    const timer = setInterval(step, STEP_MS);
    watch = {
      until: 0,
      readAt: Date.now(),
      stop: () => {
        clearInterval(timer);
        observer.disconnect();
      },
      take: () => {
        step();
        const taken = spoken;
        spoken = [];
        return taken;
      },
    };
  };
  const end = () => {
    watch?.stop();
    watch = null;
  };

  chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    const { type } = (message ?? {}) as { type?: unknown };
    if (type === "meet-call") respond({ call: inCall(location.pathname), people: people(document) } satisfies MeetTabCall);
    else if (type === "meet-names") {
      if (!watch) begin();
      watch!.until = Date.now() + MEET_NAMES_LEASE_MS;
      const spoken = watch!.take();
      respond({ lost: Date.now() - watch!.readAt > LOST_AFTER_MS, spoken } satisfies MeetTabAnswer);
    }
    return false;
  });
}

/**
 * KX-4: the order in which notes are shared with attendees, so that nobody
 * gets more than was ticked, whatever fails. Closing the transcript comes
 * before anyone is given the page; opening it comes after everyone was.
 */

import type { AttendeeRow } from "./attendees";

export interface ShareSteps {
  /** Whether guests can read the transcript is still as the member was shown it; throws when that can't be asked. */
  asShown(): Promise<boolean>;
  /** Give one person the page; throws when it could not be. */
  grant(row: AttendeeRow): Promise<unknown>;
  /** Say who was given it, and what becomes of the transcript; throws likewise. */
  finish(people: readonly AttendeeRow[], transcript: boolean | undefined): Promise<unknown>;
}

export type ShareFailure = { step: "transcript"; error: unknown } | { step: "changed"; error: unknown } | { step: "person"; row: AttendeeRow; error: unknown };

export interface ShareResult {
  given: AttendeeRow[];
  failure: ShareFailure | null;
}

/** `transcript`: what the member changed it to, or undefined when they did not touch it. */
export async function runShare(steps: ShareSteps, chosen: readonly AttendeeRow[], transcript: boolean | undefined): Promise<ShareResult> {
  const given: AttendeeRow[] = [];
  if (transcript === false) {
    try {
      await steps.finish([], false);
    } catch (error) {
      return { given, failure: { step: "transcript", error } };
    }
  }
  // Left as it is, it has to be what they saw: a colleague may have opened it since.
  if (transcript === undefined && chosen.length > 0) {
    try {
      if (!(await steps.asShown())) return { given, failure: { step: "changed", error: null } };
    } catch (error) {
      return { given, failure: { step: "changed", error } };
    }
  }
  let failure: ShareFailure | null = null;
  for (const row of chosen) {
    try {
      await steps.grant(row);
      given.push(row);
    } catch (error) {
      failure = { step: "person", row, error };
      break;
    }
  }
  const open = transcript === true && failure === null;
  if (given.length > 0 || open) {
    try {
      await steps.finish(given, open ? true : undefined);
    } catch (error) {
      // They have the page and their email. Without the transcript to open, all that is lost is the event.
      if (open) failure = { step: "transcript", error };
    }
  }
  return { given, failure };
}

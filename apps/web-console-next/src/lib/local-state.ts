/**
 * What this browser remembers between visits, beside the session token
 * (session.tsx): the workspace last opened, whether the welcome screen has
 * been shown, where a sign-in through a provider should return to, and the
 * sidebar's state. Low-sensitivity hints, all of them; every read tolerates a
 * browser that refuses storage.
 *
 * Keys are built per call: the storage prefix is runtime config
 * (saas-console-artifact CA1).
 */

import { appConfig } from "./app-config";
import { parseMeetingsShow, type MeetingsShow } from "./meetings/all-meetings";
import { parseSidebarState, sidebarStorageKey, type SidebarState } from "./sidebar-state";

const key = (name: string): string => `${appConfig().storagePrefix}.${name}`;

function read(storage: "localStorage" | "sessionStorage", name: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window[storage].getItem(name);
  } catch {
    return null;
  }
}

function write(storage: "localStorage" | "sessionStorage", name: string, value: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null) window[storage].removeItem(name);
    else window[storage].setItem(name, value);
  } catch {
    /* storage is unavailable: the hint is simply not kept */
  }
}

// --- The workspace last opened --------------------------------------------

export function readLastWorkspaceSlug(): string | null {
  return read("localStorage", key("last-org"));
}

export function writeLastWorkspaceSlug(slug: string | null): void {
  write("localStorage", key("last-org"), slug || null);
}

// --- The welcome screen, shown once ---------------------------------------

// Remembered per person (their user id), so a second account signing in on the
// same browser still gets its own welcome.

export function readWelcomed(userId: string | null): boolean {
  return userId !== null && read("localStorage", key("welcomed")) === userId;
}

export function writeWelcomed(userId: string): void {
  write("localStorage", key("welcomed"), userId);
}

// --- Where a provider sign-in returns to ----------------------------------
// The address leaves for the provider and comes back to /auth/callback, so the
// destination waits here, in this tab only.

export function stashReturnTo(path: string | null): void {
  write("sessionStorage", key("return-to"), path);
}

export function takeReturnTo(): string | null {
  const value = read("sessionStorage", key("return-to"));
  write("sessionStorage", key("return-to"), null);
  return value;
}

/** The attempt this tab left for a provider with (sign-in-attempt.ts). */
export function stashAttempt(attempt: string): void {
  write("sessionStorage", key("sign-in-attempt"), attempt);
}

export function takeAttempt(): string | null {
  const value = read("sessionStorage", key("sign-in-attempt"));
  write("sessionStorage", key("sign-in-attempt"), null);
  return value;
}

/**
 * KT-6: this browser was sent to a workspace's identity provider and has not
 * come back from it. For every tab: a provider that is down is often left by
 * closing the one it was in.
 */
export function writeAtProvider(at: boolean): void {
  write("localStorage", key("at-provider"), at ? "1" : null);
}

export function readAtProvider(): boolean {
  return read("localStorage", key("at-provider")) !== null;
}

// --- The sidebar ----------------------------------------------------------

export function readSidebarState(): SidebarState {
  return parseSidebarState(read("localStorage", sidebarStorageKey(appConfig().storagePrefix)));
}

export function writeSidebarState(state: SidebarState): void {
  write("localStorage", sidebarStorageKey(appConfig().storagePrefix), state);
}

// --- Recording consent (KG-5) -----------------------------------------------
// The first recording in a workspace shows a consent notice; once the person
// continues past it, it is not shown again in that workspace on this browser.
// KV-8 changed how long the audio is kept, and so what the notice says: the
// key is new, and everyone sees it once more.

export function readRecordingConsent(orgId: string): boolean {
  return read("localStorage", key(`recording-consent-2.${orgId}`)) === "1";
}

export function writeRecordingConsent(orgId: string): void {
  write("localStorage", key(`recording-consent-2.${orgId}`), "1");
}

// --- A recurring meeting's place, not wanted for the others (KX-5) -----------

export function readSeriesDeclined(orgId: string, seriesId: string, placeId: string): boolean {
  return read("localStorage", key(`series-declined.${orgId}.${seriesId}`)) === placeId;
}

export function writeSeriesDeclined(orgId: string, seriesId: string, placeId: string): void {
  write("localStorage", key(`series-declined.${orgId}.${seriesId}`), placeId);
}

// --- Which notes a meeting page shows (KP-16) -------------------------------
// "enhanced" or "mine", per meeting; Enhance sets it back to "enhanced".

export function readNotesView(meetingId: string): string | null {
  return read("localStorage", key(`notes-view.${meetingId}`));
}

export function writeNotesView(meetingId: string, view: string): void {
  write("localStorage", key(`notes-view.${meetingId}`), view);
}

// --- Whose meetings All meetings shows (KG-32) -------------------------------

export function readMeetingsShow(): MeetingsShow {
  return parseMeetingsShow(read("localStorage", key("meetings-show")));
}

export function writeMeetingsShow(show: MeetingsShow): void {
  write("localStorage", key("meetings-show"), show);
}

// --- Meetings in the sidebar (KG-33) ----------------------------------------
// Open or closed; open until it is closed. And whether this person has seen
// the line that says where a workspace's meetings went.

export function readMeetingsOpen(): boolean {
  return read("localStorage", key("meetings-open")) !== "0";
}

export function writeMeetingsOpen(open: boolean): void {
  write("localStorage", key("meetings-open"), open ? "1" : "0");
}

export function readMeetingsMovedSeen(userId: string, orgId: string): boolean {
  return read("localStorage", key(`meetings-moved.${userId}.${orgId}`)) === "1";
}

export function writeMeetingsMovedSeen(userId: string, orgId: string): void {
  write("localStorage", key(`meetings-moved.${userId}.${orgId}`), "1");
}

// --- Screen Recording, explained (KG-11) ---------------------------------------
// The desktop app on macOS explains why it needs the Screen Recording
// permission before macOS asks; once on this device (risk KG-K).

export function readScreenRecordingExplained(): boolean {
  return read("localStorage", key("screen-recording-explained")) === "1";
}

export function writeScreenRecordingExplained(): void {
  write("localStorage", key("screen-recording-explained"), "1");
}

// --- Transcribe on this device (KG-12) -----------------------------------------
// The desktop app's switch: once the model is downloaded, this computer
// transcribes its recordings itself. On by default once the model is there
// (downloading it is the opt-in); the member can turn it off.

export function readDeviceTranscription(): boolean {
  return read("localStorage", key("device-transcription")) !== "0";
}

export function writeDeviceTranscription(on: boolean): void {
  write("localStorage", key("device-transcription"), on ? "1" : "0");
}

// --- Slides of what is shared (KY-1) -----------------------------------------------
// Off until the member turns it on; then on for their recordings here. Turned
// off in a meeting, it stays off for that one, also after Resume.

const SLIDES_OFF_KEPT = 50;

function slidesOff(): string[] {
  return (read("localStorage", key("slides-off")) ?? "").split(",").filter(Boolean);
}

export function readKeepSlides(meetingId: string): boolean {
  return read("localStorage", key("keep-slides")) === "1" && !slidesOff().includes(meetingId);
}

export function writeKeepSlides(meetingId: string, on: boolean): void {
  write("localStorage", key("keep-slides"), on ? "1" : null);
  if (on) write("localStorage", key("slides-off"), slidesOff().filter((id) => id !== meetingId).join(","));
}

export function writeSlidesOffFor(meetingId: string): void {
  write("localStorage", key("slides-off"), [meetingId, ...slidesOff().filter((id) => id !== meetingId)].slice(0, SLIDES_OFF_KEPT).join(","));
}

// --- Dictate into other apps (KY-5) --------------------------------------------
// The page this member keeps what they dictated in, on this device, whichever
// workspace is open; none: it is kept nowhere.

export interface DictationPage {
  orgId: string;
  pageId: string;
}

export function readDictationPage(userId: string): DictationPage | null {
  const [orgId, pageId] = (read("localStorage", key(`dictation-page.${userId}`)) ?? "").split(" ");
  return orgId && pageId ? { orgId, pageId } : null;
}

export function writeDictationPage(userId: string, page: DictationPage | null): void {
  write("localStorage", key(`dictation-page.${userId}`), page ? `${page.orgId} ${page.pageId}` : "");
}

// --- New note (KP-10) ------------------------------------------------------------
// "Pick the page for me": on, a note's suggested page is chosen when the
// composer opens; off, a new page is, and the suggestion is only offered.

export function readCaptureAuto(): boolean {
  return read("localStorage", key("capture-auto")) !== "0";
}

export function writeCaptureAuto(on: boolean): void {
  write("localStorage", key("capture-auto"), on ? "1" : "0");
}

// --- People, companies and tasks (KE-1) ------------------------------------------
// Home's offer to make them, and to add people from past meetings (KE-2), once
// the member has said "Not now".

export function readKnowledgeOfferDismissed(orgId: string, offer: "make" | "past" = "make"): boolean {
  return read("localStorage", key(`knowledge-offer${offer === "past" ? "-past" : ""}.${orgId}`)) === "0";
}

export function writeKnowledgeOfferDismissed(orgId: string, offer: "make" | "past" = "make"): void {
  write("localStorage", key(`knowledge-offer${offer === "past" ? "-past" : ""}.${orgId}`), "0");
}

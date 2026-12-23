"use client";

import * as React from "react";
import type { MeetingState } from "@saas/contracts/meetings";
import { LiveSocket, liveSocketUrl, type SocketLike } from "@/lib/meetings/live-socket";
import { liveToSegment, type LiveSnapshot, type LiveTranscriptStore } from "@/lib/meetings/live-transcript";
import { useSession } from "@/lib/session";

/**
 * The live transcript on the page (KG-7). The recording hook is the writer;
 * this file has the browser's socket, the store's snapshot for React, and
 * the viewer: a tab that is not recording a meeting the server says is
 * recording (another tab or device records it, or this tab was reloaded)
 * watches it live with `?role=viewer`.
 */

/** The browser's WebSocket, as LiveSocket sees it. */
export function browserSocket(url: string, protocols: string[]): SocketLike {
  return new WebSocket(url, protocols) as unknown as SocketLike;
}

/** The store's snapshot, re-rendering on every change. */
export function useLiveSnapshot(store: LiveTranscriptStore): LiveSnapshot {
  return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/**
 * Watch a recording made elsewhere: while the meeting is `recording` and
 * this tab is not the one recording, hold a viewer socket and put its
 * segments into the store. Off as soon as this tab records, or the meeting
 * moves on.
 */
export function useLiveViewer(
  orgId: string,
  meetingId: string,
  state: MeetingState,
  store: LiveTranscriptStore,
  recordingHere: boolean,
  /** The server let this viewer go, or would not have it: the meeting may say why. */
  onRefused: () => void,
): void {
  const { target, token } = useSession();
  const enabled = state === "recording" && !recordingHere && !!token;
  const refused = React.useRef(onRefused);
  refused.current = onRefused;
  React.useEffect(() => {
    if (!enabled || !token) return;
    let done = false;
    // Once this tab records, the writer owns the store: a viewer says nothing.
    const mine = () => !done && !store.getSnapshot().recordingHere;
    const socket = new LiveSocket({
      url: liveSocketUrl(target.url, orgId, meetingId, "viewer"),
      token,
      role: "viewer",
      createSocket: browserSocket,
      // KG-10: offline, no tries are spent; back online, it tries again.
      online: () => typeof navigator === "undefined" || navigator.onLine !== false,
      onState: (s, reason) => {
        if (mine()) store.setConnection("viewer", s, reason);
        if (reason === "refused" && !done) refused.current();
      },
      onSegment: (m) => {
        if (mine()) store.addSegment(liveToSegment(m));
      },
    });
    store.setConnection("viewer", "connecting", null);
    socket.open();
    const onOnline = () => socket.wake();
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      const wasMine = mine();
      done = true;
      void socket.stop();
      if (wasMine) store.setConnection(null, null, null);
    };
  }, [enabled, orgId, meetingId, store, target.url, token]);
}

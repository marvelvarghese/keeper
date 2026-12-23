"use client";

import * as React from "react";
import { keepParticipantToken, keptParticipantToken } from "@/lib/meetings/participant-link";
import { participantUrl } from "@/lib/public-recording";
import { useSession } from "@/lib/session";
import { useMeetingWaiting } from "./use-meetings";

/**
 * KW-2: the link with which the people in a meeting see its recording and can
 * stop it. Made when first `wanted`. Without one (offline, a meeting still on
 * this device, a refusal) the notice is offered without it. `settled`: there is
 * one, or the server refused; not while the meeting is only on this device.
 */
export function useParticipantLink(orgId: string, meetingId: string, wanted: boolean): { url: string | null; loading: boolean; settled: boolean } {
  const { client } = useSession();
  const { created } = useMeetingWaiting(orgId, meetingId);
  const [token, setToken] = React.useState<string | null>(() => keptParticipantToken(meetingId));
  const [asked, setAsked] = React.useState(false);
  const ask = wanted && created && token === null && !asked;
  React.useEffect(() => {
    if (!ask) return;
    let alive = true;
    client.meetings
      .createParticipantLink(orgId, meetingId)
      .then((made) => {
        keepParticipantToken(meetingId, made.token);
        if (alive) setToken(made.token);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setAsked(true);
      });
    return () => {
      alive = false;
    };
  }, [ask, client, meetingId, orgId]);
  return { url: token ? participantUrl(window.location.origin, token) : null, loading: ask, settled: token !== null || asked };
}

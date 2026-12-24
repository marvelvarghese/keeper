"use client";

// KX-3: sending the follow-up from the member's own mail. What is shown here is
// what goes out: from whom, to whom and the subject, over the message, all as
// saved; the server sends that version or nothing. Pressed twice it goes once.

import * as React from "react";
import { Send } from "lucide-react";
import type { FollowUpDraft, SendFollowUpResponse, SentFollowUp } from "@saas/contracts/follow-ups";
import { FOLLOW_UP_ERROR_CODES } from "@saas/contracts/follow-ups";
import type { MailProviderId } from "@saas/contracts/mail";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MAIL_NAMES, needsConnecting, notSentText, peopleLine } from "@/lib/mail";
import { useSession } from "@/lib/session";
import { connectedMail, useConnectMail, useMailAccounts } from "./use-mail";

export function SendPanel({ draft, onDone, onLost, onBack }: { draft: FollowUpDraft; onDone: (result: SendFollowUpResponse) => void; /** What came of it has to be read again. */ onLost: (note: string, afterMs?: number) => Promise<void>; onBack: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const orgId = workspace.id;
  const mail = useMailAccounts(orgId);
  const { connect, connecting } = useConnectMail(orgId);
  const accounts = connectedMail(mail.data);
  const [picked, setPicked] = React.useState<MailProviderId | null>(null);
  const [problem, setProblem] = React.useState<{ text: string; connect: MailProviderId | null } | null>(null);
  const [sending, setSending] = React.useState(false);
  const pressed = React.useRef(false);
  const heading = React.useRef<HTMLHeadingElement>(null);
  React.useEffect(() => heading.current?.focus(), []);
  const from = accounts.find((a) => a.provider === picked) ?? accounts[0];
  const again = problem?.connect ?? null;

  const send = async () => {
    if (!from?.address || pressed.current) return;
    pressed.current = true;
    setSending(true);
    setProblem(null);
    try {
      onDone(await client.followUps.send(orgId, draft.id, { provider: from.provider, from: from.address, updatedAt: draft.updatedAt }));
    } catch (err) {
      const { code, details } = err as { code?: string; details?: { reason?: string; fields?: Record<string, string[]> } };
      if (code === FOLLOW_UP_ERROR_CODES.FOLLOW_UP_NOT_SENT) {
        setProblem({ text: notSentText(details?.reason, from.provider), connect: needsConnecting(details?.reason) ? from.provider : null });
        if (details?.reason === "account_changed") void mail.refetch();
      } else if (code === "rate_limited") setProblem({ text: "Not sent: that was a lot at once. Try again in a minute.", connect: null });
      else if (code === FOLLOW_UP_ERROR_CODES.FOLLOW_UP_NOT_AS_SHOWN) await onLost("Not sent: it was changed somewhere else. Check it, and send it again.");
      else if (code === "validation_failed") setProblem({ text: `Not sent: ${Object.values(details?.fields ?? {})[0]?.[0] ?? "something in it can't be sent"}. Go back and change it.`, connect: null });
      // No answer is not a no: it may be on its way. Read after a moment, and claim nothing.
      else await onLost("Keeper lost the connection as it sent. Look in your mail's Sent folder before you send this again.", 3_000);
    } finally {
      pressed.current = false;
      setSending(false);
    }
  };
  const start = async (provider: MailProviderId) => {
    if (!(await connect(provider))) return;
    setPicked(provider);
    setProblem(null);
  };
  const offered = again ? [again] : accounts.length === 0 ? (mail.data?.available ?? []) : [];

  return (
    <section aria-labelledby="follow-up-send" className="min-w-0 space-y-3 rounded-md bg-hover p-3">
      <h3 id="follow-up-send" ref={heading} tabIndex={-1} className="text-sm font-semibold focus:outline-none">
        {from ? "Send this now?" : "Send from your own mail"}
      </h3>
      {from ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">From</dt>
          <dd className="[overflow-wrap:anywhere]">
            {accounts.length > 1 ? (
              <Select value={from.provider} disabled={sending} onValueChange={(v) => setPicked(v as MailProviderId)}>
                <SelectTrigger aria-label="Send from" className="max-w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((a) => (
                    <SelectItem key={a.provider} value={a.provider}>
                      {a.address}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              from.address
            )}
          </dd>
          <dt className="text-muted-foreground">To</dt>
          <dd className="max-h-24 overflow-y-auto [overflow-wrap:anywhere]">{draft.to.join(", ")}</dd>
          <dt className="text-muted-foreground">Subject</dt>
          <dd className="[overflow-wrap:anywhere]">{draft.subject || "None"}</dd>
        </dl>
      ) : mail.isError ? (
        <p role="alert" className="text-sm text-muted-foreground">
          Couldn&apos;t load your mail accounts.{" "}
          <button type="button" className="underline underline-offset-2" onClick={() => void mail.refetch()}>
            Try again
          </button>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">Keeper asks for permission to send, and only that: it can&apos;t read your mail. It sends a follow-up when you press Send, and nothing by itself.</p>
      )}
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem.text}
        </p>
      ) : null}
      {connecting ? (
        <p role="status" className="text-sm text-muted-foreground">
          Finish in the window that opened.
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="quiet" disabled={sending} onClick={onBack}>
          Back
        </Button>
        {offered.map((p) => (
          <Button key={p} variant="secondary" loading={connecting === p} disabled={connecting !== null} onClick={() => void start(p)}>
            Connect {MAIL_NAMES[p]}
          </Button>
        ))}
        {from && !again ? (
          <Button loading={sending} onClick={() => void send()}>
            <Send aria-hidden />
            Send
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/** One whose fate is not known: only the member can find out. */
export function Unsettled({ draft, onDone, onRead }: { draft: FollowUpDraft; onDone: (result: SendFollowUpResponse) => void; onRead: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const waiting = draft.state === "sending";
  React.useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(onRead, 5_000);
    return () => clearInterval(timer);
  }, [waiting, onRead]);
  if (waiting) {
    return (
      <p role="status" className="pb-1 text-sm text-muted-foreground">
        Being sent to {peopleLine(draft.to)}…
      </p>
    );
  }
  const settle = async (sent: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      onDone(await client.followUps.settle(workspace.id, draft.id, sent));
    } catch {
      setFailed(true);
      onRead();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 pb-1">
      <p role="alert" className="text-sm [overflow-wrap:anywhere]">
        Keeper couldn&apos;t tell whether “{draft.subject || "your follow-up"}” went to {peopleLine(draft.to)}. Look in your mail&apos;s Sent folder before you send it again.
      </p>
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          Couldn&apos;t save that. Try again.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => void settle(true)}>
          It&apos;s in Sent
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => void settle(false)}>
          It isn&apos;t there
        </Button>
      </div>
    </div>
  );
}

/** What the member sent from this page. Nobody else sees it. */
export function SentList({ sent }: { sent: readonly SentFollowUp[] }) {
  if (sent.length === 0) return null;
  return (
    <ul aria-label="Sent" className="space-y-1.5">
      {sent.map((s) => (
        <li key={s.id} className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          Sent “{s.subject || "No subject"}” to <span title={s.to.join(", ")}>{peopleLine(s.to)}</span>, {new Date(s.sentAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}, from {s.from}
        </li>
      ))}
    </ul>
  );
}

"use client";

// KX-3: the member's own mail, to send with. Connected as their calendar is
// (use-calendar.ts), the first time they want to send.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ListMailAccountsResponse, MailProviderId } from "@saas/contracts/mail";
import { useToast } from "@/components/ui/toast";
import { createPkce, rememberConnect } from "@/lib/calendar";
import { disconnectedNote, mailConnectKey, MAIL_NAMES } from "@/lib/mail";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

export function useMailAccounts(orgId: string) {
  const { client } = useSession();
  return useQuery<ListMailAccountsResponse>({ queryKey: qk.mailAccounts(orgId), queryFn: () => client.integrations.mail.accounts(orgId), staleTime: 60_000, retry: 1 });
}

/** The connections that can send now. */
export const connectedMail = (data: ListMailAccountsResponse | undefined) => (data?.accounts ?? []).filter((a) => a.status === "active" && a.address);

export function useConnectMail(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [connecting, setConnecting] = React.useState<MailProviderId | null>(null);
  const here = React.useRef(true);
  React.useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  const connect = React.useCallback(
    async (provider: MailProviderId): Promise<boolean> => {
      // On the press itself, or a blocker stops it. Never this window: the draft is in it.
      const popup = window.open("about:blank", "keeper-mail", "popup,width=520,height=680");
      if (!popup) {
        toast("Your browser stopped the window. Allow pop-ups for Keeper, and try again");
        return false;
      }
      setConnecting(provider);
      try {
        const before = (await client.integrations.mail.accounts(orgId)).accounts.find((a) => a.provider === provider)?.connectedAt ?? null;
        const pkce = await createPkce();
        const { authorizeUrl } = await client.integrations.mail.connect(orgId, provider, { codeChallenge: pkce.challenge, appOrigin: window.location.origin });
        rememberConnect({ orgId, provider: mailConnectKey(provider), verifier: pkce.verifier }, new Date());
        popup.location.href = authorizeUrl;
        const deadline = Date.now() + 10 * 60_000;
        let closedAt: number | null = null;
        while (here.current && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 1500));
          const fresh = await client.integrations.mail.accounts(orgId).catch(() => null);
          const account = fresh?.accounts.find((a) => a.provider === provider);
          // By this attempt: connecting again must not count the old connection.
          if (fresh && account?.status === "active" && account.connectedAt !== before) {
            qc.setQueryData(qk.mailAccounts(orgId), fresh);
            return true;
          }
          if (popup.closed) {
            closedAt ??= Date.now();
            if (Date.now() - closedAt > 5000) break;
          }
        }
        void qc.invalidateQueries({ queryKey: qk.mailAccounts(orgId) });
        return false;
      } catch {
        popup.close();
        toast(`Couldn't start connecting ${MAIL_NAMES[provider]}`);
        return false;
      } finally {
        setConnecting(null);
      }
    },
    [client, orgId, qc, toast],
  );
  return { connect, connecting };
}

export function useDisconnectMail(orgId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  return React.useCallback(
    async (provider: MailProviderId) => {
      try {
        const { revoked } = await client.integrations.mail.disconnect(orgId, provider);
        toast(disconnectedNote(provider, revoked));
      } catch {
        toast(`Couldn't disconnect ${MAIL_NAMES[provider]}`);
      } finally {
        void qc.invalidateQueries({ queryKey: qk.mailAccounts(orgId) });
      }
    },
    [client, orgId, qc, toast],
  );
}

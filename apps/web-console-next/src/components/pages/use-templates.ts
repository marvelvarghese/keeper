"use client";

// KR-7: the workspace's templates, marking a page, and using one. A use is
// online only (it copies on the server, up to 200 pages): it is not an
// outbox op, and it opens the copy when it lands.

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { PublicPage } from "@saas/contracts/pages";
import type { PublicTemplate } from "@saas/contracts/templates";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { templateToast, templateUseError, withTemplateMark } from "@/lib/templates";

export function useTemplates(orgId: string, enabled = true) {
  const { client } = useSession();
  return useQuery<PublicTemplate[], Error>({
    queryKey: qk.templates(orgId),
    queryFn: async () => (await client.templates.list(orgId)).templates,
    enabled,
    staleTime: 60_000,
  });
}

export function useTemplateActions(orgId: string, slug: string) {
  const { client } = useSession();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);

  /** Mark or unmark `page`; the list shows it at once and is put right if the server says no. */
  const setMarked = React.useCallback(
    async (page: PublicPage, marked: boolean, by: string): Promise<boolean> => {
      const key = qk.templates(orgId);
      const before = queryClient.getQueryData<PublicTemplate[]>(key);
      queryClient.setQueryData<PublicTemplate[]>(key, (list) => withTemplateMark(list, page, marked, new Date(), by));
      try {
        if (marked) await client.templates.mark(orgId, page.id);
        else await client.templates.unmark(orgId, page.id);
        toast(templateToast(marked));
        return true;
      } catch {
        queryClient.setQueryData(key, before);
        toast("Couldn't change that. Try again.");
        return false;
      } finally {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
    [client, orgId, queryClient, toast],
  );

  /** Make a page from a template under `parentId` (or at the top) and open it. */
  const fromTemplate = React.useCallback(
    async (templateId: string, parentId: string | null = null): Promise<PublicPage | null> => {
      if (busy) return null;
      setBusy(true);
      try {
        const made = await client.templates.use(orgId, templateId, parentId ? { parentId } : {}, { idempotencyKey: crypto.randomUUID() });
        await queryClient.invalidateQueries({ queryKey: qk.pages(orgId) });
        router.push(pagePath(slug, made.page.id));
        return made.page;
      } catch (err) {
        toast(templateUseError((err as { status?: number }).status));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, client, orgId, queryClient, router, slug, toast],
  );

  return { setMarked, fromTemplate, busy };
}

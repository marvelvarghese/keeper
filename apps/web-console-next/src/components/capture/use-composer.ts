"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthUser } from "@saas/contracts/auth";
import { CHAT_TEXT_MAX_LENGTH } from "@saas/contracts/chat";
import type { PublicLibraryPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { markUnsent, unsentRegistry } from "@/components/app/use-device-sync";
import { useMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { usePageActions } from "@/components/pages/use-pages";
import { useToast } from "@/components/ui/toast";
import {
  appendNoteToPage,
  noteDateLine,
  noteParts,
  removeNoteFromPage,
  suggestPage,
  type PageNoteDeps,
} from "@/lib/capture";
import { readCaptureAuto } from "@/lib/local-state";
import { pageTitle } from "@/lib/page-tree";
import { quickNoteLines } from "@/lib/quick-note";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { APP_SCHEMA_VERSION } from "@/lib/schema-version";
import { useSession } from "@/lib/session";

/** How many pages "Another page" lists at once. */
const SHOWN = 8;

export type ComposerChoice = "suggest" | "new" | "other";
type Choice = ComposerChoice;

/** What a composer starts with: words typed in the box go on in the dialog (KL-3). */
export interface ComposerDraft {
  text: string;
  ask?: boolean;
  choice?: ComposerChoice;
}

function online(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/**
 * A note being written and where it goes (KP-10), or a question (KZ-2): what
 * the New note dialog and the box on a wide screen (KL-3) share. `onDone`
 * once it is saved or asked.
 */
export function useComposer({ open, draft = null, onDone }: { open: boolean; draft?: ComposerDraft | null; onDone: () => void }) {
  const router = useRouter();
  const { client } = useSession();
  const qc = useQueryClient();
  const { workspace, openChat } = useFrame();
  const orgId = workspace.id;
  const { toast } = useToast();
  const actions = usePageActions(orgId, workspace.slug);

  const [text, setText] = React.useState("");
  // KZ-2, KL-3: Write or Ask, over the same words.
  const canAsk = useMeetingPrefs(orgId).data?.workspace?.aiChat !== false;
  const [chosenAsk, setAsk] = React.useState(false);
  const ask = chosenAsk && canAsk;
  const [choice, setChoice] = React.useState<Choice | null>(null);
  const [otherId, setOtherId] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState("");
  const [auto, setAuto] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // A fresh composer each time it opens; the switch is the device's.
  const draftRef = React.useRef(draft);
  draftRef.current = draft;
  const reset = React.useCallback((from: ComposerDraft | null = null) => {
    setText(from?.text ?? "");
    setAsk(from?.ask ?? false);
    setChoice(from?.choice ?? null);
    setOtherId(null);
    setFilter("");
    setError(null);
    setAuto(readCaptureAuto());
  }, []);
  React.useEffect(() => {
    if (open) reset(draftRef.current);
  }, [open, reset]);

  // The pages a note can go to: the hundred edited most recently. Asked
  // afresh each time the composer opens, so a page made a moment ago (the
  // last note's new page, say) can be suggested for the next note; the last
  // answer shows meanwhile.
  const library = useQuery({
    queryKey: [...qk.pages(orgId), "library", "capture"],
    queryFn: () => client.pages.library(orgId, { sort: "edited", limit: 100 }),
    enabled: open,
    staleTime: 0,
  });
  const pages = React.useMemo<PublicLibraryPage[]>(
    () => (library.data?.pages ?? []).filter((p) => p.trashedAt === null),
    [library.data],
  );

  const parts = React.useMemo(() => noteParts(text), [text]);
  const suggestion = React.useMemo(() => suggestPage(text, pages), [text, pages]);
  const empty = text.trim() === "";

  // What is chosen: the member's pick, else the suggestion (when the switch
  // is on and there is one), else a new page.
  let dest: Choice = choice ?? (auto && suggestion ? "suggest" : "new");
  if (dest === "suggest" && !suggestion) dest = "new";
  const other = otherId ? (pages.find((p) => p.id === otherId) ?? null) : null;
  const target = dest === "suggest" ? (suggestion?.page ?? null) : dest === "other" ? other : null;

  const shown = React.useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = q ? pages.filter((p) => pageTitle(p).toLowerCase().includes(q)) : pages;
    return list.slice(0, SHOWN);
  }, [pages, filter]);

  const saveLabel = target ? `Add to ${pageTitle(target)}` : dest === "other" ? "Choose a page" : "Save as a new page";
  const canSave = !empty && !busy && (dest !== "other" || other !== null);

  /** What changing a page's document needs, for the person signed in. */
  const depsFor = (userId: string): PageNoteDeps => {
    const registry = unsentRegistry(userId, orgId);
    return {
      userId,
      orgId,
      load: async (pageId) => (await client.pages.getDoc(orgId, pageId)).state,
      save: (pageId, update, stateVector) =>
        client.pages.saveDoc(orgId, pageId, { update, stateVector, schemaVersion: APP_SCHEMA_VERSION }),
      markUnsent: (pageId) => markUnsent(registry, pageId, true),
      online,
    };
  };

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      if (!target) {
        const page = await actions.create(null, { open: false, title: parts.title, lines: parts.lines });
        if (!page) return; // the page actions said why
        onDone();
        toast("Saved as a new page", {
          action: { label: "Open", onSelect: () => router.push(pagePath(workspace.slug, page.id)) },
          secondAction: { label: "Undo", onSelect: () => void actions.trash(page) },
        });
        return;
      }
      const userId = qc.getQueryData<AuthUser>(qk.profile())?.id ?? null;
      if (!userId) {
        setError("Couldn't save the note. Try again in a moment.");
        return;
      }
      const deps = depsFor(userId);
      const title = pageTitle(target);
      const pageId = target.id;
      const lines = quickNoteLines(text);
      const result = await appendNoteToPage(deps, pageId, lines, { heading: noteDateLine(new Date()) });
      if (result.status === "unavailable") {
        setError(`${title} isn't on this device yet. Save the note as a new page, or try again when you're online.`);
        return;
      }
      onDone();
      const undo = async () => {
        const done = await removeNoteFromPage(deps, pageId, result.blockIds).catch(() => false);
        toast(done ? `Removed from ${title}` : "Couldn't undo that");
      };
      toast(result.status === "sent" ? `Added to ${title}` : `Kept on this device. It goes to ${title} when you're back online.`, {
        action: { label: "Open", onSelect: () => router.push(pagePath(workspace.slug, pageId)) },
        secondAction: { label: "Undo", onSelect: () => void undo() },
      });
    } catch {
      setError(target ? `Couldn't add to ${pageTitle(target)}. Your note is still here.` : "Couldn't save the note. It is still here.");
    } finally {
      setBusy(false);
    }
  };

  const question = text.trim();
  const canSend = question !== "" && question.length <= CHAT_TEXT_MAX_LENGTH;
  const send = () => {
    if (!canSend) return;
    onDone();
    openChat({ question, scope: { kind: "all" } });
  };

  return {
    text, setText, empty, ask, setAsk, canAsk, parts,
    dest, setChoice, suggestion, other, otherId, setOtherId, filter, setFilter, shown, pages, library, target,
    auto, setAuto, busy, error, saveLabel, canSave, save, canSend, send, reset,
  };
}

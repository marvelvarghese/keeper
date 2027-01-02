"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { createPortal, flushSync } from "react-dom";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Check, ChevronLeft, Download, FileText, FolderInput, Hash, History, ImagePlus, LayoutTemplate, Link2, Mail, MessageSquare, MoreHorizontal, Repeat, SlidersHorizontal, SmilePlus, Star, Trash2 } from "lucide-react";
import type { GetPageResponse, PublicPage } from "@saas/contracts/pages";
import type { PublicChatPrompt } from "@saas/contracts/chat";
import { SidePanel, useBeside, useCardPlace, usePlaceHash, useSidePanel } from "@/components/app/beside";
import { useFrame } from "@/components/app/frame-context";
import { useChatPrompts } from "@/components/chat/use-prompts";
import { useMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { promptScope } from "@/lib/chat/prompts";
import type { PageEditorHandle, PageEditorProps } from "@/components/editor/page-editor";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Letter } from "@/components/phone/letter";
import { MoreGlyph } from "@/components/phone/more-glyph";
import { usePhone } from "@/components/phone/use-phone";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { seriesKeyOf } from "@/lib/meetings/note-posts";
import { appName } from "@/lib/app-config";
import { cn } from "@/lib/cn";
import { parseCover } from "@/lib/covers";
import type { DocSyncStatus, ReadOnlyReason } from "@/lib/doc-sync";
import { SCHEMA_TOO_NEW_MESSAGE } from "@/lib/schema-version";
import { pageTitle } from "@/lib/page-tree";
import { qk } from "@/lib/query-keys";
import { pageIdFromPath, pagePath, workspaceHomePath, workspaceMeetingsPath } from "@/lib/routes";
import { callPage, onPageCall } from "@/lib/phone/page-call";
import { LiveTranscriptStore } from "@/lib/meetings/live-transcript";
import { canPurgePages } from "@/lib/roles";
import { formatAgo } from "@/lib/relative-time";
import { useSession } from "@/lib/session";
import { scalePhoto } from "@/lib/meetings/photo";
import { MeetingBar, meetingRests, TranscriptPanel } from "@/components/meetings/meeting-panel";
import { stampFromHref } from "@/lib/meetings/stamps";
import { useMeetingByPage } from "@/components/meetings/use-meetings";
import { meetingLine, meetingPeople } from "@/lib/meetings/meeting-line";
import { mayStillBe } from "@/lib/knowledge";
import { MeetingBrief } from "@/components/meetings/meeting-brief";
import { MeetingTasks } from "@/components/meetings/meeting-tasks";
import { NotePostsDialog } from "@/components/meetings/note-posts";
import { SeriesFiling, useMeetingSeries } from "@/components/meetings/series-filing";
import { FollowUpDialog } from "@/components/meetings/follow-up";
import { NotesViewFootnote, NotesViewSwitch, useNotesView } from "@/components/meetings/notes-view";
import { PhoneLiveCard, PhoneMeetingTabs, useHideFoot } from "@/components/meetings/phone-meeting";
import { CoverPicker } from "./cover-picker";
import { CopyDesktopLinkItem } from "./copy-desktop-link";
import { useFiling } from "@/components/meetings/use-filing";
import { isUnfiled } from "@/lib/meetings/filing";
import { MoveToDialog, useCanMove } from "@/components/teamspaces/move-to-dialog";
import { ExportDialog } from "./export-dialog";
import { HeadingRail } from "./heading-rail";
import { ShareButton } from "./share-dialog";
import { usePageAccess } from "./use-sharing";
import { IconPicker } from "./icon-picker";
import { useExpanded, useFavorites, usePage, usePageActions } from "./use-pages";
import { useTemplateActions, useTemplates } from "./use-templates";
import { isTemplate, USE_AS_TEMPLATE_LABEL } from "@/lib/templates";

// The editor (BlockNote, ProseMirror, Mantine, Shiki) is this route's alone.
import { PresenceBar } from "./presence-bar";
import { HistoryPanel } from "./history-panel";
import { CommentsPanel } from "./comments-panel";
import type { PublicPageVersion } from "@saas/contracts/pages";
import type { VersionPreviewProps } from "@/components/editor/version-preview";
import { versionTime } from "@/lib/history";
import { Backlinks } from "./backlinks";
import { Linked } from "@/components/knowledge/linked";
import { DatabaseView } from "@/components/databases/database-view";
import { RowProperties } from "@/components/databases/row-properties";
import type { Present } from "@/lib/room-sync";

const VersionPreview = dynamic<VersionPreviewProps>(() => import("@/components/editor/version-preview"), {
  ssr: false,
  loading: () => <p className="text-sm text-faint">Loading the version…</p>,
});

const PageEditor = dynamic<PageEditorProps>(() => import("@/components/editor/page-editor"), {
  ssr: false,
  loading: () => (
    <div aria-busy className="space-y-3 pt-1">
      <Skeleton className="h-4 w-[85%]" />
      <Skeleton className="h-4 w-[70%]" />
    </div>
  ),
});

/** How long typing in the title gathers before it is saved. */
const TITLE_SAVE_MS = 1000;

/**
 * A page: icon, title, the editor; its breadcrumb, save state, favourite
 * star and "…" menu in the top bar. A page in the trash opens read-only with
 * one line and Restore / Delete for good.
 */
export function PageScreen({ pageId: fromRoute }: { pageId: string }) {
  // The address, not the route's params: offline, the service worker may
  // answer with another page's cached document (KN-2, risk KN-B).
  const pageId = pageIdFromPath(usePathname() ?? "") ?? fromRoute;
  const { workspace, topbar } = useFrame();
  const orgId = workspace.id;
  const qc = useQueryClient();
  const q = usePage(orgId, pageId);
  const { expandAll } = useExpanded(orgId);

  // Opening a page records the visit: Home's "Recently visited" is stale now.
  // And the sidebar shows where the page is.
  const loadedId = q.data?.page.id;
  const crumbs = q.data?.breadcrumb;
  React.useEffect(() => {
    if (!loadedId) return;
    void qc.invalidateQueries({ queryKey: qk.recents(orgId), refetchType: "none" });
  }, [loadedId, orgId, qc]);
  React.useEffect(() => {
    if (crumbs && crumbs.length > 0) expandAll(crumbs.map((c) => c.id));
  }, [crumbs, expandAll]);

  // KL-1: the tab is the main card's; a page beside it has its name in its own bar.
  const beside = useCardPlace() !== null;
  const title = q.data && !beside ? pageTitle(q.data.page) : null;
  // The tab says the page's title. Next writes the route's static title
  // ("Page") on navigation, possibly after this effect, so keep it while here.
  React.useEffect(() => {
    if (!title) return;
    const want = `${title} · ${appName()}`;
    const apply = () => {
      if (document.title !== want) document.title = want;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => observer.disconnect();
  }, [title]);

  if (q.isLoading) {
    return (
      <Column>
        <Skeleton className="mb-4 h-10 w-2/3" />
        <Skeleton className="mt-6 h-4 w-[85%]" />
        <Skeleton className="mt-3 h-4 w-[60%]" />
      </Column>
    );
  }
  const missing = q.error?.code === "not_found" || q.error?.code === "forbidden";
  if (!q.data && q.fetchStatus === "paused") {
    // Offline, and this device never kept the page's record (KN-2).
    return (
      <Column>
        <p className="text-faint">Not available offline</p>
      </Column>
    );
  }
  // A record kept on the device stands in while the server is out of reach;
  // an answer about the page itself (gone, not yours) never does.
  if (missing || !q.data) {
    return (
      <Column>
        <p className="text-muted-foreground">{missing ? "This page doesn't exist." : "Couldn't load this page."}</p>
        <Button asChild variant="secondary" className="mt-3">
          <Link href={workspaceHomePath(workspace.slug)}>Go home</Link>
        </Button>
      </Column>
    );
  }
  return <LoadedPage key={pageId} data={q.data} topbar={topbar} />;
}

function Column({ children, hasCover = false, className }: { children: React.ReactNode; hasCover?: boolean; className?: string | undefined }) {
  return (
    <div
      className={cn(
        "page-column mx-auto w-full max-w-[900px] px-6 pb-40 md:px-[var(--page-pad,clamp(48px,calc(50%-180px),96px))]",
        className,
        hasCover ? "pt-8" : "pt-10 md:pt-[var(--page-top,80px)]",
      )}
    >
      {children}
    </div>
  );
}

function LoadedPage({
  data,
  topbar,
}: {
  data: GetPageResponse;
  topbar: { title: HTMLElement | null; actions: HTMLElement | null };
}) {
  const { workspace, user, guest, openChat } = useFrame();
  // KH-5: the chat's prompts in the slash menu, where the member has a chat.
  const canChat = useMeetingPrefs(workspace.id).data?.workspace?.aiChat !== false && guest === null;
  const prompts = useChatPrompts(workspace.id, canChat);
  const onPrompt = React.useCallback((prompt: PublicChatPrompt) => openChat({ question: prompt.text, scope: promptScope(prompt, data.page.id) }), [openChat, data.page.id]);
  // KS-8: a guest's comments follow the page's own access (a view grant
  // reads only); a member's, their workspace role as before.
  const guestAccess = usePageAccess(workspace.id, data.page.id, guest !== null);
  const guestComments = ["comment", "edit", "full"].includes(guestAccess.data?.level ?? "none");
  const router = useRouter();
  const { page, breadcrumb } = data;
  const actions = usePageActions(workspace.id, workspace.slug);
  const trashed = page.trashedAt !== null;
  const [forbidden, setForbidden] = React.useState(false);
  // KB-1: the page was written by a newer version of the app than this tab.
  const [schemaTooNew, setSchemaTooNew] = React.useState(false);
  const [status, setStatus] = React.useState<DocSyncStatus | null>(null);
  const editorRef = React.useRef<PageEditorHandle>(null);
  // KC-3: who else is in the page's live room.
  const [present, setPresent] = React.useState<Present[]>([]);
  // KC-5: the history panel, and the version shown read-only in place of the editor.
  const [historyOpen, setHistoryOpen] = React.useState(false);
  // KC-7: the comments panel; every role but billing admin comments, on a page not in the trash.
  const [commentsOpen, setCommentsOpen] = React.useState(false);
  const closeComments = React.useCallback(() => setCommentsOpen(false), []);
  const [preview, setPreview] = React.useState<{ version: PublicPageVersion; state: Uint8Array } | null>(null);
  const [confirmRestore, setConfirmRestore] = React.useState(false);
  const historyQc = useQueryClient();
  const { client: historyClient } = useSession();
  const { toast: historyToast } = useToast();
  const closeHistory = React.useCallback(() => {
    setHistoryOpen(false);
    setPreview(null);
  }, []);
  const chooseVersion = React.useCallback(
    async (version: PublicPageVersion) => {
      try {
        const got = await historyClient.pages.getVersion(workspace.id, page.id, version.id);
        setPreview({ version: got.version, state: got.state });
      } catch {
        historyToast("Couldn’t open that version");
      }
    },
    [historyClient, workspace.id, page.id, historyToast],
  );
  const restorePreview = React.useCallback(async () => {
    if (!preview) return;
    try {
      await historyClient.pages.restoreVersion(workspace.id, page.id, preview.version.id);
    } catch {
      historyToast("Couldn’t restore that version");
      return;
    }
    closeHistory();
    await historyQc.invalidateQueries({ queryKey: ["page-versions", workspace.id, page.id] });
    // The room brings the restore to this tab; a pull makes sure without it.
    await editorRef.current?.refresh();
  }, [preview, historyClient, workspace.id, page.id, closeHistory, historyQc, historyToast]);
  const editable = !trashed && !forbidden && !schemaTooNew;
  const hasCover = parseCover(page.cover).kind !== "none";

  const onStatus = React.useCallback((s: DocSyncStatus) => setStatus(s), []);
  const qc = useQueryClient();
  const onReadOnly = React.useCallback(
    (reason: ReadOnlyReason) => {
      if (reason === "forbidden") setForbidden(true);
      else if (reason === "schema") setSchemaTooNew(true);
      else void qc.invalidateQueries({ queryKey: qk.page(workspace.id, page.id) });
    },
    [qc, workspace.id, page.id],
  );
  const onCreateSubpage = React.useCallback(async () => {
    const child = await actions.create(page.id, { open: false });
    return child ? { id: child.id, href: pagePath(workspace.slug, child.id) } : null;
  }, [actions, page.id, workspace.slug]);
  const onSubpageLinked = React.useCallback((href: string) => router.push(href), [router]);
  // KD-5: "Database" in the slash menu makes a database inside this page.
  const onCreateDatabase = React.useCallback(async () => {
    try {
      const { page: created } = await historyClient.databases.create(workspace.id, { parentId: page.id });
      void qc.invalidateQueries({ queryKey: qk.pages(workspace.id) });
      return { id: created.id, href: pagePath(workspace.slug, created.id) };
    } catch {
      historyToast("Couldn't make a database");
      return null;
    }
  }, [historyClient, qc, historyToast, workspace.id, workspace.slug, page.id]);
  // KD-10: "Database – inline" makes an inline database inside this page.
  const onCreateInlineDatabase = React.useCallback(async () => {
    try {
      const { page: created } = await historyClient.databases.create(workspace.id, { parentId: page.id, inline: true });
      const { database } = await historyClient.databases.get(workspace.id, created.id);
      void qc.invalidateQueries({ queryKey: qk.pages(workspace.id) });
      return { databaseId: created.id, viewId: database.views[0]?.id ?? "" };
    } catch {
      historyToast("Couldn't make a database");
      return null;
    }
  }, [historyClient, qc, historyToast, workspace.id, page.id]);
  const isDatabase = page.kind === "database";
  // KX-2: a follow-up drafted from the page's notes, for members.
  const [followUpOpen, setFollowUpOpen] = React.useState(false);
  const onFollowUp = trashed || guest || isDatabase ? null : () => setFollowUpOpen(true);

  // KG-5: a page that holds a meeting shows the meeting bar and the transcript.
  const meetingQ = useMeetingByPage(workspace.id, page.id);
  const meeting = meetingQ.data ?? null;
  const [hasNotes, setHasNotes] = React.useState(false);
  const [transcriptOpen, setTranscriptOpen] = React.useState(false);
  const inSecondCard = useCardPlace() !== null;
  // KZ-20: the pencil at a phone's foot, on a page that can be written on.
  const canWrite = editable && !isDatabase && !preview && !inSecondCard;
  React.useEffect(() => {
    if (!canWrite) return;
    document.documentElement.dataset.canWrite = "";
    const off = onPageCall("write", () => {
      // KZ-21: from the transcript, back to the notes: what is hidden takes no words.
      flushSync(() => setTranscriptOpen(false));
      editorRef.current?.focusEnd();
    });
    return () => {
      delete document.documentElement.dataset.canWrite;
      off();
    };
  }, [canWrite]);
  // KL-1: one the person did not ask for never takes the second card from what is there.
  const openedItself = React.useRef(false);
  const showTranscript = React.useCallback((itself: boolean) => {
    openedItself.current = itself;
    setTranscriptOpen(true);
  }, []);
  // KG-26: a time Enhance wrote ("[00:41]") is a `#t=00:41` link: it opens the
  // transcript at that moment instead of changing the address.
  const [jump, setJump] = React.useState<{ ms: number; at: number } | null>(null);
  const pageColumn = React.useRef<HTMLDivElement>(null);
  const isMeetingPage = meeting !== null;
  // KX-5: a recurring meeting goes where the last one was filed.
  const series = useMeetingSeries(workspace.id, meeting, page, guest === null);
  // KX-6: its notes posted to Slack each time; for whoever made both it and its page.
  const seriesKey = guest === null && meeting?.createdBy === user?.id && page.createdBy === user?.id ? seriesKeyOf(meeting?.calendarEvent) : null;
  const [notePostsOpen, setNotePostsOpen] = React.useState(false);
  // KP-16: once Enhance has written, the Enhanced / My notes switch.
  const notesScope = React.useRef<HTMLDivElement>(null);
  const notesView = useNotesView(workspace.id, meeting, notesScope, "[data-notes-scope]");
  React.useEffect(() => {
    const root = pageColumn.current;
    if (!root || !isMeetingPage) return;
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a[href^='#t=']");
      const ms = stampFromHref(link?.getAttribute("href"));
      if (ms === null) return;
      event.preventDefault();
      event.stopPropagation();
      showTranscript(false);
      setJump({ ms, at: Date.now() });
    };
    root.addEventListener("click", onClick, true);
    return () => root.removeEventListener("click", onClick, true);
  }, [isMeetingPage, showTranscript]);
  // KG-27: a link to the meeting at a moment (a to-do's "From …") arrives with
  // `#t=mm:ss` in the address: open the transcript there.
  // KH-3: a source of the chat about the page already open changes only the fragment.
  usePlaceHash(isMeetingPage, (hash) => {
    const ms = stampFromHref(hash);
    if (ms === null) return;
    showTranscript(false);
    setJump({ ms, at: Date.now() });
  });
  // KG-7: the live transcript, one store per meeting; the bar's recording
  // writes it, the panel reads it. The panel opens when this tab starts
  // recording.
  const meetingId = meeting?.id;
  const liveStore = React.useMemo(() => new LiveTranscriptStore(), [meetingId]);
  const setRecording = useCardPlace()?.setRecording;
  React.useEffect(() => {
    let was = liveStore.getSnapshot().recordingHere;
    return liveStore.subscribe(() => {
      const now = liveStore.getSnapshot().recordingHere;
      if (now && !was) showTranscript(true);
      if (now !== was) setRecording?.(now);
      was = now;
    });
  }, [liveStore, showTranscript, setRecording]);
  const refreshDoc = React.useCallback(async () => {
    await editorRef.current?.refresh();
  }, []);
  // The transcript opens by itself when it becomes ready while the page is open.
  const meetingState = meeting?.state;
  // KZ-2: on a phone the meeting's bar is the foot of its page.
  // KZ-21: once its notes are written it has the foot of any page.
  const phone = usePhone();
  useHideFoot(meeting !== null && !inSecondCard && !meetingRests(meeting));
  const lastState = React.useRef(meetingState);
  React.useEffect(() => {
    if (lastState.current && lastState.current !== "ready" && meetingState === "ready") showTranscript(true);
    lastState.current = meetingState;
  }, [meetingState, showTranscript]);
  // KG-7: …and once when the page finds its meeting recording (a reload, or
  // another tab or device records it): the stored segments, then live.
  const openedWhileRecording = React.useRef(false);
  React.useEffect(() => {
    if (meetingState !== "recording" || openedWhileRecording.current) return;
    openedWhileRecording.current = true;
    showTranscript(true);
  }, [meetingState, showTranscript]);
  const closeTranscript = React.useCallback(() => setTranscriptOpen(false), []);

  // KL-1: where the page's side panels are drawn: in the second card, or over
  // this page when it is the one in the second card.
  const commentsSlot = useSidePanel(commentsOpen, closeComments);
  const historySlot = useSidePanel(historyOpen, closeHistory);
  const transcriptSlot = useSidePanel(transcriptOpen && meeting !== null && !phone, closeTranscript, () => openedItself.current);
  // KZ-21: on a phone the transcript is in the page, in place of the notes.
  const transcriptHere = phone && transcriptOpen && meeting !== null && !preview;
  const { canOpen: canOpenBeside } = useBeside();
  const onOpenPage = React.useCallback(
    (to: { pageId: string; hash: string }, event: { metaKey: boolean; ctrlKey: boolean }) => {
      // The frame opens that one in the other card, on the click that follows.
      if ((event.metaKey || event.ctrlKey) && canOpenBeside()) return;
      router.push(pagePath(workspace.slug, to.pageId) + to.hash);
    },
    [canOpenBeside, router, workspace.slug],
  );

  const transcript = meeting ? (
    <TranscriptPanel
      orgId={workspace.id}
      meeting={meeting}
      live={liveStore}
      jump={jump}
      editable={editable && !guest}
      onClose={closeTranscript}
    />
  ) : null;

  return (
    <>
      {topbar.title
        ? createPortal(<Breadcrumb page={page} crumbs={breadcrumb} saveState={meeting ? saveStateWord(status) : null} backOnPhone={meeting !== null} inMeetings={meeting !== null && !guest && isUnfiled(page)} />, topbar.title)
        : null}
      {topbar.actions
        ? createPortal(
            <PageActions
              page={page}
              present={present}
              onHistory={() => {
                setCommentsOpen(false);
                setHistoryOpen((open) => !open);
              }}
              historyOpen={historyOpen}
              onComments={() => {
                setHistoryOpen(false);
                setCommentsOpen((open) => !open);
              }}
              commentsOpen={commentsOpen}
              onFollowUp={onFollowUp}
              onStopFiling={series.filedHere ? () => void series.forget() : null}
              onPostNotes={seriesKey ? () => setNotePostsOpen(true) : null}
              onMeeting={meeting && !preview ? () => window.setTimeout(() => callPage("meeting"), 60) : null}
            />,
            topbar.actions,
          )
        : null}
      {seriesKey ? <NotePostsDialog series={seriesKey} open={notePostsOpen} onOpenChange={setNotePostsOpen} /> : null}
      {onFollowUp ? <FollowUpDialog page={page} open={followUpOpen} onOpenChange={setFollowUpOpen} /> : null}
      <div className="flex min-h-full">
        <div ref={pageColumn} className={cn("min-w-0 flex-1", meeting && "flex flex-col")}>
          {!isDatabase && !preview ? <HeadingRail scope={notesScope} /> : null}
          {hasCover ? <PageCover page={page} editable={editable} /> : null}
          <Column hasCover={hasCover} className={meeting ? "flex flex-1 flex-col pb-0" : undefined}>
            {trashed ? <TrashedBanner page={page} /> : null}
            {schemaTooNew && !trashed ? <SchemaTooNewBanner /> : null}
            <PageHeader
              page={page}
              editable={editable}
              onEnter={() => editorRef.current?.focusStart()}
              subline={meeting ? meetingLine(meeting, new Date(), user?.email, !phone) : null}
              who={meeting && phone ? meetingPeople(meeting, user?.email) : []}
              section={page.kind !== "page" ? null : breadcrumb.length > 0 ? pageTitle(breadcrumb[breadcrumb.length - 1]!) : ""}
            />
            {!meeting && page.kind !== "row" ? <Backlinks orgId={workspace.id} slug={workspace.slug} pageId={page.id} /> : null}
            {status === "too-large" ? (
              <p className="mb-4 text-sm text-faint">This page is too large to save more changes.</p>
            ) : null}
            {notesView.show ? <NotesViewSwitch view={notesView.view} onChange={notesView.setView} className="mb-4 max-md:hidden md:w-fit" /> : null}
            {meeting ? (
              <PhoneMeetingTabs
                enhanced={notesView.show}
                view={notesView.view}
                onView={notesView.setView}
                transcriptOpen={transcriptOpen}
                recording={meetingState === "recording"}
                onTranscript={(open) => (open ? showTranscript(false) : closeTranscript())}
              />
            ) : null}
            {meeting?.state === "idle" && !guest && !preview && mayStillBe(meeting, new Date()) ? (
              <MeetingBrief about={meeting.calendarEvent ?? { title: page.title }} pageId={page.id} className="mb-6 border-b border-border pb-5" />
            ) : null}
            {!preview ? <SeriesFiling series={series} /> : null}
            {notesView.css ? <style>{notesView.css}</style> : null}
            {preview ? (
              <div
                role="status"
                className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[6px] bg-hover px-3 py-2 text-sm"
              >
                <span className="text-foreground">Viewing {versionTime(new Date(preview.version.createdAt))}</span>
                {editable ? (
                  <button
                    type="button"
                    onClick={() => setConfirmRestore(true)}
                    className="font-medium text-accent-foreground underline-offset-2 hover:underline"
                  >
                    Restore
                  </button>
                ) : null}
                <button type="button" onClick={() => setPreview(null)} className="text-muted-foreground hover:text-foreground">
                  Close
                </button>
              </div>
            ) : null}
            {preview ? <VersionPreview orgId={workspace.id} state={preview.state} /> : null}
            <ConfirmDialog
              open={confirmRestore}
              onOpenChange={setConfirmRestore}
              title="Restore this version?"
              description="The current page is kept in history."
              confirmLabel="Restore"
              onConfirm={restorePreview}
            />
            {page.kind === "row" && page.databaseId ? (
              <RowProperties orgId={workspace.id} databaseId={page.databaseId} rowId={page.id} title={page.title} editable={editable} className="mb-6 border-b border-border pb-4" />
            ) : null}
            {page.kind === "row" ? <Linked orgId={workspace.id} slug={workspace.slug} rowId={page.id} title={page.title} editable={editable} /> : null}
            {isDatabase ? (
              <DatabaseView orgId={workspace.id} slug={workspace.slug} databaseId={page.id} editable={editable} />
            ) : null}
            {/* The editor stays mounted under a preview, so the live room and unsaved edits stay with it. */}
            <div ref={notesScope} data-notes-scope="" hidden={preview !== null || isDatabase || transcriptHere}>
            <PageEditor
              orgId={workspace.id}
              pageId={page.id}
              editable={editable}
              userName={user?.displayName ?? user?.email ?? ""}
              userId={user?.id}
              onStatus={onStatus}
              onReadOnly={onReadOnly}
              prepareUpload={isMeetingPage ? scalePhoto : undefined}
              onCreateSubpage={onCreateSubpage}
              onSubpageLinked={onSubpageLinked}
              onCreateDatabase={onCreateDatabase}
              onCreateInlineDatabase={onCreateInlineDatabase}
              prompts={prompts.data?.prompts}
              onPrompt={canChat ? onPrompt : undefined}
              slug={workspace.slug}
              onOpenPage={onOpenPage}
              handleRef={editorRef}
              onHasText={setHasNotes}
              onPresence={setPresent}
              canComment={!trashed && (guest ? guestComments : workspace.role !== "billing_admin")}
              pageKind={page.kind}
              databaseId={page.databaseId}
            />
            </div>
            {transcriptHere ? transcript : null}
            {notesView.show && !transcriptHere && notesView.view === "enhanced" ? <NotesViewFootnote /> : null}
            {meeting && !guest && notesView.show && !transcriptHere && notesView.view === "enhanced" ? <MeetingTasks key={meeting.id} meeting={meeting} /> : null}
            {meeting ? (
              // KP-18: the bar sits at the foot of the window, however short the notes.
              <div className="sticky bottom-0 z-20 mt-auto">
              <PhoneLiveCard store={liveStore} recording={meetingState === "recording" && !transcriptOpen} onOpen={() => showTranscript(false)} />
              <MeetingBar
                orgId={workspace.id}
                meeting={meeting}
                editable={editable && !guest}
                hasNotes={hasNotes}
                transcriptOpen={transcriptOpen}
                onToggleTranscript={() => (transcriptOpen ? closeTranscript() : showTranscript(false))}
                onEnhanced={async () => {
                  await refreshDoc();
                  notesView.setView("enhanced");
                }}
                indicatorSlot={topbar.title}
                live={liveStore}
                onFollowUp={onFollowUp}
              />
              </div>
            ) : null}
          </Column>
        </div>
        <SidePanel slot={commentsSlot}>
          <CommentsPanel
            orgId={workspace.id}
            pageId={page.id}
            blocks={notesScope}
            me={user?.id ?? null}
            canComment={!trashed && (guest ? guestComments : workspace.role !== "billing_admin")}
            onClose={closeComments}
          />
        </SidePanel>
        <SidePanel slot={historySlot}>
          <HistoryPanel
            orgId={workspace.id}
            pageId={page.id}
            selectedId={preview?.version.id ?? null}
            onSelect={(version) => void chooseVersion(version)}
            onClose={closeHistory}
          />
        </SidePanel>
        {meeting ? <SidePanel slot={transcriptSlot}>{transcript}</SidePanel> : null}
      </div>
    </>
  );
}

// --- Cover banner --------------------------------------------------------------

function PageCover({ page, editable }: { page: PublicPage; editable: boolean }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const { resolvedTheme } = useTheme();
  const actions = usePageActions(workspace.id, workspace.slug);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [imageUrl, setImageUrl] = React.useState<string | null>(null);
  const parsed = parseCover(page.cover);
  const isDark = resolvedTheme === "dark";

  React.useEffect(() => {
    if (parsed.kind !== "file") {
      setImageUrl(null);
      return;
    }
    let cancelled = false;
    setImageUrl(null);
    void client.pages
      .getFile(workspace.id, parsed.fileId)
      .then((res) => {
        if (!cancelled) setImageUrl(res.downloadUrl);
      })
      .catch(() => {
        if (!cancelled) setImageUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [client, workspace.id, parsed.kind, parsed.kind === "file" ? parsed.fileId : null]);

  if (parsed.kind === "none") return null;

  const pickCover = (cover: string | null) => void actions.update(page.id, { cover });

  return (
    <div
      data-testid="page-cover"
      className="page-cover group/cover relative h-[30vh] max-h-[280px] min-h-[140px] w-full overflow-hidden bg-hover"
    >
      {parsed.kind === "preset" ? (
        <div
          className="h-full w-full"
          style={{ background: isDark ? parsed.spec.dark : parsed.spec.light }}
        />
      ) : imageUrl ? (
        <img src={imageUrl} alt="" className="h-full w-full object-cover" />
      ) : null}

      {editable ? (
        <div
          className={cn(
            "absolute bottom-3 right-3 z-10 flex items-center gap-1.5 transition-opacity",
            pickerOpen
              ? "opacity-100"
              : "opacity-0 focus-within:opacity-100 group-hover/cover:opacity-100 [@media(pointer:coarse)]:opacity-100",
          )}
        >
          <CoverPicker
            orgId={workspace.id}
            pageId={page.id}
            cover={page.cover}
            onPick={pickCover}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            align="end"
          >
            <button
              type="button"
              className="inline-flex h-7 items-center rounded-[4px] border border-border bg-background/90 px-2.5 text-xs touch:h-9 touch:px-3 touch:text-sm font-medium text-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-background"
            >
              Change cover
            </button>
          </CoverPicker>
          <button
            type="button"
            onClick={() => pickCover(null)}
            className="inline-flex h-7 items-center rounded-[4px] border border-border bg-background/90 px-2.5 text-xs touch:h-9 touch:px-3 touch:text-sm font-medium text-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-background"
          >
            Remove
          </button>
        </div>
      ) : null}
    </div>
  );
}

// --- Header: icon and title ----------------------------------------------------

function PageHeader({ page, editable, onEnter, subline = null, who = [], section = null }: { page: PublicPage; editable: boolean; onEnter: () => void; subline?: string | null; /** KZ-21: who is at the meeting, as letters before that line, on a phone. */ who?: readonly string[]; /** The page it is in, for a phone's line under the title; null for no such line. */ section?: string | null }) {
  const { workspace } = useFrame();
  const actions = usePageActions(workspace.id, workspace.slug);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [coverPickerOpen, setCoverPickerOpen] = React.useState(false);
  const [title, setTitle] = React.useState(page.title);
  const saved = React.useRef(page.title);
  // What is typed, read by `save` (not the DOM: under StrictMode a ref is
  // detached before the unmount effect runs, and an empty read would save "").
  const typed = React.useRef(page.title);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const field = React.useRef<HTMLTextAreaElement>(null);

  // The server's title, when it changes from elsewhere and is not being typed.
  React.useEffect(() => {
    if (document.activeElement !== field.current && timer.current === null) {
      setTitle(page.title);
      saved.current = page.title;
      typed.current = page.title;
    }
  }, [page.title]);

  const save = React.useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const next = typed.current;
    if (next === saved.current) return;
    saved.current = next;
    void actions.update(page.id, { title: next });
  }, [actions, page.id]);

  // Leaving the page saves what was typed.
  React.useEffect(() => () => save(), [save]);

  // The field grows with its text: no scrollbar, no jump.
  React.useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  const pickIcon = (icon: string | null) => void actions.update(page.id, { icon });
  const pickCover = (cover: string | null) => void actions.update(page.id, { cover });
  const hasCover = parseCover(page.cover).kind !== "none";
  // KZ-20: a phone has the icon's tile always, and "Add cover" in the page's menu.
  const phone = usePhone();
  const showAddBar = editable && !phone && (!page.icon || !hasCover);
  React.useEffect(() => (phone && editable ? onPageCall("cover", () => setCoverPickerOpen(true)) : undefined), [phone, editable]);

  return (
    <div className="group/header">
      {page.icon || (phone && !subline && page.kind !== "database") ? (
        <IconPicker icon={page.icon} onPick={pickIcon} open={pickerOpen} onOpenChange={(o) => editable && setPickerOpen(o)}>
          <button
            type="button"
            aria-label={page.icon ? "Change icon" : "Add icon"}
            disabled={!editable}
            className="page-icon mb-2 flex h-[78px] w-[78px] items-center justify-center rounded-md text-[64px] leading-none transition-colors hover:bg-hover disabled:hover:bg-transparent"
          >
            {page.icon ?? <FileText className="h-[30px] w-[30px]" aria-hidden />}
          </button>
        </IconPicker>
      ) : null}
      {phone && editable && !hasCover ? (
        <CoverPicker orgId={workspace.id} pageId={page.id} cover={page.cover} onPick={pickCover} open={coverPickerOpen} onOpenChange={setCoverPickerOpen}>
          <span className="block h-0" aria-hidden />
        </CoverPicker>
      ) : null}
      {showAddBar ? (
        <div className="mb-1 flex h-7 items-center gap-1">
          {!page.icon ? (
            <IconPicker icon={null} onPick={pickIcon} open={pickerOpen} onOpenChange={setPickerOpen}>
              <button
                type="button"
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-sm text-faint transition-[opacity,background-color] hover:bg-hover hover:text-muted-foreground",
                  "opacity-0 focus-visible:opacity-100 group-hover/header:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100",
                )}
              >
                <SmilePlus className="h-4 w-4" aria-hidden />
                Add icon
              </button>
            </IconPicker>
          ) : null}
          {!hasCover ? (
            <CoverPicker
              orgId={workspace.id}
              pageId={page.id}
              cover={page.cover}
              onPick={pickCover}
              open={coverPickerOpen}
              onOpenChange={setCoverPickerOpen}
            >
              <button
                type="button"
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-sm text-faint transition-[opacity,background-color] hover:bg-hover hover:text-muted-foreground",
                  "opacity-0 focus-visible:opacity-100 group-hover/header:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100",
                )}
              >
                <ImagePlus className="h-4 w-4" aria-hidden />
                Add cover
              </button>
            </CoverPicker>
          ) : null}
        </div>
      ) : !page.icon && !phone ? (
        <div className="mb-1 h-7" />
      ) : null}
      <textarea
        ref={field}
        rows={1}
        aria-label="Page title"
        placeholder="Untitled"
        value={title}
        readOnly={!editable}
        // A page with no title yet (a new one) starts in its title.
        autoFocus={editable && page.title === ""}
        spellCheck
        onChange={(e) => {
          const next = e.target.value.replace(/\n/g, " ");
          setTitle(next);
          typed.current = next;
          actions.preview(page.id, { title: next });
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(save, TITLE_SAVE_MS);
        }}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
            onEnter();
          }
        }}
        className={cn(
          "page-title block w-full resize-none overflow-hidden bg-transparent text-[32px] font-bold leading-[1.2] text-foreground outline-none placeholder:text-faint",
          // KP-18: a meeting page has the canvas's 42px title and a line under it.
          // KP-21: 28px on a phone, as the canvas's phone artboard has it.
          subline
            ? "mb-2 tracking-[-0.02em] max-md:text-[28px] max-md:leading-[1.1] md:text-[42px] md:leading-[1.08] md:tracking-[-0.025em]"
            : "mb-4 md:text-[42px] md:leading-[1.08] md:tracking-[-0.025em]",
        )}
      />
      {subline ? (
        <p className="page-meta mb-6 text-[15px] text-muted-foreground" data-meeting={phone ? "" : undefined}>
          {who.length > 0 ? (
            <span className="letters">
              {who.slice(0, 4).map((name, i) => (
                <Letter key={i} name={name} size={28} />
              ))}
              <span className="sr-only">{`With ${who.join(", ")}. `}</span>
            </span>
          ) : null}
          <span>{subline}</span>
        </p>
      ) : null}
      {!subline && section !== null ? (
        <p className="page-meta text-[15px] text-muted-foreground md:hidden">{section ? `${section}, edited ${formatAgo(page.updatedAt)}` : `Edited ${formatAgo(page.updatedAt)}`}</p>
      ) : null}
    </div>
  );
}

// --- The top bar ---------------------------------------------------------------

function Breadcrumb({
  page,
  crumbs,
  saveState = null,
  backOnPhone = false,
  inMeetings = false,
}: {
  page: PublicPage;
  crumbs: GetPageResponse["breadcrumb"];
  saveState?: string | null;
  backOnPhone?: boolean;
  /** KG-33: an unfiled meeting: its path starts at Meetings. */
  inMeetings?: boolean;
}) {
  const { workspace } = useFrame();
  // KP-19: on a phone a meeting page's bar goes back — to its parent page, else to Meetings.
  const parent = crumbs[crumbs.length - 1];
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center text-sm">
      {backOnPhone ? (
        <Link
          href={parent ? pagePath(workspace.slug, parent.id) : workspaceMeetingsPath(workspace.slug)}
          className="flex h-10 min-w-0 items-center gap-0.5 pr-2 text-[15px] font-semibold text-muted-foreground sm:hidden"
        >
          <ChevronLeft className="h-5 w-5 shrink-0" aria-hidden />
          <span className="truncate">{parent ? pageTitle(parent) : "Meetings"}</span>
        </Link>
      ) : null}
      {inMeetings ? (
        <>
          <Link
            href={workspaceMeetingsPath(workspace.slug)}
            className="hidden h-6 min-w-0 items-center gap-1.5 rounded-sm px-1.5 text-muted-foreground hover:bg-hover hover:text-foreground sm:flex"
          >
            <CalendarDays className="h-4 w-4 shrink-0 text-faint" aria-hidden />
            Meetings
          </Link>
          <span className="hidden px-0.5 text-faint sm:inline" aria-hidden>
            /
          </span>
        </>
      ) : null}
      {crumbs.map((c) => (
        <React.Fragment key={c.id}>
          <Link
            href={pagePath(workspace.slug, c.id)}
            className="hidden h-6 min-w-0 max-w-[160px] items-center gap-1.5 rounded-sm px-1.5 text-muted-foreground hover:bg-hover hover:text-foreground sm:flex"
          >
            <CrumbIcon icon={c.icon} />
            <span className="truncate">{pageTitle(c)}</span>
          </Link>
          <span className="hidden px-0.5 text-faint sm:inline" aria-hidden>
            /
          </span>
        </React.Fragment>
      ))}
      <span aria-current="page" className={cn("flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-foreground", backOnPhone && "max-sm:hidden")}>
        <CrumbIcon icon={page.icon} />
        <span className="truncate">{pageTitle(page)}</span>
      </span>
      {saveState ? (
        <span className="ml-2 shrink-0 text-[13px] text-muted-foreground" aria-live="polite">
          {saveState}
        </span>
      ) : null}
    </nav>
  );
}

/** KP-18: the meeting page's save state beside its path, as the canvas has it. */
function saveStateWord(status: DocSyncStatus | null): string | null {
  if (status === "saved") return "Saved";
  if (status === "saving" || status === "retrying") return "Saving…";
  return null;
}

function CrumbIcon({ icon }: { icon: string | null }) {
  return icon ? (
    <span className="shrink-0 text-sm leading-none" aria-hidden>
      {icon}
    </span>
  ) : (
    <FileText className="h-4 w-4 shrink-0 text-faint" aria-hidden />
  );
}

// Whether changes are on the server is the top bar's sync indicator (KN-2,
// components/app/sync-indicator.tsx), for every page and the outbox alike.
function PageActions({
  page,
  present,
  onHistory,
  historyOpen,
  onComments,
  commentsOpen,
  onFollowUp,
  onStopFiling,
  onPostNotes,
  onMeeting,
}: {
  page: PublicPage;
  present: Present[];
  onHistory: () => void;
  historyOpen: boolean;
  onComments: () => void;
  commentsOpen: boolean;
  /** KX-2; null where there is none to draft. */
  onFollowUp: (() => void) | null;
  /** KX-5: while every meeting of this series is filed where this one is. */
  onStopFiling: (() => void) | null;
  /** KX-6; null for a meeting that is not one of a series. */
  onPostNotes: (() => void) | null;
  /** KZ-21: what else the meeting has, on a phone; null for a page without one. */
  onMeeting: (() => void) | null;
}) {
  const { workspace, guest } = useFrame();
  const { toast } = useToast();
  const actions = usePageActions(workspace.id, workspace.slug);
  const favorites = useFavorites(workspace.id);
  const isFavorite = (favorites.data ?? []).some((f) => f.page.id === page.id);
  const trashed = page.trashedAt !== null;
  // KR-7: any page (not a row) can be marked a template; the check shows it is.
  const { user } = useFrame();
  const templates = useTemplates(workspace.id, page.kind !== "row" && !guest);
  const templateActions = useTemplateActions(workspace.id, workspace.slug);
  const marked = isTemplate(templates.data, page.id);
  const [exportOpen, setExportOpen] = React.useState(false);
  // KT-3: to the top of a teamspace, or of the workspace's own pages.
  const canMove = useCanMove(page, !trashed && !guest);
  const filing = useFiling();
  const filedMeeting = canMove && !isUnfiled(page) && filing.isMeeting(page);
  const [moveOpen, setMoveOpen] = React.useState(false);
  return (
    <>
      <ExportDialog page={page} open={exportOpen} onOpenChange={setExportOpen} />
      <MoveToDialog page={page} open={moveOpen} onOpenChange={setMoveOpen} />
      <PresenceBar people={present} />
      {/* KS-8: who has access, and sharing it. */}
      {trashed ? null : <ShareButton page={page} />}
      <Tooltip label="Comments">
        <button
          type="button"
          aria-label="Comments"
          aria-pressed={commentsOpen}
          onClick={onComments}
          className="max-md:hidden inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected md:h-7 md:w-7 touch:h-10 touch:w-10"
        >
          <MessageSquare className="h-[18px] w-[18px]" aria-hidden />
        </button>
      </Tooltip>
      <Tooltip label="History">
        <button
          type="button"
          aria-label="History"
          aria-pressed={historyOpen}
          onClick={onHistory}
          className="max-md:hidden inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected md:h-7 md:w-7 touch:h-10 touch:w-10"
        >
          <History className="h-[18px] w-[18px]" aria-hidden />
        </button>
      </Tooltip>
      {trashed || guest ? null : (
        <Tooltip label={isFavorite ? "Remove from favorites" : "Add to favorites"}>
          <button
            type="button"
            data-quiet=""
            aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
            aria-pressed={isFavorite}
            onClick={() => void actions.setFavorite(page, !isFavorite)}
            className="max-md:hidden inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected md:h-7 md:w-7 touch:h-10 touch:w-10"
          >
            <Star className={cn("h-[18px] w-[18px]", isFavorite && "fill-[#F5B400] text-[#F5B400]")} aria-hidden />
          </button>
        </Tooltip>
      )}
      <DropdownMenu>
        <Tooltip label="More">
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="More"
              className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected data-[state=open]:bg-hover md:h-7 md:w-7 touch:h-10 touch:w-10"
            >
              <MoreHorizontal className="h-[18px] w-[18px] max-md:hidden" aria-hidden />
              <span className="md:hidden" aria-hidden>
                <MoreGlyph />
              </span>
            </button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end">
          {/* KZ-20: the header's other buttons, on a phone. */}
          {trashed || guest ? null : (
            <DropdownMenuItem className="md:hidden" onSelect={() => void actions.setFavorite(page, !isFavorite)}>
              <Star className={cn(isFavorite && "fill-current")} aria-hidden />
              {isFavorite ? "Remove from favorites" : "Add to favorites"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className="md:hidden" onSelect={onComments}>
            <MessageSquare aria-hidden />
            Comments
          </DropdownMenuItem>
          <DropdownMenuItem className="md:hidden" onSelect={onHistory}>
            <History aria-hidden />
            History
          </DropdownMenuItem>
          {trashed || guest || parseCover(page.cover).kind !== "none" ? null : (
            <DropdownMenuItem className="md:hidden" onSelect={() => window.setTimeout(() => callPage("cover"), 60)}>
              <ImagePlus aria-hidden />
              Add cover
            </DropdownMenuItem>
          )}
          {onMeeting ? (
            <DropdownMenuItem className="md:hidden" onSelect={onMeeting}>
              <SlidersHorizontal aria-hidden />
              Meeting options
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator className="md:hidden" />
          <DropdownMenuItem
            onSelect={() => {
              void navigator.clipboard
                ?.writeText(`${window.location.origin}${pagePath(workspace.slug, page.id)}`)
                .then(() => toast("Link copied"))
                .catch(() => toast("Couldn't copy the link"));
            }}
          >
            <Link2 aria-hidden />
            Copy link
          </DropdownMenuItem>
          <CopyDesktopLinkItem path={pagePath(workspace.slug, page.id)} />
          {trashed || guest || page.kind === "row" ? null : (
            <DropdownMenuItem
              aria-checked={marked}
              role="menuitemcheckbox"
              onSelect={() => void templateActions.setMarked(page, !marked, user?.id ?? "")}
            >
              <LayoutTemplate aria-hidden />
              <span className="flex-1">{USE_AS_TEMPLATE_LABEL}</span>
              {marked ? <Check className="!text-foreground" aria-label="On" /> : null}
            </DropdownMenuItem>
          )}
          {canMove ? (
            <DropdownMenuItem onSelect={() => setMoveOpen(true)}>
              <FolderInput aria-hidden />
              Move to
            </DropdownMenuItem>
          ) : null}
          {filedMeeting ? (
            <DropdownMenuItem onSelect={() => void filing.toMeetings(page)}>
              <CalendarDays aria-hidden />
              Move to Meetings
            </DropdownMenuItem>
          ) : null}
          {onStopFiling ? (
            <DropdownMenuItem onSelect={onStopFiling}>
              <Repeat aria-hidden />
              Stop filing the others here
            </DropdownMenuItem>
          ) : null}
          {onPostNotes ? (
            <DropdownMenuItem onSelect={onPostNotes}>
              <Hash aria-hidden />
              Post notes to Slack
            </DropdownMenuItem>
          ) : null}
          {onFollowUp ? (
            <DropdownMenuItem onSelect={onFollowUp}>
              <Mail aria-hidden />
              Draft follow-up
            </DropdownMenuItem>
          ) : null}
          {trashed ? null : (
            <DropdownMenuItem onSelect={() => setExportOpen(true)}>
              <Download aria-hidden />
              Export
            </DropdownMenuItem>
          )}
          {trashed || guest ? null : (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem destructive onSelect={() => void actions.trash(page)}>
                <Trash2 aria-hidden />
                Move to trash
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

// --- A page written by a newer app (KB-1) -----------------------------------------

function SchemaTooNewBanner() {
  return (
    <div
      role="status"
      className="mb-8 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-hover px-3 py-2 text-sm"
    >
      <span className="min-w-0 flex-1 text-muted-foreground">{SCHEMA_TOO_NEW_MESSAGE}</span>
      <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  );
}

// --- A page in the trash ---------------------------------------------------------

function TrashedBanner({ page }: { page: PublicPage }) {
  const { workspace } = useFrame();
  const router = useRouter();
  const actions = usePageActions(workspace.id, workspace.slug);
  const canManage = canPurgePages(workspace.role);
  const [confirm, setConfirm] = React.useState(false);
  // A page that went with an enclosing one is restored through that one.
  const root = page.trashedRoot && page.trashedRoot !== page.id ? page.trashedRoot : page.id;

  return (
    <div className="mb-8 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-hover px-3 py-2 text-sm">
      <span className="min-w-0 flex-1 text-muted-foreground">This page is in the trash</span>
      <Button size="sm" variant="secondary" onClick={() => void actions.restore({ ...page, id: root })}>
        Restore
      </Button>
      {canManage && root === page.id ? (
        <Button size="sm" variant="quiet" className="hover:text-destructive-strong" onClick={() => setConfirm(true)}>
          Delete for good
        </Button>
      ) : null}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete “${pageTitle(page)}” for good?`}
        description="It and the pages inside it can't be restored."
        confirmLabel="Delete"
        onConfirm={async () => {
          if (await actions.purge({ id: root })) router.replace(workspaceHomePath(workspace.slug));
        }}
      />
    </div>
  );
}

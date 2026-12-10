"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, Link2, MoreHorizontal, SmilePlus, Star, Trash2 } from "lucide-react";
import type { GetPageResponse, PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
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
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { appName } from "@/lib/app-config";
import { cn } from "@/lib/cn";
import type { DocSyncStatus } from "@/lib/doc-sync";
import { pageTitle } from "@/lib/page-tree";
import { qk } from "@/lib/query-keys";
import { pagePath, workspaceHomePath } from "@/lib/routes";
import { useMembers } from "@/lib/use-members";
import { IconPicker } from "./icon-picker";
import { useExpanded, useFavorites, usePage, usePageActions } from "./use-pages";

// The editor (BlockNote, ProseMirror, Mantine, Shiki) is this route's alone.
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
export function PageScreen({ pageId }: { pageId: string }) {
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

  const title = q.data ? pageTitle(q.data.page) : null;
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
  if (q.error || !q.data) {
    const missing = q.error?.code === "not_found" || q.error?.code === "forbidden";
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

function Column({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-[900px] px-6 pb-40 pt-20 md:px-24">{children}</div>;
}

function LoadedPage({
  data,
  topbar,
}: {
  data: GetPageResponse;
  topbar: { title: HTMLElement | null; actions: HTMLElement | null };
}) {
  const { workspace, user } = useFrame();
  const router = useRouter();
  const { page, breadcrumb } = data;
  const actions = usePageActions(workspace.id, workspace.slug);
  const trashed = page.trashedAt !== null;
  const [forbidden, setForbidden] = React.useState(false);
  const [status, setStatus] = React.useState<DocSyncStatus | null>(null);
  const editorRef = React.useRef<PageEditorHandle>(null);
  const editable = !trashed && !forbidden;

  const onStatus = React.useCallback((s: DocSyncStatus) => setStatus(s), []);
  const qc = useQueryClient();
  const onReadOnly = React.useCallback(
    (reason: "trashed" | "forbidden") => {
      if (reason === "forbidden") setForbidden(true);
      else void qc.invalidateQueries({ queryKey: qk.page(workspace.id, page.id) });
    },
    [qc, workspace.id, page.id],
  );
  const onCreateSubpage = React.useCallback(async () => {
    const child = await actions.create(page.id, { open: false });
    return child ? { id: child.id, href: pagePath(workspace.slug, child.id) } : null;
  }, [actions, page.id, workspace.slug]);
  const onSubpageLinked = React.useCallback((href: string) => router.push(href), [router]);

  return (
    <>
      {topbar.title ? createPortal(<Breadcrumb page={page} crumbs={breadcrumb} />, topbar.title) : null}
      {topbar.actions
        ? createPortal(<PageActions page={page} status={trashed ? null : status} />, topbar.actions)
        : null}
      <Column>
        {trashed ? <TrashedBanner page={page} /> : null}
        <PageHeader page={page} editable={editable} onEnter={() => editorRef.current?.focusStart()} />
        {status === "too-large" ? (
          <p className="mb-4 text-sm text-faint">This page is too large to save more changes.</p>
        ) : null}
        <PageEditor
          orgId={workspace.id}
          pageId={page.id}
          editable={editable}
          userName={user?.displayName ?? user?.email ?? ""}
          onStatus={onStatus}
          onReadOnly={onReadOnly}
          onCreateSubpage={onCreateSubpage}
          onSubpageLinked={onSubpageLinked}
          handleRef={editorRef}
        />
      </Column>
    </>
  );
}

// --- Header: icon and title ----------------------------------------------------

function PageHeader({ page, editable, onEnter }: { page: PublicPage; editable: boolean; onEnter: () => void }) {
  const { workspace } = useFrame();
  const actions = usePageActions(workspace.id, workspace.slug);
  const [pickerOpen, setPickerOpen] = React.useState(false);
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

  return (
    <div className="group/header">
      {page.icon ? (
        <IconPicker icon={page.icon} onPick={pickIcon} open={pickerOpen} onOpenChange={(o) => editable && setPickerOpen(o)}>
          <button
            type="button"
            aria-label="Change icon"
            disabled={!editable}
            className="mb-2 flex h-[78px] w-[78px] items-center justify-center rounded-md text-[64px] leading-none transition-colors hover:bg-hover disabled:hover:bg-transparent"
          >
            {page.icon}
          </button>
        </IconPicker>
      ) : editable ? (
        <div className="mb-1 flex h-7 items-center">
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
        </div>
      ) : (
        <div className="mb-1 h-7" />
      )}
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
        className="mb-4 block w-full resize-none overflow-hidden bg-transparent text-[32px] font-bold leading-[1.2] text-foreground outline-none placeholder:text-faint md:text-[40px]"
      />
    </div>
  );
}

// --- The top bar ---------------------------------------------------------------

function Breadcrumb({ page, crumbs }: { page: PublicPage; crumbs: GetPageResponse["breadcrumb"] }) {
  const { workspace } = useFrame();
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center text-sm">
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
      <span aria-current="page" className="flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-foreground">
        <CrumbIcon icon={page.icon} />
        <span className="truncate">{pageTitle(page)}</span>
      </span>
    </nav>
  );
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

const STATUS_TEXT: Partial<Record<DocSyncStatus, string>> = {
  saving: "Saving…",
  retrying: "Waiting to save…",
  saved: "Saved",
};

function PageActions({ page, status }: { page: PublicPage; status: DocSyncStatus | null }) {
  const { workspace } = useFrame();
  const { toast } = useToast();
  const actions = usePageActions(workspace.id, workspace.slug);
  const favorites = useFavorites(workspace.id);
  const isFavorite = (favorites.data ?? []).some((f) => f.page.id === page.id);
  const trashed = page.trashedAt !== null;
  // "Saved" only once something was saved here; a page just opened says nothing.
  const [edited, setEdited] = React.useState(false);
  React.useEffect(() => {
    if (status === "saving") setEdited(true);
  }, [status]);
  const text = status && (edited || status !== "saved") ? STATUS_TEXT[status] : undefined;

  return (
    <>
      <span className="mr-1 hidden text-xs text-faint sm:inline" aria-live="polite">
        {text ?? ""}
      </span>
      {trashed ? null : (
        <Tooltip label={isFavorite ? "Remove from favorites" : "Add to favorites"}>
          <button
            type="button"
            aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
            aria-pressed={isFavorite}
            onClick={() => void actions.setFavorite(page, !isFavorite)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected md:h-7 md:w-7"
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
              className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground active:bg-selected data-[state=open]:bg-hover md:h-7 md:w-7"
            >
              <MoreHorizontal className="h-[18px] w-[18px]" aria-hidden />
            </button>
          </DropdownMenuTrigger>
        </Tooltip>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() => {
              void navigator.clipboard
                ?.writeText(window.location.href)
                .then(() => toast("Link copied"))
                .catch(() => toast("Couldn't copy the link"));
            }}
          >
            <Link2 aria-hidden />
            Copy link
          </DropdownMenuItem>
          {trashed ? null : (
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

// --- A page in the trash ---------------------------------------------------------

function TrashedBanner({ page }: { page: PublicPage }) {
  const { workspace } = useFrame();
  const router = useRouter();
  const actions = usePageActions(workspace.id, workspace.slug);
  const { canManage } = useMembers(workspace.id);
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

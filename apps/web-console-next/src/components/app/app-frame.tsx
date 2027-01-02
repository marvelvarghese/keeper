"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { SettingsDialog } from "@/components/settings/settings-dialog";
import {
  readLastWorkspaceSlug,
  readSidebarState,
  writeLastWorkspaceSlug,
  writeSidebarState,
} from "@/lib/local-state";
import type { PublicOrganization } from "@saas/contracts/membership";
import { guestHoldsScreen, guestRedirect, guestWorkspaceFor, guestWorkspaces } from "@/lib/guest";
import { menuCanStay, menuIsAway, pageTarget } from "@/lib/beside";
import { screenTitle } from "@/lib/nav";
import { pageIdFromPath, pagePath, workspaceSlugFromPath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { parseSettingsParam, settingsHref, SETTINGS_PARAM, type SettingsSection } from "@/lib/settings-link";
import { shortcutFor } from "@/lib/shortcuts";
import { SIDEBAR_ATTRIBUTE, type SidebarState } from "@/lib/sidebar-state";
import { useDropExpiredSession, useProfile, useWorkspaces } from "@/lib/use-account";
import { useRequireAuth } from "@/lib/use-require-auth";
import { BesideProvider } from "./beside";
import { FrameProvider, type ChatAsk, type Frame } from "./frame-context";
import { LaunchAction } from "./launch-action";
import { CaptureDialog } from "@/components/capture/capture-dialog";
import type { ComposerDraft } from "@/components/capture/use-composer";
import { FloatingBox } from "@/components/capture/write-box";
import { SearchDialog } from "./search-dialog";
import { Sidebar, SidebarSkeleton } from "./sidebar";
import { SidebarPages, SidebarTree } from "@/components/pages/sidebar-pages";
import { useSharedWithMe } from "@/components/pages/use-sharing";
import { GuestSidebar } from "./guest-frame";
import { SplitHandle } from "./split-handle";
import { Topbar } from "./topbar";
import { useRememberOfflineAccount, useSendUnsentDocs } from "./use-device-sync";
import { useOfflineSet } from "./use-offline-set";
import { useMenuOver } from "./use-menu-over";
import { useOutbox } from "./use-outbox";
import { useSecondCard } from "./use-second-card";
import { useUnsynced } from "./use-unsynced";
import { CalendarPrompt } from "@/components/meetings/calendar-prompt";
import { DesktopCallListener } from "@/components/meetings/desktop-calls";
import { NotesReady } from "@/components/meetings/notes-ready";
import { Foot } from "@/components/phone/foot";
import { PhoneTools } from "@/components/phone/tools";
import { useStack } from "@/components/phone/use-stack";
import { useKeyboard } from "@/components/phone/use-keyboard";
import { PHONE, useSideMenu } from "@/components/phone/use-side-menu";
import { awayAfter, placeOf, placePath, slideFrom, type PlaceId } from "@/lib/phone/places";
import { reducedMotion } from "@/lib/phone/spring";

// KH-3: its own chunk: the Markdown parser comes with it.
const ChatPanel = dynamic(() => import("@/components/chat/chat-panel").then((m) => m.ChatPanel), { ssr: false });
// KL-1: the page screen is the page route's chunk; here only once a page opens beside another.
const BesidePage = dynamic(() => import("./beside-page").then((m) => m.BesidePage), { ssr: false });

/** The screen's title, once it is out of sight above; null while it can be read, and where there is none. */
function titleGone(page: HTMLElement): string | null {
  const title = page.querySelector<HTMLElement>("h1, textarea.page-title");
  if (!title || title.getBoundingClientRect().bottom > page.getBoundingClientRect().top + 56) return null;
  return (title instanceof HTMLTextAreaElement ? title.value : title.textContent)?.trim() || null;
}

/**
 * The app's frame, around every screen under `/w/<workspace>`: the sidebar
 * (docked, collapsible; under 768px it lies under the page, which moves aside
 * for it, KZ-2), the top bar, a phone's foot, the second card beside the
 * screen (KL-1: another page, the chat, a page's comments, history or
 * transcript), and what opens over any screen: quick find, New note (KP-10) and Settings.
 *
 * It also owns the entry checks. No session: sign in, then come back. A
 * workspace the person is not in: back to the root, which finds one they are.
 * The shape of the frame is on screen from the first paint; its contents mount
 * once the workspace is known, so nothing asks the API without one.
 */
export function AppFrame({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const search = useSearchParams();
  const { pushed, fromRoot } = useStack(pathname);
  // From the address, not the route's params: offline, the service worker
  // may answer with the cached document of another workspace's address
  // (KN-2, risk KN-B).
  const slug = workspaceSlugFromPath(pathname) ?? "";
  const { client } = useSession();

  const signedIn = useRequireAuth();
  const workspaces = useWorkspaces(signedIn);
  const profile = useProfile(signedIn);
  useDropExpiredSession(workspaces.error, profile.error);

  const workspace = workspaces.data?.find((w) => w.slug === slug) ?? null;

  // KS-8: a workspace the person is not a member of, where pages were shared
  // with their email, opens as the guest frame (design §2.2, §4). What was
  // shared is asked once the person's own workspaces are known; it also
  // fills the switcher's "Guest" group.
  const shared = useSharedWithMe(signedIn && workspaces.data !== null);
  const guestWs = workspace ? null : guestWorkspaceFor(slug, workspaces.data ?? [], shared.data ?? null);
  const guestOrg = React.useMemo<PublicOrganization | null>(
    () => (guestWs ? { id: guestWs.orgId, name: guestWs.name, slug: guestWs.slug, createdAt: "", role: null } : null),
    [guestWs],
  );
  const sharedSettled = shared.isSuccess || shared.isError;

  // KN-2: whose records this device may restore, and the pages left with
  // changes the server has not seen yet. (KS-8 review: a guest's too, so an
  // edit they made offline is still sent.)
  useRememberOfflineAccount(profile.data?.id);
  useSendUnsentDocs((workspace ?? guestOrg)?.id, profile.data?.id);
  // KN-3: the workspace's tree changes, sent in order, offline or not.
  useOutbox((workspace ?? guestOrg)?.id, profile.data?.id);
  // KN-4: recent and favourite pages kept on the device, and the changes the
  // server refused (the top bar's icon opens them in Settings).
  useOfflineSet((workspace ?? guestOrg)?.id, profile.data?.id);
  const unsynced = useUnsynced((workspace ?? guestOrg)?.id, profile.data?.id).entries.length;

  // Not one of theirs (removed from it, a stale link, a typo): forget it and
  // let the root choose.
  const unknown = workspaces.data !== null && workspace === null && sharedSettled && guestWs === null;
  React.useEffect(() => {
    if (!unknown) return;
    if (readLastWorkspaceSlug() === slug) writeLastWorkspaceSlug(null);
    router.replace("/");
  }, [unknown, slug, router]);

  // A guest frame opens pages only: any other address goes to the first shared page.
  const guestTo = guestWs ? guestRedirect(guestWs, pageIdFromPath(pathname)) : null;
  React.useEffect(() => {
    if (!guestTo) return;
    fromRoot();
    router.replace(guestTo);
  }, [guestTo, router, fromRoot]);

  // Remember the workspace: in this browser at once, and on the profile so it
  // follows the person to another device. Writing the profile is also what
  // ends "first run" (src/lib/landing.ts).
  const recorded = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!workspace || !profile.data) return;
    writeLastWorkspaceSlug(workspace.slug);
    if (recorded.current === workspace.slug || profile.data.lastOrgSlug === workspace.slug) return;
    recorded.current = workspace.slug;
    client.auth.updateProfile({ lastOrgSlug: workspace.slug }).catch(() => {
      // Best-effort: this browser still remembers. Try again on a later visit.
      if (recorded.current === workspace.slug) recorded.current = null;
    });
  }, [workspace, profile.data, client]);

  // --- The second card (KL-1) -----------------------------------------------
  const mainPageId = pageIdFromPath(pathname);
  const beside = useSecondCard({ slug, pathname, pageId: mainPageId, allowed: workspace !== null });
  const besideKind = beside.frame.shown?.kind ?? null;
  const besideShown = React.useRef(false);
  besideShown.current = besideKind !== null;

  // --- Sidebar: docked state on <html>; on a phone, a menu under the page;
  // on a window without room for it, over the page while it is used ----------
  const menu = useSideMenu();
  useKeyboard();
  const { show: showMenu, hide: hideMenu, open: menuOpen } = menu;
  const setDocked = React.useCallback((state: SidebarState) => {
    writeSidebarState(state);
    if (state === "collapsed") document.documentElement.setAttribute(SIDEBAR_ATTRIBUTE, "collapsed");
    else document.documentElement.removeAttribute(SIDEBAR_ATTRIBUTE);
  }, []);
  const over = useMenuOver(menu.menu);
  const { show: showOver, hide: hideOver, open: overOpen } = over;
  const openSidebar = React.useCallback(() => {
    if (window.matchMedia(PHONE).matches) showMenu();
    else if (menuCanStay(window.innerWidth, besideShown.current)) setDocked("open");
    else showOver();
  }, [setDocked, showMenu, showOver]);
  const toggleSidebar = React.useCallback(() => {
    if (window.matchMedia(PHONE).matches) (menuOpen ? hideMenu : showMenu)();
    else if (overOpen) hideOver();
    else if (menuIsAway(window.innerWidth, besideShown.current, readSidebarState() === "collapsed")) openSidebar();
    else setDocked("collapsed");
  }, [setDocked, showMenu, hideMenu, menuOpen, overOpen, hideOver, openSidebar]);
  const closeSidebar = React.useCallback(() => (overOpen ? hideOver() : setDocked("collapsed")), [overOpen, hideOver, setDocked]);
  // Whatever opened another screen (the tree, a new page, a link elsewhere),
  // the page comes back over the menu with it.
  React.useEffect(() => {
    hideMenu();
    hideOver();
  }, [pathname, hideMenu, hideOver]);

  // --- Settings: its open section is in the address -------------------------
  const section = parseSettingsParam(search?.get(SETTINGS_PARAM));
  const [focusInvite, setFocusInvite] = React.useState(false);
  const setSection = React.useCallback(
    (next: SettingsSection | null) => {
      router.replace(settingsHref(window.location.pathname, window.location.search, next), {
        scroll: false,
      });
    },
    [router],
  );
  const openSettings = React.useCallback<Frame["openSettings"]>(
    (next = "account", opts) => {
      setFocusInvite(opts?.focusInvite === true);
      setSection(next);
    },
    [setSection],
  );

  // --- Quick find -----------------------------------------------------------
  const [searchOpen, setSearchOpen] = React.useState(false);
  const openSearch = React.useCallback(() => setSearchOpen(true), []);

  // --- New note (KP-10) -----------------------------------------------------
  const [captureOpen, setCaptureOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<ComposerDraft | null>(null);
  const openComposer = React.useCallback<Frame["openComposer"]>((from) => {
    setDraft(from);
    setCaptureOpen(true);
  }, []);
  const openCapture = React.useCallback(() => {
    setDraft(null);
    setCaptureOpen(true);
  }, []);

  // --- Chat (KH-3) ----------------------------------------------------------
  // In the second card; on a phone, all of the screen.
  const [chatAsk, setChatAsk] = React.useState<ChatAsk | null>(null);
  const chatOpen = besideKind === "ask";
  const { openAsk, close: closeBeside } = beside;
  const openChat = React.useCallback<Frame["openChat"]>((ask) => {
    if (openAsk()) setChatAsk(ask ?? null);
  }, [openAsk]);
  const closeChat = closeBeside;
  const askTaken = React.useCallback(() => setChatAsk(null), []);

  // --- Shortcuts ------------------------------------------------------------
  const settingsOpen = section !== null;
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const shortcut = shortcutFor(e);
      if (!shortcut) return;
      e.preventDefault();
      if (shortcut === "search") setSearchOpen((open) => !open);
      else if (shortcut === "chat") (chatOpen ? closeChat : openChat)();
      else if (shortcut === "sidebar") toggleSidebar();
      else if (settingsOpen) setSection(null);
      else openSettings("account");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar, openSettings, setSection, settingsOpen, chatOpen, closeChat, openChat]);

  // KL-1: Cmd or Ctrl click on a page opens it in the other card: wherever the
  // link is in the frame, the menu, search and the editor included.
  const { openPage: openBesidePage, canOpen: canOpenBeside } = beside.frame;
  const onLinkCapture = (e: React.MouseEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.button !== 0 || !canOpenBeside()) return;
    const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
    const to = pageTarget(link?.getAttribute("href") ?? "", window.location.origin, slug);
    if (!link || !to) return;
    e.preventDefault();
    e.stopPropagation();
    if (link.closest(".app-beside")) router.push(pagePath(slug, to.pageId) + to.hash);
    else openBesidePage(to.pageId, to.hash);
  };

  // --- The top bar's border appears once the page has scrolled, and a
  // phone's foot steps away while a page is read down (KZ-2) ----------------
  const main = React.useRef<HTMLElement>(null);
  const [scrolled, setScrolled] = React.useState(false);
  const [footAway, setFootAway] = React.useState(false);
  // KZ-20: a phone's bar says the page's title once the title itself is under it.
  const [name, setName] = React.useState<string | null>(null);
  const scrollTop = React.useRef(0);
  const onScroll = (e: React.UIEvent<HTMLElement>) => {
    const top = e.currentTarget.scrollTop;
    const from = scrollTop.current;
    scrollTop.current = top;
    setScrolled(top > 0);
    setFootAway((away) => awayAfter(away, from, top));
    if (window.matchMedia(PHONE).matches) setName(titleGone(e.currentTarget));
  };
  React.useEffect(() => {
    setFootAway(false);
    setName(null);
  }, [pathname]);

  // --- A phone's way back (KZ-20) -------------------------------------------
  const fromMenu = React.useCallback(() => {
    fromRoot();
    hideMenu();
  }, [fromRoot, hideMenu]);

  // --- Home, Meetings and Ask, from a phone's foot (KZ-2) -------------------
  const slide = React.useRef<1 | -1 | null>(null);
  const goPlace = React.useCallback(
    (to: PlaceId) => {
      const from = placeOf(pathname, slug, chatOpen);
      if (from === to) {
        main.current?.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
        return;
      }
      const path = placePath(to, slug);
      if (path === null) return openChat();
      slide.current = slideFrom(from, to);
      fromRoot();
      if (chatOpen) closeChat();
      if (placeOf(pathname, slug, false) !== to) router.push(path);
    },
    [pathname, slug, chatOpen, openChat, closeChat, router, fromRoot],
  );
  // A screen comes in from the side its place is on, any other from below.
  const shownPath = React.useRef(pathname);
  React.useEffect(() => {
    const dir = slide.current;
    slide.current = null;
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    if (!window.matchMedia(PHONE).matches || reducedMotion()) return;
    main.current?.animate?.([{ opacity: 0, transform: dir ? `translateX(${dir * 54}px)` : "translateY(12px)" }, { opacity: 1, transform: "none" }], {
      duration: 380,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    });
  }, [pathname]);

  // --- The top bar's slots, for a screen's breadcrumb and actions ----------
  const [titleSlot, setTitleSlot] = React.useState<HTMLDivElement | null>(null);
  const [actionsSlot, setActionsSlot] = React.useState<HTMLDivElement | null>(null);

  const shownWorkspace = workspace ?? guestOrg;
  const guestPages = guestWs?.pages ?? null;
  const guestList = React.useMemo(() => guestWorkspaces(workspaces.data ?? [], shared.data ?? null), [workspaces.data, shared.data]);
  const frame = React.useMemo<Frame | null>(
    () =>
      shownWorkspace
        ? {
            workspace: shownWorkspace,
            workspaces: workspaces.data ?? [],
            user: profile.data,
            openSearch,
            openCapture,
            openComposer,
            openChat,
            openSettings,
            openMenu: openSidebar,
            topbar: { title: titleSlot, actions: actionsSlot },
            guest: guestPages ? { pages: guestPages } : null,
            guestWorkspaces: guestList,
          }
        : null,
    [shownWorkspace, workspaces.data, profile.data, openSearch, openCapture, openComposer, openChat, openSettings, openSidebar, titleSlot, actionsSlot, guestPages, guestList],
  );
  const isGuest = frame?.guest != null;
  const cards = React.useRef<HTMLDivElement>(null);

  const failed = !frame && workspaces.error && workspaces.error.code !== "unauthenticated";

  return (
    <FrameProvider value={frame}>
    <BesideProvider value={beside.frame}>
    <div
      ref={menu.frame}
      onClickCapture={onLinkCapture}
      data-beside={besideKind ?? undefined}
      data-menu-over={overOpen ? "" : undefined}
      className="app-frame relative flex h-dvh overflow-hidden bg-background md:bg-sidebar"
    >
      <div aria-hidden className="app-edge" {...over.edge} />
      <aside ref={menu.menu} tabIndex={-1} aria-label="Sidebar" {...over.menu} className="app-sidebar shrink-0 bg-sidebar outline-none md:w-[264px]">
        {frame ? (
          isGuest ? (
            <GuestSidebar onCollapse={closeSidebar} onNavigate={fromMenu} />
          ) : (
            <SidebarTree onNavigate={fromMenu}>
              <Sidebar
                pages={<SidebarPages onNavigate={fromMenu} />}
                onCollapse={closeSidebar}
                onNavigate={fromMenu}
              />
            </SidebarTree>
          )
        ) : (
          <SidebarSkeleton />
        )}
      </aside>
      <div ref={cards} className="app-cards">
      <div ref={menu.card} className="app-card relative flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" inert={menuOpen}>
          <Topbar
            title={frame ? screenTitle(pathname) : ""}
            scrolled={scrolled}
            onOpenSidebar={openSidebar}
            titleSlotRef={setTitleSlot}
            actionsSlotRef={setActionsSlot}
            unsynced={frame ? unsynced : 0}
            onOpenUnsynced={() => openSettings("account")}
            name={name}
            onBack={pushed ? () => router.back() : undefined}
            tools={frame && !isGuest ? <PhoneTools /> : null}
          />
          <main ref={main} data-page-scroll="" className="min-h-0 flex-1 overflow-y-auto" onScroll={onScroll}>
            {frame ? (
              // KS-8 review: no screen while a guest is being moved to a page (its member queries would 404).
              guestHoldsScreen(guestWs, pageIdFromPath(pathname)) ? null : children
            ) : failed ? (
              <div className="mx-auto w-full max-w-[900px] px-6 pt-20 md:px-24">
                <p className="text-muted-foreground">Couldn&apos;t load your workspace.</p>
                <Button variant="secondary" className="mt-3" onClick={workspaces.reload}>
                  Try again
                </Button>
              </div>
            ) : null}
          </main>
          {frame && !isGuest ? <Foot away={footAway} pushed={pushed} onPlace={goPlace} /> : null}
          {/* KL-3: on Home the box is on the page. */}
          {frame && !isGuest && placeOf(pathname, slug, false) !== "home" ? <FloatingBox key={pathname} away={footAway} /> : null}
        </div>
        <button ref={menu.veil} type="button" aria-label="Close the side menu" onClick={hideMenu} className="app-veil" />
      </div>
      {frame && beside.frame.shown ? (
        <>
          <SplitHandle cards={cards} />
          <section
            ref={beside.card}
            tabIndex={-1}
            aria-label="Beside the page"
            data-kind={beside.frame.shown.kind}
            className="app-beside outline-none"
          >
            {beside.frame.shown.kind === "page" ? (
              <BesidePage
                at={beside.frame.shown.at}
                canGoBack={beside.frame.shown.trail.length > 0}
                onGo={beside.goTo}
                onStep={beside.step}
                onBack={beside.goBack}
                onClose={beside.close}
                onRecording={beside.onRecording}
              />
            ) : beside.frame.shown.kind === "ask" ? (
              isGuest ? null : <ChatPanel pageId={mainPageId} ask={chatAsk} onAskTaken={askTaken} onClose={closeChat} onPlace={goPlace} />
            ) : (
              <div ref={beside.setSlot} className="app-beside-slot" />
            )}
          </section>
        </>
      ) : null}
      </div>
      {/* A guest gets the page and nothing else: no quick find, New note, Settings. */}
      {frame && !isGuest ? (
        <>
          <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
          <CaptureDialog open={captureOpen} draft={draft} onOpenChange={setCaptureOpen} />
          <LaunchAction />
          <NotesReady />
          <CalendarPrompt />
          <DesktopCallListener />
          <SettingsDialog
            section={section}
            focusInvite={focusInvite}
            onSectionChange={(next) => {
              setFocusInvite(false);
              setSection(next);
            }}
            onClose={() => {
              setFocusInvite(false);
              setSection(null);
            }}
          />
        </>
      ) : null}
    </div>
    </BesideProvider>
    </FrameProvider>
  );
}

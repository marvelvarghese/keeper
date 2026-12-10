# Keeper — UI language (shared by every UI task)

Keeper is a notes-and-databases workspace in Notion's layout and conventions,
under its own name and mark. The owner's instruction: remove the baseline
console UI and replace it with a new UI like Notion's, with a login page, a
home ("dashboard") and everything else. One app, one look. No trace of the
baseline's dark admin console may remain reachable.

## Taste rules (the owner's, learned on earlier products)

- Calm and native-feeling. No helper paragraphs, no sub-lines under titles, no
  decorative chips or badges, no marketing copy inside the app. A screen
  explains itself or is redesigned.
- One line per row. Flat surfaces. Shadows only on things that float (menus,
  dialogs, popovers).
- Copy is short and plain: "New page", "Add a page", "Invite", "Trash",
  "Settings". Sentence case everywhere. No exclamation marks, no emoji in UI
  copy (page icons are the user's emoji and are fine).

## Tokens

Replace the baseline's HSL token values in `src/styles/globals.css`; keep the
token names so the local shadcn-style components keep working, and add the
few new ones below. Default theme follows the system (`enableSystem`), light
when unknown.

| Token | Light | Dark |
|---|---|---|
| page background | `#FFFFFF` | `#191919` |
| sidebar background | `#F7F7F5` | `#202020` |
| text | `#37352F` | `rgba(255,255,255,0.81)` |
| text, secondary | `rgba(55,53,47,0.65)` | `rgba(255,255,255,0.46)` |
| text, faint (placeholders, icons at rest) | `rgba(55,53,47,0.45)` | `rgba(255,255,255,0.28)` |
| divider / border | `rgba(55,53,47,0.09)` | `rgba(255,255,255,0.094)` |
| hover fill | `rgba(55,53,47,0.06)` | `rgba(255,255,255,0.055)` |
| selected / pressed fill | `rgba(55,53,47,0.10)` | `rgba(255,255,255,0.09)` |
| accent (primary button, links, focus ring, selection) | `#2F6FEB` | `#5B8DEF` |
| danger | `#E5484D` | `#FF6369` |
| floating surface (menu, dialog) | `#FFFFFF` + shadow `0 0 0 1px rgba(15,15,15,.05), 0 3px 6px rgba(15,15,15,.1), 0 9px 24px rgba(15,15,15,.2)` | `#252525` + same shadow, stronger |

Type: the system stack (`ui-sans-serif, -apple-system, BlinkMacSystemFont,
"Segoe UI", Helvetica, Arial, sans-serif`), mono `ui-monospace, SFMono-Regular,
Menlo, monospace`. Drop the Inter and JetBrains Mono web fonts. Sizes: UI 14px,
sidebar rows 14px medium weight in secondary text colour, page body 16px with
line-height 1.5, page title 40px bold, h1 30 / h2 24 / h3 20 semi-bold.
Radii: 4px for rows and inputs, 6px for buttons and cards, 8px for dialogs.
Spacing on an 8-point grid (4 allowed inside rows).

## Frame

- **Sidebar**, 240px, sidebar background, no border shadow, resizable later.
  Rows are 30px tall, 4px radius, 8px horizontal inset, icon 18px in faint
  colour then label; hover fill on hover; selected fill plus full text colour
  when current. Top to bottom: workspace switcher (workspace initial in a 20px
  rounded square, name, chevron; menu: workspaces, "Create workspace",
  "Settings", "Log out"), Search, Home, Inbox (when it exists), then section
  label "Favorites" (only when non-empty), section label "Pages" with a + that
  appears on hover, the page tree, then Trash, Settings, "Invite members".
  Section labels are 12px, secondary colour, medium weight.
  Collapses with a « button on hover and `cmd-\`; under 768px it is a drawer
  opened by a ☰ in the top bar.
- **Top bar** of the content area, 44px, transparent: breadcrumb on the left
  (page icons and titles, truncated), page actions on the right as quiet icon
  buttons. No bottom border until the page scrolls.
- **Content**: one column, 708px max for text with 96px side padding on wide
  screens, 24px on phones. The page starts 80px below the top bar (less when
  there is a cover).
- **Page tree row**: chevron (appears on hover in place of the icon when the
  page has children; always visible when expanded), page icon (emoji or a
  plain document glyph), title ("Untitled" in faint colour when empty), and on
  hover a "…" menu and a + (add a page inside). Children indent 12px per
  level. An empty expanded page shows "No pages inside" in faint colour.
  Drag to reorder and re-parent with a 2px accent drop line.
- **Menus** are floating surfaces with 28px rows; destructive rows turn danger
  colour on hover. **Dialogs** are centred, 8px radius, dim the page with
  `rgba(15,15,15,0.6)`. **Settings** is a large dialog (min(1150px, 100vw-100px)
  wide, 80vh tall) with its own left nav on the sidebar background.
- **Buttons**: primary = accent fill, white text, 32px tall, 6px radius;
  secondary = transparent with border; quiet = no border, hover fill.
- **Inputs**: 32–36px tall, 4px radius, border token, focus = 2px accent ring
  at 35% opacity plus accent border. Placeholders in faint colour.
- **Empty states**: one faint line and at most one button. Skeletons, not
  spinners, while loading; nothing jumps when data arrives.
- **Toasts** bottom-centre, dark pill, one line.

## The mark

Keeper's own: a rounded-square glyph with a bold "K" (or a simple bookmark
ribbon cut into the square), in the text colour, used at 20px in the sidebar,
32px on the sign-in screen, and as the favicon and web manifest icon. Draw it
as an inline SVG component; no external assets. Do not imitate Notion's logo.

## Screens

- **Sign in** `/login`: centred column 320px wide, the mark, "Log in to
  Keeper" (22px semi-bold), email field, primary "Continue"; then the six-digit
  code step ("Enter the code we sent to <email>", code field, "Continue",
  quiet "Use a different email"). OAuth buttons above the email field, only for
  configured providers, as secondary buttons with a divider "or". Nothing else
  on the page.
- **First run** `/welcome`: the same centred column, "Name your workspace",
  one field prefilled with the workspace's current name, "Continue" and quiet
  "Skip".
- **Home** `/w/[workspace]/home`: content column; a greeting ("Good morning,
  Ada", 30px semi-bold, by local time), "Recently visited" as a horizontal row
  of page cards (144×144, border token, 8px radius, icon, title, "2h ago" in
  faint), "Favorites" as a plain list, and a "New page" secondary button in
  the greeting row. With no pages yet: the greeting and one primary button
  "Create your first page".
- **Page**, **Trash**, **Search**, **Settings** as described in
  `specs/epics/keeper-core/design.md` §5.

## Hard rules

- The deploy smoke test greps the server-rendered `/` for the literal
  `<productName> Console` (see the baseline map §6). Either keep that string
  in the document `<title>` logic the smoke reads, or change the smoke test in
  the same pull request so it greps for something the new app renders; do not
  leave them inconsistent.
- Keep `@saas/sdk`, the session/token plumbing (`src/lib/session.tsx`),
  TanStack Query and the app-config/env detection; they are the wire, not the
  UI. Keep the local `components/ui` primitives, restyled by the tokens.
- Keyboard: every menu and dialog is reachable and dismissible by keyboard;
  focus is visible (accent ring); `cmd-K` opens search.
- Works at 375px wide.
- Accessibility: real buttons and links, labelled inputs, `aria-current` on
  the active sidebar row, contrast at or above AA for text.

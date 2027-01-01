"use client";

import * as React from "react";
import { Bot, Building2, CalendarDays, ChevronRight, CircleUser, Contact, FileInput, KeyRound, Layers, Mic, Plug, ScrollText, ShieldCheck, Users, UsersRound, Webhook, type LucideIcon } from "lucide-react";
import { Dialog, DialogCloseButton, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useFrame } from "@/components/app/frame-context";
import { LineWords } from "@/components/phone/page-line";
import { ScreenOver } from "@/components/phone/screen-over";
import { usePhone } from "@/components/phone/use-phone";
import { cn } from "@/lib/cn";
import { SETTINGS_LABELS, settingsSectionsFor, type SettingsSection } from "@/lib/settings-link";
import { AccountSection } from "./account-section";
import { AgentsSection } from "./agents-section";
import { ApiKeysSection } from "./api-keys-section";
import { AuditSection } from "./audit-section";
import { GroupsSection } from "./groups-section";
import { WebhooksSection } from "./webhooks-section";
import { IntegrationsSection } from "./integrations-section";
import { ImportSection } from "./import-section";
import { KnowledgeSection } from "./knowledge-section";
import { MeetingsSection } from "./meetings-section";
import { MembersSection } from "./members-section";
import { RecordingSection } from "./recording-section";
import { SecuritySection } from "./security-section";
import { TeamspacesSection } from "./teamspaces-section";
import { WorkspaceSection } from "./workspace-section";

const ICONS: Record<SettingsSection, LucideIcon> = {
  account: CircleUser,
  meetings: CalendarDays,
  knowledge: Contact,
  workspace: Building2,
  members: Users,
  groups: UsersRound,
  teamspaces: Layers,
  security: ShieldCheck,
  recording: Mic,
  audit: ScrollText,
  agents: Bot,
  integrations: Plug,
  api: KeyRound,
  webhooks: Webhook,
  import: FileInput,
};

/**
 * Settings: a large dialog over the app with its own navigation on the
 * sidebar's background. Under 768px it fills the screen and the navigation is
 * a row of tabs. Which section is open is in the address (`?settings=…`), so
 * the frame owns it and passes it in.
 */
export function SettingsDialog({
  section,
  focusInvite,
  onSectionChange,
  onClose,
}: {
  /** The open section, or null when Settings is closed. */
  section: SettingsSection | null;
  /** Put the cursor in the invite field once Members has loaded ("Invite members"). */
  focusInvite: boolean;
  onSectionChange: (section: SettingsSection) => void;
  onClose: () => void;
}) {
  // Keep showing the last section while the dialog animates shut.
  const lastSection = React.useRef<SettingsSection>("account");
  if (section) lastSection.current = section;
  const { workspace, openMenu } = useFrame();
  // KZ-21: a phone has the sections as a list, and each as a screen of its own
  // with a way back. A link to one opens that one.
  const phone = usePhone();
  const [listed, setListed] = React.useState(true);
  React.useEffect(() => {
    if (section === null) setListed(true);
    else if (section !== "account" || focusInvite) setListed(false);
    // As it opens: what is chosen after that is chosen from the list.
  }, [section === null]);
  const title = listed ? "Settings" : SETTINGS_LABELS[section ?? lastSection.current];
  const sections = settingsSectionsFor(workspace.role);
  const wanted = section ?? lastSection.current;
  // A link to a section this role does not see opens My account.
  const shown = sections.includes(wanted) ? wanted : "account";

  return (
    <Dialog open={section !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        hideClose
        sheet={false}
        aria-describedby={undefined}
        className="screen-over flex flex-col gap-0 overflow-hidden p-0 md:max-h-none md:max-w-none md:h-[80vh] md:w-[min(1150px,calc(100vw-100px))] md:flex-row md:rounded-lg"
      >
        <DialogTitle className="sr-only">Settings</DialogTitle>
        {phone ? (
          <ScreenOver
            title={title}
            named={!listed}
            menu={listed && openMenu !== undefined}
            onBack={() => {
              if (!listed) return setListed(true);
              onClose();
              openMenu?.();
            }}
          >
            {listed ? (
              <SettingsList sections={sections} workspaceName={workspace.name} onChoose={(id) => { onSectionChange(id); setListed(false); }} />
            ) : (
              <>
                <h2 className="phone-title">{SETTINGS_LABELS[shown]}</h2>
                <div className="settings-part">
                  <Section id={shown} focusInvite={focusInvite} />
                </div>
              </>
            )}
          </ScreenOver>
        ) : (
          <>
        <div className="flex w-60 shrink-0 items-start gap-1 bg-sidebar px-2 py-3">
          <nav
            aria-label="Settings"
            className="flex min-w-0 flex-1 flex-col gap-px"
          >
            {sections.map((id) => {
              const Icon = ICONS[id];
              const current = id === shown;
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={current ? "page" : undefined}
                  onClick={() => onSectionChange(id)}
                  className={cn(
                    "flex h-[30px] shrink-0 items-center gap-2 rounded-sm px-2 text-sm font-medium touch:h-9 touch:px-3 touch:text-[15px] text-muted-foreground transition-colors hover:bg-hover active:bg-selected",
                    current && "bg-selected text-foreground hover:bg-selected",
                  )}
                >
                  <Icon className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
                  {SETTINGS_LABELS[id]}
                </button>
              );
            })}
          </nav>
        </div>
        <div className="scrollbar-thin relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
          <section className="mx-auto w-full max-w-[720px] px-12 pb-16 pt-9">
            <h2 className="border-b pb-3 text-base font-semibold">{SETTINGS_LABELS[shown]}</h2>
            <div className="pt-5">
              <Section id={shown} focusInvite={focusInvite} />
            </div>
          </section>
        </div>
        <DialogCloseButton className="absolute right-3 top-3" />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The phone's list: what is the person's own, then the workspace's. */
function SettingsList({ sections, workspaceName, onChoose }: { sections: readonly SettingsSection[]; workspaceName: string; onChoose: (id: SettingsSection) => void }) {
  const own = sections.filter((id) => OWN.has(id));
  const group = (title: string, ids: readonly SettingsSection[]) =>
    ids.length === 0 ? null : (
      <>
        <h3 className="phone-group">{title}</h3>
        <ul className="lines">
          {ids.map((id) => {
            const Icon = ICONS[id];
            return (
              <li key={id}>
                <button type="button" className="line-in" onClick={() => onChoose(id)}>
                  <span className="line-tile" aria-hidden>
                    <Icon className="h-5 w-5" />
                  </span>
                  <LineWords title={SETTINGS_LABELS[id]} sub={SAYS[id]} />
                  <ChevronRight className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      </>
    );
  return (
    <>
      <h2 className="phone-title">Settings</h2>
      {group("You", own)}
      {group(workspaceName, sections.filter((id) => !OWN.has(id)))}
    </>
  );
}

const OWN: ReadonlySet<SettingsSection> = new Set(["account", "meetings", "knowledge"]);

/** A word on each, as the phone apps' list has it. */
const SAYS: Record<SettingsSection, string> = {
  account: "Name, photo, appearance, sign out",
  meetings: "Calendars, recording, notes",
  knowledge: "What people and tasks are kept in",
  workspace: "Name, picture",
  members: "Who is here, and inviting",
  groups: "People to share with at once",
  teamspaces: "Who each one is for",
  security: "Guests, publishing, sign-in",
  recording: "Asking before recording, AI",
  audit: "What was changed, and by whom",
  agents: "What may read and write for you",
  integrations: "Slack and others",
  api: "For your own programs",
  webhooks: "Telling other services",
  import: "Notion, Markdown",
};

function Section({ id, focusInvite }: { id: SettingsSection; focusInvite: boolean }) {
  switch (id) {
    case "account":
      return <AccountSection />;
    case "meetings":
      return <MeetingsSection />;
    case "knowledge":
      return <KnowledgeSection />;
    case "workspace":
      return <WorkspaceSection />;
    case "members":
      return <MembersSection focusInvite={focusInvite} />;
    case "groups":
      return <GroupsSection />;
    case "teamspaces":
      return <TeamspacesSection />;
    case "security":
      return <SecuritySection />;
    case "recording":
      return <RecordingSection />;
    case "audit":
      return <AuditSection />;
    case "agents":
      return <AgentsSection />;
    case "integrations":
      return <IntegrationsSection />;
    case "api":
      return <ApiKeysSection />;
    case "webhooks":
      return <WebhooksSection />;
    case "import":
      return <ImportSection />;
  }
}

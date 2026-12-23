"use client";

import * as React from "react";
import { Bot, Building2, CalendarDays, CircleUser, Contact, FileInput, KeyRound, Layers, Mic, Plug, ScrollText, ShieldCheck, Users, UsersRound, Webhook, type LucideIcon } from "lucide-react";
import { Dialog, DialogCloseButton, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useFrame } from "@/components/app/frame-context";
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
  const { workspace } = useFrame();
  const sections = settingsSectionsFor(workspace.role);
  const wanted = section ?? lastSection.current;
  // A link to a section this role does not see opens My account.
  const shown = sections.includes(wanted) ? wanted : "account";

  return (
    <Dialog open={section !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="flex h-dvh max-h-none w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 md:h-[80vh] md:w-[min(1150px,calc(100vw-100px))] md:flex-row md:rounded-lg"
      >
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <div className="flex shrink-0 items-center gap-1 bg-sidebar px-2 pb-2 pt-[calc(env(safe-area-inset-top)+8px)] md:w-60 md:items-start md:py-3">
          <nav
            aria-label="Settings"
            className="flex min-w-0 flex-1 gap-1 overflow-x-auto md:flex-col md:gap-px md:overflow-visible"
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
                  <Icon className="hidden h-[18px] w-[18px] shrink-0 text-faint md:block" aria-hidden />
                  {SETTINGS_LABELS[id]}
                </button>
              );
            })}
          </nav>
          <DialogCloseButton className="shrink-0 md:hidden" />
        </div>
        <div className="scrollbar-thin relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
          <section className="mx-auto w-full max-w-[720px] px-5 pb-[calc(env(safe-area-inset-bottom)+64px)] pt-6 md:px-12 md:pt-9">
            <h2 className="border-b pb-3 text-base font-semibold">{SETTINGS_LABELS[shown]}</h2>
            <div className="pt-5">
              {shown === "account" ? <AccountSection /> : null}
              {shown === "meetings" ? <MeetingsSection /> : null}
              {shown === "knowledge" ? <KnowledgeSection /> : null}
              {shown === "workspace" ? <WorkspaceSection /> : null}
              {shown === "members" ? <MembersSection focusInvite={focusInvite} /> : null}
              {shown === "groups" ? <GroupsSection /> : null}
              {shown === "teamspaces" ? <TeamspacesSection /> : null}
              {shown === "security" ? <SecuritySection /> : null}
              {shown === "recording" ? <RecordingSection /> : null}
              {shown === "audit" ? <AuditSection /> : null}
              {shown === "agents" ? <AgentsSection /> : null}
              {shown === "integrations" ? <IntegrationsSection /> : null}
              {shown === "api" ? <ApiKeysSection /> : null}
              {shown === "webhooks" ? <WebhooksSection /> : null}
              {shown === "import" ? <ImportSection /> : null}
            </div>
          </section>
        </div>
        <DialogCloseButton className="absolute right-3 top-3 hidden md:inline-flex" />
      </DialogContent>
    </Dialog>
  );
}

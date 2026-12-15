"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { PublicMeetingTemplate } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { useMeetingTemplates } from "@/components/meetings/use-meetings";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  canAddTemplate,
  MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH,
  MEETING_TEMPLATE_NAME_MAX_LENGTH,
  NEW_TEMPLATE_INSTRUCTIONS,
  templateChanges,
  templateDraftErrors,
  templateErrorMessage,
  templateSections,
  workspaceTemplates,
  type TemplateDraft,
  type TemplateDraftErrors,
} from "@/lib/meetings/templates";
import { qk } from "@/lib/query-keys";
import { canManageMeetingTemplates } from "@/lib/roles";
import { useSession } from "@/lib/session";

/**
 * Settings → Workspace → Meeting templates (KG-8). Every member sees the
 * workspace's templates; owners and admins add, edit and delete them. The
 * built-ins are named, not listed: they cannot be changed.
 */
export function MeetingTemplatesSection() {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const canManage = canManageMeetingTemplates(workspace.role);
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const templates = useMeetingTemplates(orgId);

  // null: closed; "new": adding; a template: editing it.
  const [editing, setEditing] = React.useState<PublicMeetingTemplate | "new" | null>(null);
  const [deleting, setDeleting] = React.useState<PublicMeetingTemplate | null>(null);

  const all = templates.data ?? [];
  const own = workspaceTemplates(all);
  const builtIns = all.filter((t) => t.builtIn).map((t) => t.name);
  const refresh = () => qc.invalidateQueries({ queryKey: qk.meetingTemplates(orgId) });

  const remove = async () => {
    if (!deleting) return;
    try {
      await client.meetings.templates.delete(orgId, deleting.id);
      await refresh();
      toast("Template deleted");
    } catch (err) {
      toast(templateErrorMessage(err, "delete"));
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">Meeting templates</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">
            The sections Enhance writes after the summary, decisions and action items.
            {builtIns.length > 0 ? ` Built in: ${builtIns.join(", ")}.` : null}
          </p>
        </div>
        {canManage ? (
          <Button size="sm" variant="secondary" onClick={() => setEditing("new")} disabled={!canAddTemplate(all)}>
            <Plus aria-hidden />
            Add template
          </Button>
        ) : null}
      </div>

      {templates.isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : templates.error ? (
        <p className="text-sm text-faint">Couldn&apos;t load the templates.</p>
      ) : own.length === 0 ? (
        <p className="rounded-md border border-border/70 px-4 py-3 text-sm text-faint">
          {canManage ? "No templates of this workspace's own yet." : "This workspace has no templates of its own."}
        </p>
      ) : (
        <ul className="divide-y divide-border/70 border-y border-border/70" aria-label="Meeting templates">
          {own.map((t) => {
            const sections = templateSections(t.instructions);
            return (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{t.name}</div>
                  {sections.length > 0 ? (
                    <div className="truncate text-xs text-muted-foreground">{sections.join(" · ")}</div>
                  ) : null}
                </div>
                {canManage ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="sm" variant="quiet" onClick={() => setEditing(t)}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      className="text-muted-foreground hover:text-destructive-strong"
                      onClick={() => setDeleting(t)}
                    >
                      Delete
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {canManage ? (
        <TemplateDialog
          orgId={orgId}
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => void refresh()}
        />
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete “${deleting?.name ?? ""}”?`}
        description="Meetings that use it go back to General."
        confirmLabel="Delete"
        onConfirm={remove}
      />
    </div>
  );
}

function TemplateDialog({
  orgId,
  editing,
  onClose,
  onSaved,
}: {
  orgId: string;
  editing: PublicMeetingTemplate | "new" | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { client } = useSession();
  const { toast } = useToast();
  const [draft, setDraft] = React.useState<TemplateDraft>({ name: "", instructions: "" });
  const [errors, setErrors] = React.useState<TemplateDraftErrors>({});
  const [saving, setSaving] = React.useState(false);

  // Start from the template being edited, or a short example for a new one.
  React.useEffect(() => {
    if (editing === null) return;
    setErrors({});
    setDraft(
      editing === "new"
        ? { name: "", instructions: "" }
        : { name: editing.name, instructions: editing.instructions },
    );
  }, [editing]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editing === null || saving) return;
    const found = templateDraftErrors(draft);
    setErrors(found);
    if (found.name || found.instructions) return;
    setSaving(true);
    try {
      if (editing === "new") {
        await client.meetings.templates.create(orgId, {
          name: draft.name.trim(),
          instructions: draft.instructions.trim(),
        });
        toast("Template added");
      } else {
        const changes = templateChanges(editing, draft);
        if (changes) {
          await client.meetings.templates.update(orgId, editing.id, changes);
          toast("Saved");
        }
      }
      onSaved();
      onClose();
    } catch (err) {
      toast(templateErrorMessage(err, editing === "new" ? "add" : "save"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={editing !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="w-[min(560px,calc(100vw-24px))]">
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <div className="space-y-1">
            <DialogTitle className="text-base font-semibold">
              {editing === "new" ? "Add a meeting template" : "Edit template"}
            </DialogTitle>
            <DialogDescription>
              Name each section as a <code className="font-mono text-xs">## Heading</code> and say what goes under it.
              The summary, decisions and action items come first in every template.
            </DialogDescription>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="template-name" className="block text-xs font-medium text-muted-foreground">
              Name
            </label>
            <Input
              id="template-name"
              value={draft.name}
              maxLength={MEETING_TEMPLATE_NAME_MAX_LENGTH}
              autoComplete="off"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? "template-name-error" : undefined}
              onChange={(e) => {
                setDraft((d) => ({ ...d, name: e.target.value }));
                if (errors.name) setErrors((x) => ({ ...(x.instructions ? { instructions: x.instructions } : {}) }));
              }}
            />
            {errors.name ? (
              <p id="template-name-error" role="alert" className="text-sm text-destructive-strong">
                {errors.name}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <label htmlFor="template-instructions" className="block text-xs font-medium text-muted-foreground">
              Sections
            </label>
            <textarea
              id="template-instructions"
              value={draft.instructions}
              placeholder={NEW_TEMPLATE_INSTRUCTIONS}
              maxLength={MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH}
              rows={10}
              aria-invalid={errors.instructions ? true : undefined}
              aria-describedby={errors.instructions ? "template-instructions-error" : undefined}
              onChange={(e) => {
                setDraft((d) => ({ ...d, instructions: e.target.value }));
                if (errors.instructions) setErrors((x) => ({ ...(x.name ? { name: x.name } : {}) }));
              }}
              className={cn(
                "block w-full resize-y rounded-sm border border-input bg-transparent px-2.5 py-2 font-mono text-base text-foreground transition-[border-color,box-shadow] md:text-sm",
                "focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35",
                "aria-[invalid=true]:border-destructive",
              )}
            />
            {errors.instructions ? (
              <p id="template-instructions-error" role="alert" className="text-sm text-destructive-strong">
                {errors.instructions}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {editing === "new" ? "Add template" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

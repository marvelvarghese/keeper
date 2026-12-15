"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useFrame } from "@/components/app/frame-context";
import { wrap } from "@/lib/api";
import { buildProfilePatch, DISPLAY_NAME_MAX, isDisplayNameValid } from "@/lib/profile";
import { qk } from "@/lib/query";
import { useSession } from "@/lib/session";
import { useSignOut } from "@/lib/use-account";
import { Field } from "./field";
import { CalendarSection } from "./calendar-section";
import { DeviceTranscription } from "./device-transcription";
import { UnsyncedChanges } from "./unsynced-changes";

const THEMES = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

/** My account: the name the person goes by, their email, the theme, log out. */
export function AccountSection() {
  const { user } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const signOut = useSignOut();
  const { theme, setTheme } = useTheme();

  const [name, setName] = React.useState(user?.displayName ?? "");
  const [saving, setSaving] = React.useState(false);
  const [leaving, setLeaving] = React.useState(false);

  // Seed the field from the profile. Keyed on the saved name, so an edit in
  // progress is never clobbered by a background refetch; a save re-seeds it.
  const savedName = user?.displayName ?? "";
  const seeded = user !== null;
  React.useEffect(() => {
    if (seeded) setName(savedName);
  }, [seeded, savedName]);

  if (!user) {
    return (
      <div className="space-y-6" aria-busy>
        {[0, 1, 2].map((i) => (
          <div key={i}>
            <Skeleton className="h-4 w-16" />
            <Skeleton className="mt-1.5 h-9 w-full max-w-[320px]" />
          </div>
        ))}
      </div>
    );
  }

  const valid = isDisplayNameValid(name);
  const patch = buildProfilePatch(user.displayName, name);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patch || !valid) return;
    setSaving(true);
    const r = await wrap(() => client.auth.updateProfile(patch));
    setSaving(false);
    if (!r.ok) {
      toast("Couldn't save your name");
      return;
    }
    // Write the saved profile back to the shared cache: the greeting and the
    // switcher follow at once, without a refetch.
    qc.setQueryData(qk.profile(), r.data.user);
    toast("Saved");
  };

  return (
    <div className="space-y-6">
      <Field label="Name" htmlFor="display-name">
        <form onSubmit={save} className="flex max-w-[400px] gap-2">
          <Input
            id="display-name"
            value={name}
            maxLength={DISPLAY_NAME_MAX}
            autoComplete="name"
            placeholder="Your name"
            aria-invalid={valid ? undefined : true}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" variant="secondary" className="h-9" loading={saving} disabled={!patch || !valid}>
            Save
          </Button>
        </form>
      </Field>

      <Field label="Email">
        <div className="break-all">{user.email}</div>
      </Field>

      <Field label="Theme">
        <Select value={theme ?? "system"} onValueChange={setTheme}>
          <SelectTrigger className="w-[160px]" aria-label="Theme">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THEMES.map((t) => (
              <SelectItem key={t.value} value={t.value}>
                {t.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <CalendarSection />
      <UnsyncedChanges />
      <DeviceTranscription />

      <div className="border-t pt-5">
        <Button
          variant="secondary"
          loading={leaving}
          onClick={() => {
            setLeaving(true);
            void signOut();
          }}
        >
          Log out
        </Button>
      </div>
    </div>
  );
}

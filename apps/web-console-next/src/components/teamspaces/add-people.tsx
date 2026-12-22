"use client";

import * as React from "react";
import { useFrame } from "@/components/app/frame-context";
import { useGroups } from "@/components/groups/use-groups";
import { Input } from "@/components/ui/input";
import { addableGroups } from "@/lib/groups";
import { addablePeople, type AddablePerson } from "@/lib/teamspaces";
import { useMembers } from "@/lib/use-members";

/** Type part of a name or email and pick: a member (`usr_…`), or a group (`grp_…`) where groups are offered. */
export function AddPeople({
  inside,
  busy,
  withGroups = false,
  onAdd,
}: {
  /** The ids already there. */
  inside: ReadonlySet<string>;
  busy: boolean;
  withGroups?: boolean;
  onAdd: (id: string) => Promise<void>;
}) {
  const { workspace } = useFrame();
  const members = useMembers(workspace.id);
  const groups = useGroups(workspace.id, withGroups);
  const [typed, setTyped] = React.useState("");
  const input = React.useRef<HTMLInputElement>(null);
  const found: AddablePerson[] = [...(withGroups ? addableGroups(typed, groups.data ?? [], inside) : []), ...addablePeople(typed, members.data ?? [], inside)];
  const add = async (id: string) => {
    if (busy) return;
    setTyped("");
    input.current?.focus();
    await onAdd(id);
  };
  return (
    <div>
      <Input
        ref={input}
        value={typed}
        placeholder={withGroups ? "Add people or groups" : "Add people by name or email"}
        aria-label={withGroups ? "Add people or groups by name or email" : "Add people by name or email"}
        autoComplete="off"
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && found[0]) {
            e.preventDefault();
            void add(found[0].subjectId);
          } else if (e.key === "Escape" && typed !== "") {
            // The first Escape clears the field; the next closes the dialog.
            e.stopPropagation();
            setTyped("");
          }
        }}
      />
      <div aria-live="polite">
        {found.length > 0 ? (
          <ul aria-label={withGroups ? "People and groups to add" : "People to add"} className="mt-1 rounded-md border p-1">
            {found.map((p) => (
              <li key={p.subjectId}>
                <button
                  type="button"
                  onClick={() => void add(p.subjectId)}
                  className="flex h-8 w-full items-baseline gap-2 rounded-sm px-2 text-left text-sm leading-8 hover:bg-hover touch:h-11 touch:leading-[44px]"
                >
                  <span className="truncate">{p.name}</span>
                  {p.detail ? <span className="truncate text-xs text-muted-foreground">{p.detail}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : typed.trim() !== "" && members.data ? (
          <p className="mt-1.5 text-xs text-muted-foreground">{withGroups ? "No other member or group matches." : "No other member matches."} Invite new people in Settings, Members.</p>
        ) : null}
      </div>
    </div>
  );
}

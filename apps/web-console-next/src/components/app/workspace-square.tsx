import { cn } from "@/lib/cn";
import { workspaceInitial } from "@/lib/workspace";

/** The workspace's letter in a rounded square. */
export function WorkspaceSquare({ name, className }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-sm bg-selected text-xs font-semibold text-foreground",
        className,
      )}
    >
      {workspaceInitial(name)}
    </span>
  );
}

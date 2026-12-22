import { Users } from "lucide-react";
import { cn } from "@/lib/cn";

/** A teamspace's emoji, or the quiet people mark when it has none. */
export function TeamspaceIcon({ icon, className }: { icon: string | null; className?: string }) {
  return icon ? (
    <span className={cn("inline-flex w-[18px] shrink-0 justify-center text-[15px] leading-none", className)} aria-hidden>
      {icon}
    </span>
  ) : (
    <Users className={cn("h-4 w-[18px] shrink-0 text-faint", className)} aria-hidden />
  );
}

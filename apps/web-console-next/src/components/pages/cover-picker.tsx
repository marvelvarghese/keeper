"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { Upload } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { COVER_PRESET_SPECS, presetCoverValue } from "@/lib/covers";
import { validateUploadSize } from "@/lib/files";
import { useSession } from "@/lib/session";

export function CoverPicker({
  orgId,
  pageId,
  cover,
  onPick,
  open,
  onOpenChange,
  align = "start",
  children,
}: {
  orgId: string;
  pageId: string;
  cover: string | null;
  onPick: (cover: string | null) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  align?: "start" | "end";
  children: React.ReactNode;
}) {
  const { resolvedTheme } = useTheme();
  const { client } = useSession();
  const { toast } = useToast();
  const [tab, setTab] = React.useState<"gallery" | "upload">("gallery");
  const [uploading, setUploading] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const isDark = resolvedTheme === "dark";

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const check = validateUploadSize(file);
    if (!check.ok) {
      toast(check.message);
      return;
    }
    setUploading(true);
    try {
      const res = await client.pages.uploadFile(orgId, pageId, file);
      onPick(res.file.id);
      onOpenChange(false);
    } catch {
      toast("Couldn't upload cover");
    } finally {
      setUploading(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        sheet
        align={align}
        className="w-[min(340px,calc(100vw-16px))] p-2.5"
        aria-label="Page cover"
      >
        <div className="mb-2 flex items-center justify-between border-b border-border pb-1.5">
          <div className="flex items-center gap-1" role="tablist" aria-label="Cover source">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "gallery"}
              onClick={() => setTab("gallery")}
              className={cn(
                "h-7 rounded-[4px] px-2 text-xs font-medium transition-colors",
                tab === "gallery"
                  ? "bg-selected text-foreground"
                  : "text-muted-foreground hover:bg-hover hover:text-foreground",
              )}
            >
              Gallery
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "upload"}
              onClick={() => setTab("upload")}
              className={cn(
                "h-7 rounded-[4px] px-2 text-xs font-medium transition-colors",
                tab === "upload"
                  ? "bg-selected text-foreground"
                  : "text-muted-foreground hover:bg-hover hover:text-foreground",
              )}
            >
              Upload
            </button>
          </div>
          {cover ? (
            <button
              type="button"
              onClick={() => {
                onPick(null);
                onOpenChange(false);
              }}
              className="h-7 rounded-[4px] px-2 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              Remove
            </button>
          ) : null}
        </div>

        {tab === "gallery" ? (
          <div className="grid grid-cols-3 gap-2" role="listbox" aria-label="Cover presets">
            {COVER_PRESET_SPECS.map((spec) => {
              const value = presetCoverValue(spec.id);
              const selected = cover === value;
              return (
                <button
                  key={spec.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onPick(value);
                    onOpenChange(false);
                  }}
                  className={cn(
                    "group flex flex-col overflow-hidden rounded-[6px] border text-left transition-all",
                    selected
                      ? "border-primary ring-2 ring-primary/35"
                      : "border-border hover:border-foreground/30",
                  )}
                >
                  <span
                    className="block h-12 w-full"
                    style={{ background: isDark ? spec.dark : spec.light }}
                  />
                  <span className="px-1.5 py-1 text-xs text-muted-foreground group-hover:text-foreground">
                    {spec.label}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="py-2">
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void handleFileChange(e)}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
              className="flex h-9 w-full items-center justify-center gap-2 rounded-[6px] border border-border text-sm text-foreground hover:bg-hover disabled:opacity-50"
            >
              <Upload className="h-4 w-4 text-muted-foreground" aria-hidden />
              {uploading ? "Uploading…" : "Upload image"}
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

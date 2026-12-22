"use client";

import * as React from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";

/** A secret shown once, with Copy: an API key (KU-2), a webhook's signing secret (KU-3). */
export function SecretField({ label, value }: { label: string; value: string }) {
  const { toast } = useToast();
  const [copied, setCopied] = React.useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast(`${label} copied`);
    } catch {
      toast("Couldn't copy. Select the text and copy it.");
    }
  };

  return (
    <div className="flex items-center gap-2">
      <Input readOnly aria-label={label} value={value} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
      <Button type="button" size="sm" variant="secondary" className="shrink-0" onClick={() => void copy()}>
        {copied ? <Check className="mr-1 h-3.5 w-3.5" aria-hidden /> : <Copy className="mr-1 h-3.5 w-3.5" aria-hidden />}
        Copy
      </Button>
    </div>
  );
}

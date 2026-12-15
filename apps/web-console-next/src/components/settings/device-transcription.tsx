"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { isDesktopApp } from "@/lib/desktop";
import { readDeviceTranscription, writeDeviceTranscription } from "@/lib/local-state";
import {
  downloadModel,
  formatBytes,
  modelStatus,
  modelView,
  removeModel,
  type ModelStatus,
} from "@/lib/meetings/device-transcription";
import { tauriBridge } from "@/lib/meetings/native-capture";
import { Field } from "./field";

/**
 * Settings → My account → Transcribe on this device (keeper-meetings KG-12):
 * inside the desktop app only, and only when its shell offers the model
 * commands. Download the speech model (once; nothing is downloaded until
 * the member presses the button), turn device transcription on or off,
 * remove the model. Nothing shows anywhere else.
 */
export function DeviceTranscription() {
  const { toast } = useToast();
  const [status, setStatus] = React.useState<ModelStatus | null>(null);
  const [enabled, setEnabled] = React.useState(true);
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirmRemove, setConfirmRemove] = React.useState(false);

  React.useEffect(() => {
    if (!isDesktopApp()) return;
    let alive = true;
    setEnabled(readDeviceTranscription());
    void modelStatus(tauriBridge()).then((s) => {
      if (alive) setStatus(s);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (!status) return null;
  const bridge = tauriBridge();
  if (!bridge) return null;
  const view = modelView(status, progress, error);

  const onDownload = async () => {
    setBusy(true);
    setError(null);
    setProgress({ done: status.bytesDone, total: status.bytesTotal });
    try {
      const next = await downloadModel(bridge, (done, total) => setProgress({ done, total }));
      setStatus(next);
      toast("The speech model is ready. Meetings recorded here are transcribed on this computer.");
    } catch (err) {
      const message = err instanceof Error ? err.message : typeof err === "string" ? err : "unknown error";
      setError(message);
      toast("Couldn't download the speech model");
      setStatus((await modelStatus(bridge)) ?? status);
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };

  const onRemove = async () => {
    setConfirmRemove(false);
    setBusy(true);
    try {
      setStatus(await removeModel(bridge));
      setError(null);
    } catch {
      toast("Couldn't remove the speech model");
    } finally {
      setBusy(false);
    }
  };

  const onToggle = (on: boolean) => {
    setEnabled(on);
    writeDeviceTranscription(on);
  };

  return (
    <Field label="Transcribe on this device">
      <p className="mb-2 text-sm text-muted-foreground">
        Memorize can write the transcript of a meeting recorded here on this computer, even with no connection. The
        recording itself then never leaves this computer: only the text is saved to Keeper. It uses whisper.cpp and a
        speech model from its official repository ({formatBytes(status.bytesTotal)}, checked before use).
      </p>
      <p className="mb-3 text-sm">{view.line}</p>
      <div className="flex flex-wrap items-center gap-2">
        {view.action ? (
          <Button size="sm" variant="secondary" loading={busy} onClick={() => void onDownload()}>
            {view.action.label}
          </Button>
        ) : null}
        {view.canToggle ? (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={enabled}
              onChange={(e) => onToggle(e.target.checked)}
              disabled={busy}
            />
            Transcribe meetings recorded on this computer
          </label>
        ) : null}
        {view.canRemove ? (
          <Button size="sm" variant="quiet" disabled={busy && !progress} onClick={() => setConfirmRemove(true)}>
            {progress ? "Cancel and remove" : "Remove"}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove the speech model?"
        description="Meetings recorded here will be transcribed by Keeper again, from their audio. You can download the model again later."
        confirmLabel="Remove"
        onConfirm={onRemove}
      />
    </Field>
  );
}

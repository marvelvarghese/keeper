"use client";

import * as React from "react";
import { Trash2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SNAPSHOTS_MAX_PER_MEETING, type ListSnapshotsResponse, type PublicSnapshot } from "@saas/contracts/meetings";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { parseKeeperFileId } from "@/lib/files";
import { formatStamp } from "@/lib/meetings/meeting-flow";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";

const NONE: PublicSnapshot[] = [];
/** While a meeting records, here or elsewhere, how often its slides are asked for. */
const RECORDING_EVERY_MS = 15_000;
/** A signed address lasts an hour: ask again before that. */
const ADDRESS_FRESH_MS = 50 * 60_000;

/** KY-1: a meeting's slides, by the moment they were shown. None is as good as an answer: the transcript stands without them. */
export function useSnapshots(orgId: string, meetingId: string, enabled: boolean, recording: boolean): PublicSnapshot[] {
  const { client } = useSession();
  const q = useQuery({
    queryKey: qk.snapshots(orgId, meetingId),
    queryFn: () => client.meetings.listSnapshots(orgId, meetingId),
    enabled,
    retry: false,
    // The hundredth is the last.
    refetchInterval: (query) => (recording && (query.state.data?.snapshots.length ?? 0) < SNAPSHOTS_MAX_PER_MEETING ? RECORDING_EVERY_MS : false),
  });
  return enabled ? (q.data?.snapshots ?? NONE) : NONE;
}

/** One slide among what was said: its moment, the picture, and Delete. The picture opens larger. */
export function SlideCard({ orgId, meetingId, slide, editable }: { orgId: string; meetingId: string; slide: PublicSnapshot; editable: boolean }) {
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [large, setLarge] = React.useState(false);
  const [asking, setAsking] = React.useState(false);
  const at = formatStamp(slide.atMs);
  const fileId = parseKeeperFileId(slide.url);
  // A hundred of them are not all asked for at once: each when it comes near.
  const box = React.useRef<HTMLLIElement>(null);
  const [near, setNear] = React.useState(false);
  React.useEffect(() => {
    if (!box.current) return;
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "400px" });
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  const address = useQuery({
    queryKey: ["file-address", orgId, fileId],
    queryFn: () => client.pages.getFile(orgId, fileId!),
    enabled: near && fileId !== null,
    staleTime: ADDRESS_FRESH_MS,
    refetchInterval: ADDRESS_FRESH_MS,
    retry: 1,
  });
  const src = address.data?.downloadUrl;

  const remove = async () => {
    try {
      await client.meetings.deleteSnapshot(orgId, meetingId, slide.id, slide.inNotes === true);
      qc.setQueryData<ListSnapshotsResponse>(qk.snapshots(orgId, meetingId), (data) => data && { snapshots: data.snapshots.filter((s) => s.id !== slide.id) });
    } catch (err) {
      const { status, code } = (err ?? {}) as { status?: number; code?: string };
      // Put in the notes since this list was read: the next question says so.
      if (code === "snapshot_in_notes") toast("This slide is in the notes now. Delete it again to take it out of there too.");
      else if (status !== 404) return toast("Couldn't delete the slide");
      void qc.invalidateQueries({ queryKey: qk.snapshots(orgId, meetingId) });
    }
  };

  return (
    <li ref={box}>
      <div className="mb-1 flex h-7 items-center gap-2.5 text-sm">
        <span className="font-bold text-foreground">Slide</span>
        <span className="tabular-nums text-muted-foreground">{at}</span>
        {editable ? (
          <Button size="icon" variant="quiet" className="ml-auto" aria-label={`Delete the slide at ${at}`} onClick={() => setAsking(true)}>
            <Trash2 aria-hidden />
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label={`Open the slide at ${at}`}
        disabled={!src}
        onClick={() => setLarge(true)}
        className="block w-full overflow-hidden rounded-lg border bg-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={{ aspectRatio: `${slide.width} / ${slide.height}` }}
      >
        {src ? <img src={src} alt={`What was shown at ${at}`} className="h-full w-full object-contain" /> : null}
        {address.isError ? <span className="text-sm text-muted-foreground">Couldn&apos;t load this slide</span> : null}
      </button>
      <Dialog open={large} onOpenChange={setLarge}>
        <DialogContent className="max-w-[min(1200px,94vw)]" aria-describedby={undefined}>
          <DialogTitle className="text-sm">Slide at {at}</DialogTitle>
          {src ? <img src={src} alt={`What was shown at ${at}`} className="mt-3 max-h-[80vh] w-full rounded-md object-contain" /> : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Delete the slide at ${at}?`}
        description={slide.inNotes ? "It is in the notes, and is deleted there too, for everyone. It can't be brought back." : "It is deleted for everyone and can't be brought back."}
        confirmLabel="Delete"
        onConfirm={remove}
      />
    </li>
  );
}

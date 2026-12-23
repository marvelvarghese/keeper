// KW-2: what someone in a recorded meeting sees. A server component with no
// script: links and one form. Every sentence must stay true (risk KW-B).

import { Button } from "@/components/ui/button";
import { heardLine, sinceLine, type RecordingView } from "@/lib/public-recording";

export function RecordingPage({ token, view, app, now }: { token: string; view: RecordingView; app: string; now: number }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[460px] flex-col justify-center gap-4 px-6 py-12 text-[15px] leading-relaxed text-foreground">
      <Content token={token} view={view} app={app} now={now} />
    </main>
  );
}

const TITLE = "text-[26px] font-semibold leading-tight tracking-tight";
const QUIET = "text-muted-foreground";

function StopForm({ token }: { token: string }) {
  return (
    <form method="post" action={`/r/${token}/stop`} className="mt-2 flex flex-wrap gap-2">
      <Button type="submit" variant="destructive" size="lg">
        Stop recording
      </Button>
      <Button asChild variant="secondary" size="lg">
        <a href={`/r/${token}`}>Cancel</a>
      </Button>
    </form>
  );
}

function Content({ token, view, app, now }: { token: string; view: RecordingView; app: string; now: number }) {
  if (view.kind === "over") {
    return (
      <>
        <h1 className={TITLE}>Nothing is being recorded here</h1>
        <p className={QUIET}>The recording has ended, or this link is not complete.</p>
      </>
    );
  }
  if (view.kind === "stopped") {
    return (
      <>
        <h1 className={TITLE}>The recording is stopped</h1>
        <p>Someone in the meeting stopped it, and it can&apos;t be resumed.</p>
        <p className={QUIET}>What was written down before that is kept. Ask the person who recorded to delete it if you want it gone.</p>
      </>
    );
  }
  if (view.kind === "unknown") {
    return (
      <>
        <h1 className={TITLE}>This page couldn&apos;t be loaded</h1>
        {view.failed ? (
          <p role="alert" className="text-destructive">
            It couldn&apos;t be stopped. Try again, or ask the person who records to stop it.
          </p>
        ) : null}
        <p>Try again in a minute. If the meeting is being recorded, you can still stop it for good.</p>
        <StopForm token={token} />
      </>
    );
  }
  if (view.kind === "ask") {
    return (
      <>
        <h1 className={TITLE}>Stop this recording?</h1>
        {view.failed ? (
          <p role="alert" className="text-destructive">
            It couldn&apos;t be stopped. Try again, or ask {view.recorder} to stop it.
          </p>
        ) : null}
        <p>It ends for good: {view.recorder} is told that someone stopped it, not who, and can&apos;t resume it.</p>
        <p className={QUIET}>What was {view.pictures ? "kept" : "written down"} so far {view.pictures ? "stays" : "is kept"}. Ask {view.recorder} to delete it if you want it gone.</p>
        <StopForm token={token} />
      </>
    );
  }
  const quiet = view.kind === "quiet";
  return (
    <>
      <h1 className={`${TITLE} break-words`}>
        {view.recorder} {quiet ? "was" : "is"} recording this meeting
      </h1>
      <p className={QUIET}>
        {sinceLine(view.since, now)}
        {quiet ? ` ${heardLine(view.heardAt, now)}` : ""}
      </p>
      {quiet ? <p>It may be over, or {view.recorder}&apos;s device may be offline and still recording. Stopping it covers both.</p> : null}
      <p>
        {app} writes down what is said, for {view.recorder}&apos;s notes. The sound is deleted once it is written down, at most a day
        after the meeting. {view.pictures ? "Pictures of the slides shown are kept with it. Both are" : "The text is"} theirs to keep, share or delete.
      </p>
      <p className="mt-2">
        <Button asChild variant="destructive" size="lg">
          <a href={`/r/${token}?stop=1`}>Stop recording</a>
        </Button>
      </p>
    </>
  );
}

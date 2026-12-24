// keeper-followup KX-6 (design §6): a meeting's notes posted to a Slack
// channel once they are ready. The workspace's scheduler calls
// `runDueNotePosts` on its alarm, beside automations (KU-4).
//
// A post is made as whoever chose the channel, with the access they have at
// that moment: they must be able to edit the page. What is under a
// restriction is never posted. The words are the page's own as it is then:
// its title, up to five points of its Enhanced notes and a link; never the
// transcript, nor what the member typed.
//
// Whoever chose it agreed to the people who read the channel and the
// teamspace then. With another URL it may be another channel, and a teamspace
// that has been closed since was not closed to them: neither is posted until
// it is chosen again.
//
// Once for a meeting: a message Slack took but did not answer for is not sent
// again, unlike an automation's (KU-6), and its log says it may have arrived.

import { ENHANCED_NOTES_HEADING } from "@saas/contracts/meetings";
import type { NotePostsPaused } from "@saas/contracts/note-posts";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { createNotePostsRepository, createSlackRepository, NOTE_POST_RETRY_MINUTES, type NotePost, type NotePostsRepository, type NoteRule, type NoteScope, type SlackDestination } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, type BlockRow, type Page } from "@saas/db/pages";
import { AccessUnavailableError, accessTo, atLeast, workspaceAccess } from "../access.js";
import { personAs, watched } from "../automations/run.js";
import { metered, type Meter } from "../automations/meter.js";
import { readBlocks } from "../doc/merge.js";
import type { Env } from "../env.js";
import { pagePublicId } from "../ids.js";
import { workspaceSlugAs } from "../inbox-email.js";
import { isRestricted, isUnnamed } from "../unnamed-events.js";
import { appendSlackEvent } from "./events.js";
import { sendToSlack, type SlackMessage } from "./send.js";

const POSTS_PER_ALARM = 10;
export const POINTS_MAX = 5;
const POINT_MAX_CHARS = 300;
/** How long a message waits for its channel's turn before it goes back in the queue. */
const WAIT_MS = 5_000;

const NOTHING = /^(none( recorded)?|n\/a|-)\.?$/i;
/** A point as it is read outside Keeper: on one line, without the moment it was said at (KG-26). */
const tidy = (text: string) => {
  const line = text.replace(/\s*\[?\b\d{1,3}:[0-5]\d\b\]?\s*$/, "").replace(/\s+/g, " ").trim();
  return line.length > POINT_MAX_CHARS ? `${line.slice(0, POINT_MAX_CHARS - 1).replace(/\s+\S*$/, "")}…` : line;
};
const LIST = new Set(["bulletListItem", "numberedListItem", "checkListItem", "toggleListItem"]);

type Block = Pick<BlockRow, "type" | "text" | "props">;
const levelOf = (b: Block) => (typeof b.props.level === "number" ? b.props.level : 1);

/** What Enhance wrote, without its heading. What the member typed themselves is not posted. */
function enhanced(blocks: readonly Block[]): readonly Block[] {
  const start = blocks.reduce((at, b, i) => (b.type === "heading" && b.text.trim() === ENHANCED_NOTES_HEADING ? i : at), -1);
  if (start < 0) return [];
  const rest = blocks.slice(start + 1);
  const end = rest.findIndex((b) => b.type === "heading" && levelOf(b) <= levelOf(blocks[start]!));
  return end < 0 ? rest : rest.slice(0, end);
}

/** Up to five points of the notes: what was decided, then who does what, then the rest of their lists, then their first paragraphs. */
export function notePoints(page: readonly Block[]): string[] {
  const blocks = enhanced(page);
  const decided: string[] = [];
  const todo: string[] = [];
  const lists: string[] = [];
  const paragraphs: string[] = [];
  let under = "";
  for (const { type, text } of blocks) {
    if (type === "heading") {
      under = text.trim().toLowerCase();
      continue;
    }
    const point = tidy(text);
    if (point.length < 2 || NOTHING.test(point)) continue;
    if (LIST.has(type)) (under === "decisions" ? decided : under === "action items" ? todo : lists).push(point);
    else if (type === "paragraph") paragraphs.push(point);
  }
  const listed = [...new Set([...decided, ...todo, ...lists])];
  return (listed.length > 0 ? listed : [...new Set(paragraphs)]).slice(0, POINTS_MAX);
}

export function noteMessage(page: Pick<Page, "title">, blocks: readonly Block[], url: string): SlackMessage {
  const title = page.title.replace(/\s+/g, " ").trim() || "Untitled";
  return { text: [title, ...notePoints(blocks).map((p) => `• ${p}`)].join("\n"), link: { url, title: "Open the notes" } };
}

/** What whoever chooses the channel now agrees to. */
export async function seenNow(repo: NotePostsRepository, orgId: string, s: NoteScope, destination: SlackDestination): Promise<Pick<NoteRule, "channelSeen" | "accessSeen">> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(destination.urlEnc)));
  return {
    channelSeen: [...hash].map((b) => b.toString(16).padStart(2, "0")).join(""),
    accessSeen: s.scope === "teamspace" ? ((await repo.teamspaceAccess(orgId, s.scopeId)) ?? "private") : null,
  };
}

const CLOSED = ["open", "closed", "private"];
/** Why nothing is posted until the channel is chosen again. */
export async function pausedFor(repo: NotePostsRepository, rule: NoteRule, destination: SlackDestination): Promise<NotePostsPaused | null> {
  const now = await seenNow(repo, rule.orgId, rule, destination);
  if (now.channelSeen !== rule.channelSeen) return "channel";
  return now.accessSeen !== null && CLOSED.indexOf(now.accessSeen) > CLOSED.indexOf(rule.accessSeen ?? "open") ? "teamspace" : null;
}

/** Not posted, and trying again will not change that. */
class Skip extends Error {}
/** Not now. */
class Pause extends Error {
  constructor(readonly afterMs: number) {
    super("paused");
  }
}
class Failed extends Error {
  constructor(
    message: string,
    readonly final = false,
  ) {
    super(message);
  }
}

async function postOne(env: Env, executor: SqlExecutor, repo: NotePostsRepository, post: NotePost): Promise<void> {
  const orgId = post.orgId as Uuid;
  const requestId = `note-post-${post.id}`;
  const rule = await repo.ruleById(orgId, post.ruleId);
  if (!rule || rule.destinationId !== post.destinationId) throw new Skip("Another channel was chosen, or none, before it was posted");
  if (!(await repo.notesAllowed(orgId))) throw new Skip("This workspace has turned AI notes off");
  const channels = createSlackRepository(executor);
  const destination = await channels.get(orgId, post.destinationId);
  if (!destination) throw new Skip("The channel was removed from Settings");
  if (destination.disabledAt) throw new Skip(`${destination.name} is turned off in Settings`);
  const paused = await pausedFor(repo, rule, destination);
  if (paused) throw new Skip(paused === "channel" ? `${destination.name} has a new webhook, and was not chosen again since` : "The teamspace is less open than when the channel was chosen");
  const wait = destination.nextSendMs - Date.now();
  if (wait > WAIT_MS) throw new Pause(wait);

  const page = await createPagesRepository(executor).getPage(orgId, post.pageId as Uuid);
  if (!page.ok && page.error.kind !== "not_found") throw new Failed("The page could not be read");
  if (!page.ok || page.value.trashedAt) throw new Skip("The page is in the trash");
  if (await isRestricted(executor, orgId, post.pageId)) throw new Skip("The page is restricted");
  if (rule.scope === "teamspace" ? page.value.teamspaceId !== rule.scopeId : await isUnnamed(executor, orgId, { teamspaceId: page.value.teamspaceId })) {
    throw new Skip(rule.scope === "teamspace" ? "The page was moved out of the teamspace" : "The page is in a teamspace that is not open to everyone");
  }
  const access = watched(env);
  if (!access) throw new Failed("Keeper could not check access");
  const author = await personAs(env, rule.author, requestId);
  if (!author) throw new Failed("Keeper could not check who it posts as");
  if (!(await workspaceAccess(access.bindings, author, orgId, requestId)).member) {
    if (access.failed()) throw new Failed("Keeper could not check access");
    throw new Skip("Whoever chose the channel is no longer in the workspace");
  }
  if (!atLeast(await accessTo(access.bindings, author, orgId, post.pageId, requestId), "edit")) {
    if (access.failed()) throw new Failed("Keeper could not check access");
    throw new Skip("Whoever chose the channel can't edit this page");
  }
  const blocks = await readBlocks(executor, { orgId, pageId: post.pageId as Uuid });
  if (!blocks.ok) throw new Failed("The page could not be read");
  const origin = env.APP_ORIGIN?.replace(/\/+$/, "");
  const slug = await workspaceSlugAs(env, orgId, author, requestId);
  // A post is a summary with a way to the notes: without the way it waits.
  if (!origin || !slug) throw new Failed("The page's address could not be made");

  const result = await sendToSlack(env, channels, destination, noteMessage(page.value, blocks.value.blocks, `${origin}/w/${encodeURIComponent(slug)}/p/${pagePublicId(post.pageId)}`), WAIT_MS);
  if (result.ok) return;
  if ("busy" in result) throw new Pause(WAIT_MS);
  if (result.turnedOff) {
    const reason = (await channels.get(orgId, destination.id))?.disabledReason ?? null;
    await appendSlackEvent(executor, "slack.channel_turned_off", destination, { actorType: "system", actorId: "pages-worker", requestId }, `Turned off the Slack channel ${destination.name}`, { reason });
  }
  if (result.unsure) throw new Failed(`${result.problem}. The message may have arrived`, true);
  throw new Failed(result.problem, result.final);
}

export async function runDueNotePosts(given: Env, orgId: Uuid, now: Date = new Date(), meter: Meter = metered(given)): Promise<number> {
  const env = meter.env;
  if (!env.PLATFORM_DB) return 0;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createNotePostsRepository(executor);
    await repo.failStuck(orgId, now);
    let ran = 0;
    for (const id of await repo.due(orgId, now.toISOString(), POSTS_PER_ALARM)) {
      if (meter.spent()) break;
      const post = await repo.claim(orgId, id, now.toISOString());
      if (!post) continue;
      ran += 1;
      const at = () => new Date().toISOString();
      try {
        await postOne(env, executor, repo, post);
        await repo.finish(orgId, id, "sent", null, at());
      } catch (thrown) {
        // Said of a post that was not made, all but what is `final` because it is not known.
        const err = thrown instanceof AccessUnavailableError ? new Failed("Keeper could not check access") : thrown;
        if (err instanceof Pause) await repo.pause(orgId, id, new Date(Date.now() + err.afterMs).toISOString());
        else if (err instanceof Skip) await repo.finish(orgId, id, "skipped", err.message, at());
        else {
          if (!(err instanceof Failed)) console.warn(JSON.stringify({ msg: "note post failed", post: id, error: err instanceof Error ? err.name : "unknown" }));
          const message = err instanceof Failed ? err.message : "Something went wrong";
          const minutes = err instanceof Failed && !err.final ? NOTE_POST_RETRY_MINUTES[post.attempts - 1] : undefined;
          if (minutes === undefined) await repo.finish(orgId, id, "failed", message, at());
          else await repo.requeue(orgId, id, message, new Date(now.getTime() + minutes * 60_000).toISOString());
        }
      }
    }
    return ran;
  } finally {
    await executor.dispose();
  }
}

// The `Conversation` Durable Object (keeper-chat KH-1, design §1): one per
// conversation, named by its UUID. It runs the answer in progress and holds
// the member's sockets. The worker authorizes every request and hands it on
// (src/handlers/chat.ts); nothing reaches this object any other way.
//
// Cloudflare documents 32 Worker invocations a request, and a page read costs
// six. So each step — one model turn and the tools it asks for, at most three —
// runs in an alarm of its own, and everything the next step needs is in storage
// before it is scheduled. (On stage no count was ever met in an alarm; see the
// epic's IMPLEMENTATION-STATUS.) An alarm that dies is
// run again by the platform: its step starts over, and after MAX_ATTEMPTS the
// answer fails as `interrupted`.
//
// Storage holds the run and nothing else; when it ends, the answer is in
// kh_messages and storage is empty. Text is not stored as it streams: a socket
// that reconnects gets the answer so far from memory, and one that finds the
// step starting over gets it again from its start.
//
// Stop, a delete and a new socket arrive while an alarm waits for the model:
// they run in between, and Stop aborts the turn it is waiting for.

import {
  appendChatText,
  CHAT_LIVE_CLOSE_DONE,
  CHAT_LIVE_PROTOCOL,
  CHAT_MAX_CALLS_PER_STEP,
  CHAT_MAX_PAGE_REQUESTS_PER_STEP,
  CHAT_MAX_STEPS,
  type ChatDepth,
  type ChatLiveServerMessage,
  type ChatPart,
  type ChatProposalPart,
  type ChatRunError,
  type ChatScope,
  type ChatScript,
  type ChatToolPart,
  type ChatTraceStep,
  type ProposedBlock,
  type PublicChatMessage,
} from "@saas/contracts/chat";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import { renderSafeMarkdown } from "@saas/blocks/markdown-guard";
import { MEETING_LLM_TOKENS_METRIC } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createChatRepository, createMeetingSearch, createMeetingsRepository, type ConversationMessage } from "@saas/db/meetings";
import { resolveAudioStore } from "../audio/store.js";
import type { ActorContext } from "../authz.js";
import type { Env } from "../env.js";
import { chatMessagePublicId, parseMeetingPublicId } from "../ids.js";
import { toBase64 } from "../stt/workers-ai.js";
import { mayReadTranscript } from "../workspace-choices.js";
import { workersRuntime, type LiveRuntime } from "../live/session.js";
import { ChatModelError, resolveChatModel, type ChatModel, type ChatModelMessage, type ToolResultContent, type ChatTurnOutput, type ChatUsage } from "./model.js";
import { CHAT_SYSTEM, chatContext } from "./prompt.js";
import { createScriptedModel } from "./script.js";
import { finishParts, Sources, withoutCitations, type Source } from "./sources.js";
import { asData, line, plain, STEP_PICTURES_BYTES, type ToolResult } from "./tool.js";
import { CHAT_TOOLS, runTool, shownLabel, toolLabel, toolRequests } from "./tools.js";

/** The host of the worker's calls to the object. */
export const CONVERSATION_HOST = "https://conversation.internal";
/** Tries a step gets before the answer is given up. */
export const MAX_ATTEMPTS = 3;
/** The longest one turn of the model may take. */
export const TURN_TIMEOUT_MS = 5 * 60_000;
/** How often the workspace's choices are asked again while the model writes. */
export const CHOICES_EVERY_MS = 10_000;
/** Earlier messages the model is given: the latest, up to this many and this much. */
export const HISTORY_MESSAGES = 20;
export const HISTORY_CHARS = 60_000;
/** Of what an answer proposed, the most the next one is told. */
const PROPOSALS_CHARS = 8_000;
/** What a scripted run's trace keeps of each result. */
const TRACE_OUTPUT_MAX = 6_000;

/** What the worker sends to start an answer; the rows are already in D1. */
export interface StartRun {
  orgId: Uuid;
  orgPublicId: string;
  conversationId: Uuid;
  actor: ActorContext;
  requestId: string;
  answer: PublicChatMessage;
  /** The answer's own UUID. */
  answerId: Uuid;
  history: ChatModelMessage[];
  /** The member as others see them, for "my tasks". */
  memberName: string | null;
  /** The member's day, YYYY-MM-DD. */
  day: string;
  scope: ChatScope;
  /** What the member asked, as they wrote it (KH-4). */
  question: string;
  /** The meeting on the page asked about, when it was being recorded as the question was asked (KH-6). */
  liveMeetingId?: string;
  /** KE-8: the member's About me, when they let the chat read it. */
  about?: string;
  /** KH-7: as the member asked, or the workspace fixed. */
  depth?: ChatDepth;
  script?: ChatScript;
}

interface Run extends Omit<StartRun, "history"> {
  /** KY-2: a step gave the model slides: they are taken back when the workspace turns slides off. */
  slides?: boolean;
  step: number;
  attempt: number;
  /** Model messages in storage, one key each. */
  messages: number;
  /** The answer's parts from the steps that are over. */
  parts: ChatPart[];
  /** What the tools handed out, by number. */
  sources: Source[];
  tokens: number;
  trace: ChatTraceStep[];
}

/** `chat`: turned off. `transcript`: one the answer was given is now kept to who recorded it. */
type Barred = "chat" | "transcript";

const messageKey = (index: number): string => `message:${String(index).padStart(4, "0")}`;

/** A proposal and what became of it, so that "make it shorter" can be asked. */
function proposalLine({ change, state }: ChatProposalPart): string {
  const became = state === "applied" ? "The member applied it" : state === "undone" ? "The member applied it, then undid it" : "Not applied";
  const words = (blocks: readonly ProposedBlock[]): string => plain(renderSafeMarkdown(blocks as MarkdownBlock[], { includeBlockIds: false }));
  switch (change.kind) {
    case "append":
      return `${became}. An addition to ${line(change.title || "Untitled")}, ${change.pageId}:\n${words(change.blocks)}`;
    case "replace_blocks":
      return `${became}. In ${line(change.title || "Untitled")}, ${change.pageId}, in place of blocks ${change.blockIds.map((id) => line(id)).join(", ")}:\n${words(change.blocks)}`;
    case "create_page":
      return `${became}. A new page ${line(change.title)}, ${change.pageId}:\n${words(change.blocks)}`;
    case "add_rows":
    case "update_rows": {
      const name = new Map(change.columns.map((c) => [c.id, c.name]));
      const rows = change.rows.map((row) => `${line(row.title || "Untitled")}, ${row.id}: ${Object.entries("shown" in row ? row.shown : row.shownTo).map(([id, value]) => `${line(name.get(id) ?? id)} = ${line(value)}`).join("; ")}`);
      return `${became}. ${change.kind === "add_rows" ? "New rows" : "Changes to rows"} in ${line(change.title || "Untitled")}, ${change.databaseId}:\n${rows.join("\n")}`;
    }
  }
}

/**
 * The conversation so far as the model reads it: text only, whole messages, the
 * oldest left out first. What an answer cited goes before the next question,
 * as data, so "and who owns that?" can look at it again.
 */
export function historyMessages(messages: readonly ConversationMessage[]): ChatModelMessage[] {
  const out: ChatModelMessage[] = [];
  let room = HISTORY_CHARS;
  for (const message of [...messages].reverse()) {
    const text = (message.parts as ChatPart[])
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n\n")
      .trim();
    if (text.length === 0) continue;
    // The question itself always fits: it is shorter than the room.
    if (text.length > room) break;
    room -= text.length;
    if (message.role === "assistant") {
      out.unshift({ role: "assistant", content: withoutCitations(text) || "…" });
      const offered = (message.parts as ChatPart[]).flatMap((part) => (part.type === "proposal" ? [proposalLine(part)] : [])).join("\n").slice(0, PROPOSALS_CHARS);
      room -= offered.length;
      const cited = (message.parts as ChatPart[]).flatMap((part) => (part.type === "source" ? [`${line(part.title || "Untitled")} — ${part.kind}, ${part.pageId}${part.meetingId ? `, ${part.meetingId}` : ""}`] : []));
      const next = out[1];
      if (next?.role === "user" && (cited.length > 0 || offered)) {
        const before = [
          ...(cited.length > 0 ? [asData({ kind: "cited in your last answer" }, [...new Set(cited)].join("\n"))] : []),
          ...(offered ? [asData({ kind: "proposed in your last answer" }, offered)] : []),
        ];
        out[1] = { role: "user", content: `${before.join("\n")}\n\n${String(next.content)}` };
      }
    } else out.unshift({ role: "user", content: text });
  }
  // The first message must be the member's.
  while (out[0]?.role === "assistant") out.shift();
  return out;
}

export class Conversation {
  private readonly rt: LiveRuntime;
  private run: Run | null | undefined;
  /** The answer as the member sees it now: `run.parts` and the step under way. */
  private parts: ChatPart[] = [];
  private abort: AbortController | null = null;
  private stopping = false;
  /** KY-2: the workspace has slides turned off, as last asked. */
  private slidesOff = false;
  /** Set when the workspace no longer lets this answer be written (KW-4). */
  private barred: Barred | null = null;
  /** The step under way, if an alarm is running: it ends the answer, not the request that asked it to. */
  private stepping: Promise<void> | null = null;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
  ) {
    this.rt = env.LIVE_RUNTIME ?? workersRuntime;
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    await this.load();
    if (pathname === "/live" && request.headers.get("upgrade")?.toLowerCase() === "websocket") return this.accept(request);
    if (request.method !== "POST") return new Response("not found", { status: 404 });
    if (pathname === "/start") return this.start((await request.json()) as StartRun);
    if (pathname === "/stop") return Response.json({ stopped: await this.stop() });
    if (pathname === "/forget") return this.forget();
    return new Response("not found", { status: 404 });
  }

  // ── The run ──

  private async start(input: StartRun): Promise<Response> {
    // D1 lets one answer run at a time. One still here is over for D1: its end
    // was just written and its alarm is about to return, or it was given up on.
    this.abort?.abort();
    await this.stepping?.catch(() => undefined);
    const { history, ...rest } = input;
    const run: Run = { ...rest, step: 0, attempt: 0, messages: history.length, parts: [], sources: [], tokens: 0, trace: [] };
    await this.state.storage.deleteAll();
    const entries: Record<string, unknown> = { run };
    history.forEach((message, i) => (entries[messageKey(i)] = message));
    await this.state.storage.put(entries);
    this.run = run;
    this.parts = [];
    this.stopping = false;
    this.barred = null;
    this.broadcast({ type: "message", message: this.message() });
    await this.state.storage.setAlarm(this.rt.now());
    return new Response(null, { status: 204 });
  }

  /** End the answer where it is. True when one was running. */
  private async stop(): Promise<boolean> {
    if (!this.run) return false;
    this.stopping = true;
    this.abort?.abort();
    // Between two steps nothing is waiting: it ends here.
    if (!this.stepping) await this.finish("stopped", null);
    return true;
  }

  /** The conversation was deleted. */
  private async forget(): Promise<Response> {
    this.run = null;
    this.abort?.abort();
    for (const ws of this.state.getWebSockets()) this.close(ws);
    await this.state.storage.deleteAlarm();
    await this.state.storage.deleteAll();
    return new Response(null, { status: 204 });
  }

  async alarm(): Promise<void> {
    await this.load();
    if (!this.run || this.stepping) return;
    this.stepping = this.step(this.run);
    try {
      await this.stepping;
    } finally {
      this.stepping = null;
      this.abort = null;
    }
  }

  /** Whether the workspace still lets this answer be written. Throws when that is not known, which is not a yes: the step is tried again. */
  private async barredBy(run: Run, db: D1Database): Promise<Barred | null> {
    const executor = createSqlExecutor(db);
    const chosen = await createMeetingsRepository(executor).getWorkspacePrefs(run.orgId);
    if (!chosen.ok) throw new Error("the workspace's choices could not be read");
    // The transcripts first: they decide what of the answer is kept.
    const heard = run.sources.flatMap((s) => (s.heard && s.meetingId ? [parseMeetingPublicId(s.meetingId)!] : []));
    if (chosen.value.transcriptSharing !== "page" && heard.length > 0) {
      const meetings = await createMeetingSearch(executor).byIds(run.orgId, heard);
      if (!meetings.ok) throw new Error("the meetings could not be read");
      const theirs = new Set(meetings.value.filter((m) => mayReadTranscript(m, run.actor.subjectId)).map((m) => m.meetingId as string));
      // One that is gone, or in the trash, is not known to be theirs.
      if (!heard.every((id) => theirs.has(id))) return "transcript";
    }
    this.slidesOff = !chosen.value.snapshots;
    return chosen.value.aiChat ? null : "chat";
  }

  /**
   * Whether the answer may quote a transcript that is no longer the member's to
   * read. Asked however it ends; not known is yes.
   */
  private async quotesKept(run: Run, db: D1Database): Promise<boolean> {
    if (!run.sources.some((s) => s.heard)) return false;
    return this.barred === "transcript" || (await this.barredBy(run, db).catch(() => "transcript" as const)) === "transcript";
  }

  /** Asks again while the model writes, and cuts it off when the answer is no. */
  private watchChoices(run: Run, db: D1Database, abort: AbortController): () => void {
    let over = false;
    let cancel = (): void => undefined;
    const wait = (): void => {
      cancel = this.rt.setTimer(() => {
        void this.barredBy(run, db)
          // Not known just now: it is asked again, and once more before anything is kept.
          .catch(() => null)
          .then((by) => {
            if (over || this.run !== run) return;
            if (!by) return wait();
            this.barred = by;
            abort.abort();
          });
      }, CHOICES_EVERY_MS);
    };
    wait();
    return () => {
      over = true;
      cancel();
    };
  }

  private async step(run: Run): Promise<void> {
    if (this.stopping) return this.finish("stopped", null);
    run.attempt += 1;
    if (run.attempt > MAX_ATTEMPTS) return this.finish("failed", "interrupted");
    await this.state.storage.put("run", run);

    const model: ChatModel | null = run.script ? createScriptedModel(run.script, run.step) : resolveChatModel(this.env, run.depth);
    const { PAGES_WORKER: pages, PLATFORM_DB: db } = this.env;
    if (!model || !pages || !db) return this.finish("failed", "provider_error");
    // KW-4: what a workspace turns off is off at once: asked before the model is
    // given anything, now and then while it writes, and before what it wrote is kept.
    this.barred = await this.barredBy(run, db);
    // Deleted meanwhile.
    if (this.run !== run) return;
    if (this.barred) return this.finish("stopped", null);
    // A step that starts over takes back what it had shown.
    if (run.attempt > 1) {
      this.parts = run.parts;
      this.broadcast({ type: "message", message: this.message() });
    }

    const started = this.rt.now();
    const messages = await this.messages(run);
    const abort = new AbortController();
    this.abort = abort;
    // Stopped, or deleted, while the storage was read.
    if (this.stopping) abort.abort();
    const cancelTimeout = this.rt.setTimer(() => abort.abort(), TURN_TIMEOUT_MS);
    const cancelChoices = this.watchChoices(run, db, abort);
    let turn: ChatTurnOutput;
    try {
      turn = await model.turn({
        system: CHAT_SYSTEM,
        context: chatContext({ day: run.day, scope: run.scope, memberId: run.actor.subjectId, memberName: run.memberName, liveMeetingId: run.liveMeetingId ?? null, about: run.about ?? null }),
        tools: CHAT_TOOLS,
        messages,
        mayUseTools: run.step < CHAT_MAX_STEPS,
        signal: abort.signal,
        onText: (text) => {
          if (this.run !== run || abort.signal.aborted) return;
          this.parts = appendChatText(this.parts, text);
          this.broadcast({ type: "text", messageId: run.answer.id, text });
        },
      });
    } catch (err) {
      const failure = err instanceof ChatModelError ? err : null;
      await this.meter(run, failure?.usage ?? null);
      if (this.run !== run) return;
      if (this.stopping || this.barred) return this.finish("stopped", null);
      const code = failure?.code ?? "provider_error";
      return this.finish("failed", code === "aborted" ? "provider_error" : code);
    } finally {
      cancelTimeout();
      cancelChoices();
    }
    await this.meter(run, turn.usage);
    if (this.run !== run) return;
    this.barred ??= await this.barredBy(run, db);
    if (this.run !== run) return;
    if (this.barred) return this.finish("stopped", null);
    if (this.stopping) return this.finish("stopped", null);

    const calls = turn.wantsTools ? turn.content.flatMap((block) => (block.type === "tool_use" ? [block] : [])) : [];
    if (calls.length === 0) {
      const answered = this.parts.slice(run.parts.length).some((part) => part.type === "text" && part.text.trim().length > 0);
      return answered ? this.finish("done", null) : this.finish("failed", "empty_output");
    }

    // The first calls that fit the step; the rest are asked for again.
    let allowed = 0;
    for (let requests = 0; allowed < calls.length; allowed++) {
      requests += toolRequests(calls[allowed]!.name);
      if (!run.script?.uncapped && (allowed >= CHAT_MAX_CALLS_PER_STEP || requests > CHAT_MAX_PAGE_REQUESTS_PER_STEP)) break;
    }
    const base = this.parts;
    const shown: ChatToolPart[] = calls.slice(0, allowed).map((call) => ({
      type: "tool",
      id: call.id,
      name: call.name,
      label: toolLabel(call.name, call.input),
      status: "running",
    }));
    this.show([...base, ...shown]);

    const counted = countingFetcher(pages);
    const sources = new Sources(structuredClone(run.sources));
    const made = run.parts.filter((part): part is ChatProposalPart => part.type === "proposal");
    const proposals = [...made];
    const results = await Promise.all(
      calls.map(async (call, i) => {
        if (i >= allowed) return { ok: false, content: "Too much at once. Ask for this one again." };
        const result = await runTool(
          { pages: counted.fetcher, db, orgId: run.orgId, orgPublicId: run.orgPublicId, actor: run.actor, requestId: run.requestId, scope: run.scope, sources, store: resolveAudioStore(this.env), question: run.question, proposals },
          call.name,
          call.input,
        );
        shown[i] = { ...shown[i]!, ...(result.label ? { label: shownLabel(result.label) } : {}), status: result.ok ? "done" : "failed" };
        if (this.run === run && !this.stopping) this.show([...base, ...shown]);
        return result;
      }),
    );
    if (this.run !== run) return;
    if (this.stopping) return this.finish("stopped", null);
    // KH-4: shown with the answer; the member applies them once it is over.
    if (proposals.length > made.length) this.show([...this.parts, ...proposals.slice(made.length)]);

    const contents = withPictures(results);
    // The step is over: what the next one needs is stored in one write.
    const next: Run = {
      ...run,
      step: run.step + 1,
      attempt: 0,
      messages: run.messages + 2,
      parts: this.parts,
      sources: sources.list,
      ...(run.slides || results.some((r) => r.pictures?.length) ? { slides: true } : {}),
      trace: run.script
        ? [...run.trace, { step: run.step, ms: this.rt.now() - started, calls: Math.min(calls.length, allowed), bindingCalls: counted.results.length, results: counted.results, output: results.map((r) => r.content.slice(0, TRACE_OUTPUT_MAX)) }]
        : run.trace,
    };
    await this.state.storage.put({
      run: next,
      [messageKey(run.messages)]: { role: "assistant", content: turn.content },
      [messageKey(run.messages + 1)]: {
        role: "user",
        content: calls.map((call, i) => ({
          type: "tool_result",
          tool_use_id: call.id,
          content: contents[i]!,
          ...(results[i]!.ok ? {} : { is_error: true }),
        })),
      },
    });
    this.run = next;
    // Stop may have come during the write: this alarm is the one that must see it.
    if (this.stopping) return this.finish("stopped", null);
    await this.state.storage.setAlarm(this.rt.now());
  }

  private async messages(run: Run): Promise<ChatModelMessage[]> {
    const stored = await this.state.storage.list<ChatModelMessage>({ prefix: "message:" });
    const messages = [...stored.values()].slice(0, run.messages);
    return run.slides && this.slidesOff ? messages.map(withoutPictures) : messages;
  }

  /** Every turn is counted, a stopped or failed one too; one that did not reach the provider has no usage. */
  private async meter(run: Run, usage: ChatUsage | null): Promise<void> {
    const quantity = usage ? usage.inputTokens + usage.outputTokens : 0;
    if (!usage || quantity === 0 || !this.env.PLATFORM_DB) return;
    run.tokens += quantity;
    const executor = createSqlExecutor(this.env.PLATFORM_DB);
    const recorded = await createMeetingsRepository(executor).recordUsage(run.orgId, {
      id: crypto.randomUUID(),
      resourceId: "chat",
      metric: MEETING_LLM_TOKENS_METRIC,
      quantity,
      idempotencyKey: `${MEETING_LLM_TOKENS_METRIC}:chat:${run.answer.id}:${run.step}:${run.attempt}`,
      // Never the question, nor what was read: usage is read by admins.
      metadata: { kind: "chat", depth: run.depth ?? "fast", model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
      at: new Date(this.rt.now()),
    });
    if (!recorded.ok) this.log("chat.meter_failed", run);
  }

  /** The answer's end: kept in D1, shown, and the run forgotten. When D1 does not take it, an alarm tries again. */
  private async finish(status: "done" | "stopped" | "failed", error: ChatRunError | null): Promise<void> {
    const run = this.run;
    if (!run || !this.env.PLATFORM_DB) return;
    // Nothing is still being read once the answer is over.
    let parts = this.parts.map((part): ChatPart => (part.type === "tool" && part.status === "running" ? { ...part, status: "failed" } : part));
    // KW-4: then no word of it is kept: what it looked at, without what it looked for, and that it stopped.
    const bare = await this.quotesKept(run, this.env.PLATFORM_DB);
    if (this.run !== run) return;
    if (bare) {
      parts = parts.flatMap((part): ChatPart[] => (part.type === "tool" ? [{ ...part, label: toolLabel(part.name, {}) }] : []));
      if (status === "done") status = "stopped";
      // Should it not be saved now, a socket opened before it is gets no more than this.
      this.parts = parts;
    }
    // Its citations as links to what was read, and no other link.
    parts = finishParts(parts, run.sources);
    if (run.script && !bare) parts = [...parts, { type: "trace", steps: run.trace }];
    const executor = createSqlExecutor(this.env.PLATFORM_DB);
    const saved = await createChatRepository(executor).finish(run.orgId, run.answerId, { parts, status, error, tokens: run.tokens }, new Date(this.rt.now()));
    if (!saved.ok) {
      // Stop is a request, not an alarm: the alarm it leaves behind finishes.
      this.stopping ||= status === "stopped";
      await this.state.storage.setAlarm(this.rt.now() + 5_000);
      this.log("chat.finish_failed", run);
      return;
    }
    if (error) this.log("chat.failed", run, error);
    if (this.run !== run) return;
    this.parts = parts;
    this.broadcast({ type: "message", message: { ...this.message(), status, error, tokens: run.tokens } });
    this.run = null;
    this.stopping = false;
    for (const ws of this.state.getWebSockets()) this.close(ws);
    // Both asked for before anything else runs: a question that is waiting for
    // this one to end must not have its own run cleared.
    await Promise.all([this.state.storage.deleteAlarm(), this.state.storage.deleteAll()]);
  }

  // ── Sockets ──

  private accept(request: Request): Response {
    const { client, server } = this.rt.pair();
    this.state.acceptWebSocket(server, ["member"]);
    if (this.run) this.send(server, { type: "message", message: this.message() });
    else {
      this.send(server, { type: "idle" });
      this.close(server);
    }
    const offered = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim());
    return this.rt.upgrade(client, offered.includes(CHAT_LIVE_PROTOCOL) ? CHAT_LIVE_PROTOCOL : null);
  }

  /** The client has nothing to say on this socket. */
  webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): void {}

  webSocketClose(ws: WebSocket, code: number, _reason: string, _wasClean: boolean): void {
    this.close(ws, code === 1005 || code === 1006 ? 1000 : code);
  }

  webSocketError(ws: WebSocket, _error: unknown): void {
    this.close(ws, 1011);
  }

  private message(): PublicChatMessage {
    return { ...this.run!.answer, parts: this.parts, tokens: this.run!.tokens };
  }

  private show(parts: ChatPart[]): void {
    this.parts = parts;
    this.broadcast({ type: "message", message: this.message() });
  }

  private broadcast(message: ChatLiveServerMessage): void {
    for (const ws of this.state.getWebSockets()) this.send(ws, message);
  }

  private send(ws: WebSocket, message: ChatLiveServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Closing; its close handler tidies up.
    }
  }

  private close(ws: WebSocket, code = CHAT_LIVE_CLOSE_DONE): void {
    try {
      ws.close(code, "done");
    } catch {
      // Already closed.
    }
  }

  private async load(): Promise<void> {
    if (this.run !== undefined) return;
    const run = (await this.state.storage.get<Run>("run")) ?? null;
    if (this.run !== undefined) return;
    this.run = run;
    this.parts = run?.parts ?? [];
  }

  private log(msg: string, run: Run, error?: string): void {
    // eslint-disable-next-line no-console -- structured operational line; ids and codes only, never text
    console.warn(JSON.stringify({ level: "warn", msg, requestId: run.requestId, messageId: chatMessagePublicId(run.answerId), step: run.step, ...(error ? { error } : {}) }));
  }
}

/** KY-2: each result with its pictures, while one step's room for them lasts; one left out is said to be. */
export function withPictures(results: readonly ToolResult[]): Array<string | ToolResultContent[]> {
  let left = STEP_PICTURES_BYTES;
  return results.map((result) => {
    if (!result.pictures?.length) return result.content;
    const content: ToolResultContent[] = [{ type: "text", text: result.content }];
    for (const { label, bytes } of result.pictures) {
      const fits = bytes.byteLength <= left;
      if (fits) left -= bytes.byteLength;
      content.push({ type: "text", text: fits ? label : `${label} This picture did not fit beside the others. Ask for it by itself.` });
      if (fits) content.push({ type: "image", source: { type: "base64", media_type: "image/webp", data: toBase64(bytes) } });
    }
    return content;
  });
}

/** A message of tool results without its pictures. */
function withoutPictures(message: ChatModelMessage): ChatModelMessage {
  if (!Array.isArray(message.content)) return message;
  return {
    ...message,
    content: message.content.map((part) =>
      part.type === "tool_result" && Array.isArray(part.content)
        ? { ...part, content: part.content.map((c) => (c.type === "image" ? { type: "text" as const, text: "(This workspace has turned slides off.)" } : c)) }
        : part,
    ),
  } as ChatModelMessage;
}

/** A Worker's binding that remembers what each request answered: a step's invocations, for the trace. */
function countingFetcher(target: Fetcher): { fetcher: Fetcher; results: string[] } {
  const results: string[] = [];
  const fetcher = {
    async fetch(input: RequestInfo, init?: RequestInit): Promise<Response> {
      const at = results.push("pending") - 1;
      try {
        const response = await target.fetch(input, init);
        results[at] = String(response.status);
        return response;
      } catch (err) {
        results[at] = `threw: ${String(err).slice(0, 200)}`;
        throw err;
      }
    },
  };
  return { fetcher: fetcher as unknown as Fetcher, results };
}

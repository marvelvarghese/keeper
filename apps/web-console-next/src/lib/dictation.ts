/**
 * Voice typing in a page (keeper-capture KY-4, design §4), inside the desktop
 * app only. The shell hears and writes (apps/desktop/src-tauri/src/dictation.rs):
 * the sound stays in its memory and only the text reaches the page.
 *
 *   start ──▶ dictation_start      the microphone opens   → listening
 *   stop  ──▶ dictation_stop       {language, terms}      → working
 *                      ◀── {text, cut}                    → inserted, or "nothing heard"
 *   cancel ─▶ dictation_cancel     what was heard is gone
 *
 * Dependency-free and DOM-free, so it is tested with a fake bridge.
 */

import type { NativeBridge } from "./meetings/native-capture";

/** The shell stops hearing after two minutes; the page asks for the text then. */
export const DICTATION_MAX_MS = 120_000;
/** How long "nothing heard" and a problem stay. */
export const DICTATION_NOTE_MS = 4_000;
/** The most names and terms the shell reads. */
const TERMS_MAX = 200;

export type DictationProblem = "recording" | "no-model" | "busy" | "no-microphone" | "failed";

export type DictationState =
  | { is: "idle" }
  /** `opening`: asked for, and the microphone is not open yet. */
  | { is: "opening" | "listening" | "working" | "nothing" }
  | { is: "problem"; problem: DictationProblem };

export interface DictationOptions {
  bridge: Pick<NativeBridge, "invoke">;
  /** Asked when the speaking ends: the member's language, and names to spell right. */
  hints: () => { language: string | null; terms: readonly string[] };
  insert: (text: string) => void;
  onState: (state: DictationState) => void;
  /** For tests. */
  timer?: (run: () => void, ms: number) => () => void;
}

const PROBLEMS: ReadonlySet<string> = new Set(["recording", "no-model", "busy", "no-microphone"]);

function problemOf(error: unknown): DictationProblem {
  const code = error instanceof Error ? error.message : String(error);
  return PROBLEMS.has(code) ? (code as DictationProblem) : "failed";
}

export class Dictation {
  private state: DictationState = { is: "idle" };
  /** Which speaking this is: an answer to an earlier one is dropped. */
  private turn = 0;
  /** Let go of before the microphone was open. */
  private stopAsked = false;
  private clearTimer: (() => void) | null = null;

  constructor(private readonly opts: DictationOptions) {}

  get active(): boolean {
    return this.state.is === "opening" || this.state.is === "listening" || this.state.is === "working";
  }

  async start(): Promise<void> {
    if (this.active) return;
    const turn = ++this.turn;
    this.stopAsked = false;
    this.set({ is: "opening" });
    try {
      await this.opts.bridge.invoke("dictation_start");
    } catch (error) {
      if (turn === this.turn) this.note({ is: "problem", problem: problemOf(error) });
      return;
    }
    if (turn !== this.turn) {
      // Cancelled while it opened: the shell's cancel may have come too early to find it.
      if (!this.active) this.drop();
      return;
    }
    this.set({ is: "listening" });
    if (this.stopAsked) return this.stop();
    this.after(DICTATION_MAX_MS, () => void this.stop());
  }

  async stop(): Promise<void> {
    if (this.state.is === "opening") this.stopAsked = true;
    if (this.state.is !== "listening") return;
    const turn = this.turn;
    this.set({ is: "working" });
    const { language, terms } = this.opts.hints();
    try {
      const { text } = await this.opts.bridge.invoke<{ text: string; cut: boolean }>("dictation_stop", { language, terms: terms.slice(0, TERMS_MAX) });
      if (turn !== this.turn) return;
      if (!text) return this.note({ is: "nothing" });
      this.opts.insert(text);
      this.set({ is: "idle" });
    } catch (error) {
      if (turn !== this.turn) return;
      const code = error instanceof Error ? error.message : String(error);
      // A meeting began to record: it has the microphone now.
      this.note({ is: "problem", problem: code === "not-running" ? "recording" : problemOf(error) });
    }
  }

  /** Stop, and write nothing. */
  cancel(): void {
    if (!this.active) return;
    this.turn += 1;
    this.set({ is: "idle" });
    this.drop();
  }

  /** The page is left. */
  close(): void {
    this.cancel();
    this.clearTimer?.();
    this.clearTimer = null;
  }

  private drop(): void {
    void this.opts.bridge.invoke("dictation_cancel").catch(() => undefined);
  }

  private note(state: DictationState): void {
    this.set(state);
    this.after(DICTATION_NOTE_MS, () => this.set({ is: "idle" }));
  }

  private after(ms: number, run: () => void): void {
    this.clearTimer = (this.opts.timer ?? defaultTimer)(run, ms);
  }

  private set(state: DictationState): void {
    this.clearTimer?.();
    this.clearTimer = null;
    this.state = state;
    this.opts.onState(state);
  }
}

function defaultTimer(run: () => void, ms: number): () => void {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
}

/** The text as it joins what is before the cursor: with a space, unless there is one, or nothing, or an opening bracket. */
export function joined(before: string, text: string): string {
  return before === "" || /[\s([{“‘"'¿¡—/]$/u.test(before) ? text : ` ${text}`;
}

type Chord = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

/** Hold Ctrl+Shift+Space to speak: on a Mac too, where letting go of a key under ⌘ is not reported. */
export function isDictationChord(e: Chord): boolean {
  return e.code === "Space" && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
}

/** Letting go of any of its keys ends it. */
export function endsDictationChord(e: Pick<KeyboardEvent, "key" | "code">): boolean {
  return e.code === "Space" || e.key === "Control" || e.key === "Shift";
}

export const DICTATION_HINT = "Ctrl+Shift+Space";

/** What the member reads; null when there is nothing to say. */
export function dictationText(state: DictationState): string | null {
  switch (state.is) {
    case "idle":
      return null;
    case "opening":
      return "Opening the microphone…";
    case "listening":
      return "Listening…";
    case "working":
      return "Writing it down…";
    case "nothing":
      return "Nothing heard";
    case "problem":
      switch (state.problem) {
        case "recording":
          return "Memorize is recording a meeting. Voice typing works again when it stops.";
        case "no-model":
          return "Voice typing needs the speech model.";
        case "busy":
          return "Still writing down what you said before.";
        case "no-microphone":
          return "Couldn't open the microphone. Allow Memorize to use it, then try again.";
        case "failed":
          return "Couldn't turn that into text. Try again.";
      }
  }
}

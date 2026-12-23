/**
 * Voice typing in a page (keeper-capture KY-4, design §4), inside the desktop
 * app only. The shell hears and writes (apps/desktop/src-tauri/src/dictation.rs):
 * the sound stays in its memory and only the text reaches the page.
 *
 *   start ──▶ dictation_start      the microphone opens   → listening
 *                      ◀── its number, which the other two name
 *   stop  ──▶ dictation_stop       {number, language, terms} → working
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

export type DictationProblem = "recording" | "no-model" | "busy" | "no-microphone" | "ended" | "failed";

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
  if (code === "not-running") return "ended";
  return PROBLEMS.has(code) ? (code as DictationProblem) : "failed";
}

export class Dictation {
  private state: DictationState = { is: "idle" };
  /** Which speaking this is: an answer to an earlier one is dropped. */
  private turn = 0;
  /** The shell's number of the one that runs. */
  private number: number | null = null;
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
    this.number = null;
    this.set({ is: "opening" });
    let number: number;
    try {
      number = await this.opts.bridge.invoke<number>("dictation_start");
    } catch (error) {
      if (turn === this.turn) this.note({ is: "problem", problem: problemOf(error) });
      return;
    }
    if (turn !== this.turn) {
      // Cancelled while it opened, when it had no number yet.
      this.drop(number);
      return;
    }
    this.number = number;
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
      const { text } = await this.opts.bridge.invoke<{ text: string; cut: boolean }>("dictation_stop", { number: this.number, language, terms: terms.slice(0, TERMS_MAX) });
      if (turn !== this.turn) return;
      if (!text) return this.note({ is: "nothing" });
      this.opts.insert(text);
      this.set({ is: "idle" });
    } catch (error) {
      if (turn !== this.turn) return;
      // Ended by the shell: the window was closed, or its time was over.
      this.note({ is: "problem", problem: problemOf(error) });
    }
  }

  /** Stop, and write nothing. */
  cancel(): void {
    if (!this.active) return;
    this.turn += 1;
    this.set({ is: "idle" });
    if (this.number !== null) this.drop(this.number);
  }

  /** The page is left. */
  close(): void {
    this.cancel();
    this.clearTimer?.();
    this.clearTimer = null;
  }

  private drop(number: number): void {
    void this.opts.bridge.invoke("dictation_cancel", { number }).catch(() => undefined);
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

/** Written without spaces between words. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u3000-\u303f\uff00-\uffef]/u;

/** The text as it joins what stands around the cursor: with a space where two words would touch. */
export function joined(before: string, text: string, after = ""): string {
  const first = [...text][0] ?? "";
  const last = [...text].at(-1) ?? "";
  const left = [...before].at(-1) ?? "";
  const right = [...after][0] ?? "";
  const spaced = (a: string, b: string) => !NO_SPACES.test(a) && !NO_SPACES.test(b);
  const open = left !== "" && !/[\s([{“‘"'¿¡—/]/u.test(left) && spaced(left, first);
  const close = /[\p{L}\p{N}]/u.test(right) && spaced(last, right);
  return `${open ? " " : ""}${text}${close ? " " : ""}`;
}

type Chord = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

/** Hold Ctrl+Shift+Space to speak: on a Mac too, where letting go of a key under ⌘ is not reported. */
export function isDictationChord(e: Chord): boolean {
  return e.code === "Space" && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey;
}

type Key = Chord & Pick<KeyboardEvent, "repeat">;

/**
 * The shortcut's keys, going down and up. Letting go of any of them ends it,
 * and until Space itself is up again its repeats are kept from the page, where
 * they would write spaces over what is selected.
 */
export class HoldKeys {
  private held = false;
  private spaceDown = false;

  constructor(private readonly on: { start: () => void; stop: () => void }) {}

  /** True when the page must not see it. `here`: the cursor is where text can go. */
  down(e: Key, here: boolean): boolean {
    if (e.code !== "Space") return false;
    if (this.spaceDown) return true;
    if (e.repeat || !here || !isDictationChord(e)) return false;
    this.held = true;
    this.spaceDown = true;
    this.on.start();
    return true;
  }

  up(e: Pick<KeyboardEvent, "key" | "code">): void {
    if (e.code === "Space") this.spaceDown = false;
    if (e.code === "Space" || e.key === "Control" || e.key === "Shift") this.end();
  }

  /** Another window has the keys: their release is not told here. */
  lost(): void {
    this.spaceDown = false;
    this.end();
  }

  /** Dropped with Escape: letting go stops nothing any more. */
  dropped(): void {
    this.held = false;
  }

  private end(): void {
    if (!this.held) return;
    this.held = false;
    this.on.stop();
  }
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
        case "ended":
          return "Voice typing was stopped. Nothing was written.";
        case "failed":
          return "Couldn't turn that into text. Try again.";
      }
  }
}

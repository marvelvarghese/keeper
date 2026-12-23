// Run in a Google Meet tab, by the background worker (keeper-consent KW-6).
// `executeScript` sends each function as its source, so each holds all it
// needs, and what they know of Meet's page is here, not in meet-page.ts. Neither reads the chat: they look for buttons, and for the field a
// message is written in. Meet's words change with its language, so buttons are
// known by the name of their icon.

import type { MeetNoticeOutcome } from "@saas/contracts/clipper";

/** Whether the tab is in a call, not in front of one or after it. */
export function inCall(): boolean {
  return [...document.querySelectorAll("button i")].some((icon) => icon.textContent?.trim() === "call_end");
}

/** Writes `text` to everyone in the call, once, and leaves the chat as it was found. */
export async function postToChat(text: string): Promise<Exclude<MeetNoticeOutcome, "already" | "no_call" | "several_calls">> {
  const until = async <T>(look: () => T | null | undefined | false, ms: number): Promise<T | null> => {
    const end = Date.now() + ms;
    for (;;) {
      const found = look();
      if (found) return found;
      if (Date.now() >= end) return null;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const field = () => document.querySelector<HTMLTextAreaElement>('textarea[name="chatTextInput"], textarea[jsname="YPqjbf"]');
  const withIcon = (root: ParentNode, ...names: string[]) =>
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => names.includes(button.querySelector("i")?.textContent?.trim() ?? "")) ?? null;
  const chat = () => document.querySelector<HTMLButtonElement>('button[data-panel-id="2"]') ?? withIcon(document, "chat", "chat_bubble");

  let opened = false;
  let found = field();
  if (!found) {
    const button = chat();
    if (!button || button.disabled) return "no_chat";
    button.click();
    opened = true;
    found = await until(field, 6_000);
  }
  let wrote = false;
  const leave = <T>(outcome: T): T => {
    // Once we wrote: closed by the person since, or written in, it is left as it is.
    if (opened && (!wrote || field()?.value === "")) chat()?.click();
    return outcome;
  };
  const box = found;
  if (!box || box.disabled || box.readOnly) return leave("no_chat");
  // What the person is writing is theirs, and is not sent with it.
  if (box.value !== "") return leave("draft");
  if (box.maxLength > 0 && text.length > box.maxLength) return leave("too_long");

  /** The person did something in the field: whether our text was sent is then not to be told from it. */
  let touched = false;
  let writing = false;
  for (const kind of ["input", "keydown"]) box.addEventListener(kind, () => void (touched ||= !writing));
  const write = (value: string) => {
    writing = wrote = true;
    // Past whatever the page put on the field itself.
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    writing = false;
  };
  write(text);
  // As the field has it. Whatever else is in there from now on is the person's.
  const ours = box.value;
  const takeBack = () => {
    if (box.value.includes(ours)) write(box.value.replace(ours, () => ""));
  };
  const send = await until(() => {
    let around: HTMLElement | null = box.parentElement;
    for (let i = 0; around && i < 8; i += 1, around = around.parentElement) {
      const button = withIcon(around, "send");
      if (button) return button.disabled || button.getAttribute("aria-disabled") === "true" ? null : button;
    }
    return null;
  }, 3_000);
  // The chat was closed meanwhile.
  if (!box.isConnected) return leave(touched ? "unsure" : "failed");
  // Changed, or sent with Enter.
  if (!box.value.includes(ours)) return leave("unsure");
  if (!send || box.value !== ours) {
    const typed = box.value !== ours;
    takeBack();
    return leave(typed ? "draft" : "failed");
  }
  touched = false;
  send.click();
  // Meet empties the field when it takes the message; the person may already write the next.
  if (await until(() => !box.value.includes(ours), 5_000)) return leave(touched ? "unsure" : "posted");
  takeBack();
  return leave("unsure");
}

// KU-8: the page's side of connecting the web clipper (contracts/clipper.ts).

import { isClipperMessage, isClipperNonce, type ClipperMessage } from "@saas/contracts/clipper";

type Win = Pick<Window, "addEventListener" | "removeEventListener" | "postMessage" | "location">;

export function clipperNonce(search: string): string | null {
  const nonce = new URLSearchParams(search).get("nonce");
  return isClipperNonce(nonce) ? nonce : null;
}

/** Posts `message` to this page, every `every` ms if given, until the extension answers `answer`; false after `within` ms. */
function ask(win: Win, message: ClipperMessage, answer: ClipperMessage["type"], within: number, every?: number): Promise<boolean> {
  return new Promise((resolve) => {
    const send = () => win.postMessage(message, win.location.origin);
    const done = (ok: boolean) => {
      win.removeEventListener("message", heard);
      clearTimeout(timer);
      clearInterval(again);
      resolve(ok);
    };
    const heard = (e: MessageEvent) => {
      if (isClipperMessage(e, win, answer, message.nonce)) done(true);
    };
    win.addEventListener("message", heard);
    const timer = setTimeout(() => done(false), within);
    const again = every ? setInterval(send, every) : undefined;
    send();
  });
}

/** Whether the extension that opened this page is on it. */
export const findClipper = (win: Win, nonce: string, within = 2_500): Promise<boolean> => ask(win, { type: "keeper-clipper-hello", nonce }, "keeper-clipper-ready", within, 200);

interface Sessions {
  delegateSession(label: string): Promise<{ token: string; session: { id: string } }>;
  revokeDelegatedSession(id: string): Promise<unknown>;
}

/** Makes the session and hands it over. One the extension did not take is revoked, and false. */
export async function connectClipper(win: Win, sessions: Sessions, label: string, nonce: string, within = 5_000): Promise<boolean> {
  const { token, session } = await sessions.delegateSession(label);
  if (await ask(win, { type: "keeper-clipper", nonce, token }, "keeper-clipper-saved", within)) return true;
  await sessions.revokeDelegatedSession(session.id);
  return false;
}

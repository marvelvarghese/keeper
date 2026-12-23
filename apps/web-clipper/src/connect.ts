// On the app's /clipper/connect page only: answers the page, and hands its
// token to the background worker. It says nothing on a page that the
// clipper did not open.

import { isClipperMessage, isClipperNonce, type ClipperMessage } from "@saas/contracts/clipper";
import type { ConnectRequest, Reply } from "./messages.js";

const nonce = new URLSearchParams(location.search).get("nonce");

async function ask(request: ConnectRequest): Promise<boolean> {
  const reply = (await chrome.runtime.sendMessage(request)) as Reply<boolean> | undefined;
  return reply?.ok === true && reply.value;
}

if (window === window.top && isClipperNonce(nonce)) {
  const say = (type: "keeper-clipper-ready" | "keeper-clipper-saved") => window.postMessage({ type, nonce } satisfies ClipperMessage, location.origin);
  const mine = ask({ type: "opened", nonce });
  window.addEventListener("message", (e) => {
    if (isClipperMessage(e, window, "keeper-clipper-hello", nonce)) void mine.then((yes) => yes && say("keeper-clipper-ready"));
    else if (isClipperMessage(e, window, "keeper-clipper", nonce)) void ask({ type: "token", nonce, token: e.data.token }).then((yes) => yes && say("keeper-clipper-saved"));
  });
}

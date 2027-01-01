/**
 * What a phone's foot and header ask of the page under them (keeper-phones
 * KZ-20): "Write on this page", "Add cover", "Meeting options". The button is in one part of the
 * screen and what it opens in another; an event of the window takes the word
 * across at once, while the tap still lets the keyboard come.
 */
export type PageCall = "write" | "cover" | "meeting" | "row";

const EVENT = "keeper:page-call";

export function callPage(what: PageCall): void {
  window.dispatchEvent(new CustomEvent<PageCall>(EVENT, { detail: what }));
}

export function onPageCall(what: PageCall, run: () => void): () => void {
  const heard = (e: Event) => {
    if ((e as CustomEvent<PageCall>).detail === what) run();
  };
  window.addEventListener(EVENT, heard);
  return () => window.removeEventListener(EVENT, heard);
}

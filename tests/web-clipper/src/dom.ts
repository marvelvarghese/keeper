import { JSDOM } from "jsdom";

/** A page, and the globals the scripts in it use. */
export function page(html: string, url = "https://news.test/a/story?x=1#top"): Document {
  const { window } = new JSDOM(html, { url });
  Object.assign(globalThis, { DOMParser: window.DOMParser, window, document: window.document });
  return window.document;
}

// Run in the tab that is being saved, when the person opens the popup: reads
// the page and the selection, and changes nothing. Built so that its last
// line's value, what `capture` answers, is the result of `executeScript`.

import { Readability } from "@mozilla/readability";
import { toMarkdown } from "./markdown.js";

export interface Captured {
  url: string;
  title: string;
  /** The article, or null when there is none to find. */
  page: string | null;
  selection: string | null;
}

export function capture(doc: Document = document, selected: Selection | null = window.getSelection()): Captured {
  const url = new URL(doc.URL);
  url.username = url.password = "";
  // Parsed apart from the page, so that no picture is fetched and no handler runs.
  const apart = (html: string): HTMLElement => new DOMParser().parseFromString(html, "text/html").body;

  let title = doc.title;
  let page: string | null = null;
  try {
    const article = new Readability(doc.cloneNode(true) as Document).parse();
    title = article?.title || title;
    page = (article?.content && toMarkdown(apart(article.content), doc.baseURI)) || null;
  } catch {
    // A page it can't read is still saved, as its address.
  }

  let selection: string | null = null;
  if (selected && !selected.isCollapsed && selected.rangeCount > 0) {
    const holder = doc.implementation.createHTMLDocument("").createElement("div");
    for (let i = 0; i < selected.rangeCount; i++) holder.append(selected.getRangeAt(i).cloneContents());
    selection = toMarkdown(holder, doc.baseURI) || null;
  }
  return { url: url.href, title: title.replace(/\s+/g, " ").trim().slice(0, 500) || url.hostname, page, selection };
}

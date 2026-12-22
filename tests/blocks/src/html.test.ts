// KS-9: blocksToHtml, the renderer behind a public page.
import { blocksToHtml, escapeHtml, safeHref } from "@saas/blocks/html";
import type { MarkdownBlock, MarkdownInlineContent } from "@saas/blocks/markdown";

const t = (text: string, styles: Record<string, unknown> = {}) => ({ type: "text", text, styles });
const p = (...content: unknown[]): MarkdownBlock => ({ type: "paragraph", content: content as MarkdownInlineContent[] });
const opts = {
  pageHref: (id: string) => (id === "pg_in" ? "/s/slug/pg_in" : null),
  pageTitles: new Map([["pg_in", "Inside <b>"]]),
};

describe("blocksToHtml", () => {
  test("escapes every text and attribute", () => {
    const html = blocksToHtml([p(t(`<img src=x onerror=alert(1)> "quoted" & 'single'`))], opts);
    expect(html).toBe("<p>&lt;img src=x onerror=alert(1)&gt; &quot;quoted&quot; &amp; &#39;single&#39;</p>");
    expect(escapeHtml(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;");
  });

  test.each([
    ["javascript:alert(1)", null],
    ["JaVaScRiPt:alert(1)", null],
    [" javascript:alert(1)", null],
    ["java\tscript:alert(1)", null],
    ["data:text/html,<script>alert(1)</script>", null],
    ["vbscript:msgbox(1)", null],
    ["//evil.example/x", null],
    ["/relative", null],
    ["file:///etc/passwd", null],
    ["https://example.com/a?b=1&c=\"x\"", "https://example.com/a?b=1&c=%22x%22"],
    ["http://example.com", "http://example.com/"],
    ["mailto:someone@example.com", "mailto:someone@example.com"],
  ])("a link to %j keeps %j", (href, kept) => {
    expect(safeHref(href)).toBe(kept);
    const html = blocksToHtml([p({ type: "link", href, content: [t("x")] })], opts);
    if (kept) expect(html).toBe(`<p><a href="${escapeHtml(kept)}" rel="noopener noreferrer nofollow">x</a></p>`);
    else expect(html).toBe("<p>x</p>");
  });

  test("a page link in the tree is rewritten; outside it, it names nothing", () => {
    const html = blocksToHtml([p({ type: "pageLink", props: { pageId: "pg_in" } }, { type: "pageLink", props: { pageId: "pg_out" } })], opts);
    expect(html).toBe('<p><a href="/s/slug/pg_in" rel="noopener noreferrer nofollow">Inside &lt;b&gt;</a>Page not published</p>');
    const viaUrl = blocksToHtml([p({ type: "link", href: "https://app.example/p/pg_in", content: [t("a")] }, { type: "link", href: "/p/pg_out", content: [t("b")] })], opts);
    expect(viaUrl).toBe('<p><a href="/s/slug/pg_in" rel="noopener noreferrer nofollow">a</a>b</p>');
  });

  test("a mention keeps no name; files and unknown blocks render nothing", () => {
    const html = blocksToHtml(
      [p(t("hi "), { type: "mention", props: { userId: "usr_1" } }), { type: "file", props: { url: "https://x/f", name: "secret.pdf" } }, { type: "audio", props: { url: "https://x/a" } }] as MarkdownBlock[],
      opts,
    );
    expect(html).toBe("<p>hi @</p>");
  });

  test("lists, headings, code, quotes, callouts, tables, bookmarks and images", () => {
    const blocks = [
        { type: "heading", props: { level: 2 }, content: [t("Title", { bold: true })] },
        { type: "bulletListItem", content: [t("a")] },
        { type: "bulletListItem", content: [t("b")] },
        { type: "numberedListItem", content: [t("one")] },
        { type: "checkListItem", props: { checked: true }, content: [t("done")] },
        { type: "codeBlock", content: [t("<x>")] },
        { type: "quote", content: [t("q")] },
        { type: "callout", props: { emoji: "<" }, content: [t("c")] },
        { type: "divider" },
        { type: "table", content: { type: "tableContent", headerRows: 1, rows: [{ cells: [[t("h")]] }, { cells: [[t("<d>")]] }] } },
        { type: "bookmark", props: { url: "javascript:x", title: "bad" } },
        { type: "bookmark", props: { url: "https://e.com", title: "Good" } },
        { type: "image", props: { url: "https://cdn.example/i.png", caption: `a"b` } },
        { type: "image", props: { url: "https://api.example/v1/organizations/org_1/files/fil_1" } },
      ] as MarkdownBlock[];
    const html = blocksToHtml(blocks, opts);
    expect(html).toBe(
      "<h2><strong>Title</strong></h2>" +
        "<ul><li>a</li><li>b</li></ul>" +
        "<ol><li>one</li></ol>" +
        '<ul><li><input type="checkbox" disabled checked> done</li></ul>' +
        "<pre><code>&lt;x&gt;</code></pre>" +
        "<blockquote>q</blockquote>" +
        '<aside class="callout"><span aria-hidden="true">&lt;</span> c</aside>' +
        "<hr>" +
        "<table><tbody><tr><th>h</th></tr><tr><td>&lt;d&gt;</td></tr></tbody></table>" +
        '<p class="bookmark"><a href="https://e.com/" rel="noopener noreferrer nofollow">Good</a></p>' +
        '<figure><img src="https://cdn.example/i.png" alt="a&quot;b" loading="lazy" referrerpolicy="no-referrer"><figcaption>a&quot;b</figcaption></figure>',
    );
  });
});

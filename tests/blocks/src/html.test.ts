import { blocksToHtml, htmlDocument, safeHref } from "@saas/blocks/html";

describe("blocksToHtml (KR-6, to KS-9's spec)", () => {
  it("escapes text and keeps only http, https and mailto links", () => {
    const html = blocksToHtml([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "<img src=x onerror=alert(1)> & \"q\"", styles: { bold: true } },
          { type: "link", href: "javascript:alert(1)", content: [{ type: "text", text: "bad", styles: {} }] },
          { type: "link", href: "https://ok.example/?a=1&b=\"2\"", content: [{ type: "text", text: "good", styles: {} }] },
          { type: "link", href: "mailto:a@b.c", content: [{ type: "text", text: "mail", styles: {} }] },
        ],
      },
    ]);
    expect(html).toContain("<strong>&lt;img src=x onerror=alert(1)&gt; &amp; &quot;q&quot;</strong>");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("bad");
    expect(html).toContain('href="https://ok.example/?a=1&amp;b=&quot;2&quot;"');
    expect(html).toContain('href="mailto:a@b.c"');
    expect(safeHref(" data:text/html,x")).toBeNull();
    expect(safeHref("//evil.example")).toBeNull();
  });

  it("rewrites page links and files through the caller, and drops what they do not place", () => {
    const html = blocksToHtml(
      [
        { type: "paragraph", content: [{ type: "pageLink", props: { pageId: "pg_in" } }, { type: "pageLink", props: { pageId: "pg_out" } }] },
        { type: "image", props: { url: "keeper://file/file_1", name: "pic" } },
        { type: "image", props: { url: "javascript:alert(1)", name: "x" } },
        { type: "file", props: { url: "keeper://file/file_2", name: "a.pdf" } },
      ],
      {
        pageHref: (id) => (id === "pg_in" ? "In.html" : null),
        pageTitle: (id) => (id === "pg_in" ? "In <b>" : "Secret"),
        fileHref: (id) => (id === "file_1" ? "In/pic.png" : null),
      },
    );
    expect(html).toContain('<a href="In.html">In &lt;b&gt;</a>');
    expect(html).toContain("Secret");
    expect(html).toContain('<img src="In/pic.png" alt="pic">');
    expect(html).not.toContain("javascript");
    expect(html).toContain("<p>[a.pdf]</p>");
  });

  it("groups list items, nests children and renders every block type without raw markup", () => {
    const html = blocksToHtml([
      { type: "bulletListItem", content: [{ type: "text", text: "a", styles: {} }], children: [{ type: "bulletListItem", content: [{ type: "text", text: "b", styles: {} }] }] },
      { type: "bulletListItem", content: [{ type: "text", text: "c", styles: {} }] },
      { type: "checkListItem", props: { checked: true }, content: [{ type: "text", text: "d", styles: {} }] },
      { type: "codeBlock", props: { language: "js\"><script>" }, content: [{ type: "text", text: "</code><script>", styles: {} }] },
      { type: "divider" },
      { type: "heading", props: { level: 1 }, content: [{ type: "text", text: "H", styles: {} }] },
    ]);
    expect(html).toContain("<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>");
    expect(html).toContain('<input type="checkbox" disabled checked> d');
    expect(html).toContain('<code class="language-jsscript">&lt;/code&gt;&lt;script&gt;</code>');
    expect(html).toContain("<hr>");
    expect(html).toContain("<h2>H</h2>");
    expect(htmlDocument("<T>", "")).toContain("<title>&lt;T&gt;</title>");
  });
});

describe("anonymousMentions (KS-9: public pages)", () => {
  it("shows a mention as @ alone, never the person's name", () => {
    const blocks = [{ type: "paragraph", content: [{ type: "mention", props: { userId: "usr_1", name: "Ada Lovelace" } }] }];
    expect(blocksToHtml(blocks)).toContain("Ada Lovelace");
    const html = blocksToHtml(blocks, { anonymousMentions: true });
    expect(html).toBe('<p><span class="mention">@</span></p>');
  });

  it("tricky hrefs never become a link", () => {
    for (const href of ["java\tscript:alert(1)", " javascript:alert(1)", "data:text/html,x", "//evil.example", "/relative", "vbscript:x"]) {
      const html = blocksToHtml([{ type: "paragraph", content: [{ type: "link", href, content: [{ type: "text", text: "x", styles: {} }] }] }]);
      expect([href, html]).toEqual([href, "<p>x</p>"]);
    }
  });
});

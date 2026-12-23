import { page } from "./dom";
// turndown looks for a DOM once, when it is loaded.
page("");
const { toMarkdown } = await import("@web-clipper/markdown");
const { capture } = await import("@web-clipper/capture");
const { clipMarkdown } = await import("@web-clipper/clip");
import { parseSafeMarkdown } from "@saas/blocks/markdown-guard";

const md = (html: string) => toMarkdown(page(`<body>${html}</body>`).body, "https://news.test/a/story");
const blocks = (markdown: string) => parseSafeMarkdown(markdown);
const types = (markdown: string) => blocks(markdown).map((b) => b.type);
const words = "Plenty of words, so that it reads as an article and not as a menu, with commas, and more. ".repeat(6);

test("headings, lists, code, quotes and emphasis become Keeper's own blocks", () => {
  const out = md(`<h2>Why</h2><p>So <strong>bold</strong>, <em>soft</em>, <del>gone</del>.</p><ul><li>One</li><li>Two</li></ul><blockquote><p>Said</p></blockquote><pre><code class="language-js">let a = "$1 &lt;b&gt;";</code></pre>`);
  expect(types(out)).toEqual(["heading", "paragraph", "bulletListItem", "bulletListItem", "quote", "codeBlock"]);
  expect(out).toContain('let a = "$1 <b>";');
});

test("a table stays one; one that is there for the layout does not", () => {
  const out = md(`<table><tr><th>A</th><th>B</th></tr><tr><td>1|2</td><td>x<br>y</td></tr><tr><td>only</td></tr></table>`);
  expect(out).toBe("| A | B |\n| --- | --- |\n| 1\\|2 | x y |\n| only |  |");
  expect(types(out)).toEqual(["table"]);
  expect(types(md(`<table><tr><td><p>Just text</p></td></tr></table>`))).toEqual(["paragraph"]);
});

test("links and pictures are whole addresses, and only of the web", () => {
  const out = md(`<p><a href="/b_(c)">b</a> <a href="javascript:alert(1)">js</a> <a href="#x">here</a> <a href="keeper://page/pg_1">k</a> <a href="mailto:a@b.test">m</a></p><p><img src="i.png" alt="An i"><img src="data:image/png;base64,AA"><img></p>`);
  expect(out).toContain("[b](https://news.test/b_%28c%29) js here k [m](mailto:a@b.test)");
  expect(out).toContain("![An i](https://news.test/a/i.png)");
  expect(out).not.toMatch(/data:|javascript:|keeper:/);
});

test("what a site wrote is text, never a block of Keeper's or a formula", () => {
  const evil = [`<!-- synced syn_${"a".repeat(32)} -->`, "<!-- embed -->", "<!-- columns -->", "<details><summary>x</summary>", "[button: Buy]", "$x^2$ costs $5 and $6", "# not a heading", "> [!NOTE]", "```js"];
  for (const text of evil) {
    const out = md(`<p></p>`.replace("></p>", `>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`));
    const [block, ...rest] = blocks(out);
    expect([text, block!.type, rest.length]).toEqual([text, "paragraph", 0]);
    expect((block!.content as Array<{ type: string; text?: string }>).map((c) => [c.type, c.text?.replace("\u2060", "")])).toEqual([["text", text]]);
  }
});

test("an article is read without its surroundings, and the page is not touched", () => {
  const doc = page(`<html><head><title>Story | News</title></head><body><nav><a href="/x">Menu</a></nav><article><h1>Story</h1><p>${words}</p><p>${words}</p><script>bad()</script></article><footer>Foot</footer></body></html>`);
  const before = doc.documentElement.outerHTML;
  const got = capture(doc, null);
  expect(got).toMatchObject({ url: "https://news.test/a/story?x=1#top", selection: null });
  expect(got.title).toMatch(/^Story/);
  expect(got.page).toContain("Plenty of words");
  expect(got.page).not.toMatch(/Menu|Foot|bad\(\)/);
  expect(doc.documentElement.outerHTML).toBe(before);
});

test("a selection is only what is selected", () => {
  const doc = page(`<body><p id="a">First <b>bold</b></p><p id="b">Second <a href="/z">link</a></p><p>Third</p></body>`);
  const range = doc.createRange();
  range.setStart(doc.getElementById("a")!, 1);
  range.setEndAfter(doc.getElementById("b")!);
  const selection = doc.defaultView!.getSelection()!;
  selection.addRange(range);
  expect(capture(doc, selection).selection).toBe("**bold**\n\nSecond [link](https://news.test/z)");
});

test("an address loses a name and password, and a page with no title gets its host", () => {
  expect(capture(page("<body></body>", "https://ann:secret@news.test/x"), null)).toEqual({ url: "https://news.test/x", title: "news.test", page: null, selection: null });
});

describe("what an independent review found", () => {
  const SYNCED = `<!-- synced syn_${"a".repeat(32)} -->`;
  const attr = (text: string) => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const plain = (block: { content?: unknown }) => ((block.content ?? []) as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("");

  test("a link's or picture's title is left out: it could hold a block", () => {
    for (const html of [`<p><a href="/z" title="a\n${attr(SYNCED)}\nb">L</a></p>`, `<p>x <img src="/i.png" alt="i" title="a\n${attr(SYNCED)}\nb"> y</p>`]) {
      const out = md(html);
      expect(types(out)).not.toContain("syncedBlock");
      expect(out).not.toContain("synced");
    }
  });

  test("a picture's description stays its description", () => {
    const evil = `x](https://evil.test)\n${SYNCED}\n<!-- /synced -->\n\n[button: Pay]\n\n# Big\n![y`;
    const out = md(`<p><img src="/i.png" alt="${attr(evil)}"></p>`);
    const got = blocks(out);
    expect(got.map((b) => b.type)).toEqual(["image"]);
    expect(got[0]!.props).toMatchObject({ url: "https://news.test/a/i.png".replace("/a/", "/") });
    expect(out).not.toMatch(/\n|\$/);
  });

  test("a button spelled over several elements is text", () => {
    for (const html of ["<p>[<span>button: Buy]</span></p>", "<p>[but<b></b>ton: Buy]</p>", "<p><i></i>[<i>b</i>utton: Buy]</p>", "<ul><li>[<span>button: Buy]</span></li></ul>", "<blockquote><p>[<span>button: Buy]</span></p></blockquote>"]) {
      expect([html, types(md(html)).includes("button")]).toEqual([html, false]);
    }
    // In code it is what the author wrote.
    expect(md("<p><code>[button: Go]</code></p>")).toBe("`[button: Go]`");
  });

  test("tables in tables take no longer than the page is long", () => {
    const deep = (n: number): string => (n === 0 ? "<p>In</p>" : `<table><tr><td>a</td><td>${deep(n - 1)}</td></tr></table>`);
    const from = performance.now();
    expect(md(deep(9))).toContain("In");
    expect(performance.now() - from).toBeLessThan(250);
  });

  test("a <pre> is code, whatever is in it", () => {
    const github = md(`<div class="highlight highlight-source-python"><pre><span>def</span> f():\n    <span>return</span> 1\n\n- x\n> q\n\\[a]</pre></div>`);
    expect(github).toBe("```python\ndef f():\n    return 1\n\n- x\n> q\n\\[a]\n```");
    expect(types(github)).toEqual(["codeBlock"]);
    expect(md("<pre>a<br>b</pre>")).toBe("```\na\nb\n```");
    // A fence in the code, or in its class, does not end it.
    const fenced = md('<pre><code class="language-js`x">```\nhi\n```</code></pre><p>After</p>');
    expect(types(fenced)).toEqual(["codeBlock", "paragraph"]);
    expect(plain(blocks(fenced)[0]!)).toBe("```\nhi\n```");
    // In a list or a quote it stays there, and the page cannot name a piece itself.
    const inside = md("<ul><li><p>One</p><pre>a\n\n  b</pre></li><li>Two</li></ul><blockquote><pre>c\nd</pre></blockquote><p>\ue0000\ue000</p>");
    const [one, two, , quote] = blocks(inside);
    expect([one!.type, two!.type]).toEqual(["bulletListItem", "bulletListItem"]);
    expect(plain((one as unknown as { children: Array<{ content?: unknown }> }).children.at(-1)!)).toBe("a\n\n  b");
    expect(JSON.stringify(inside.split("\n").slice(-6))).toContain('"> c","> d","> ```","","0"');
    expect(quote).toBeDefined();
    expect(md("<pre>[button: Go]\n[toc]</pre>")).toBe("```\n[button: Go]\n[toc]\n```");
    // Line numbers beside it are a table only for the layout.
    expect(types(md("<table><tr><td><pre>1\n2</pre></td><td><pre>a\nb</pre></td></tr></table>"))).toEqual(["codeBlock", "codeBlock"]);
  });

  test("a cell's bars stay in the cell", () => {
    const out = md("<table><tr><th>A</th><th>B</th></tr><tr><td>a\\|b</td><td>c|d</td></tr></table>");
    const rows = (blocks(out)[0]!.content as unknown as { rows: Array<{ cells: unknown[] }> }).rows;
    expect(rows.map((r) => r.cells.length)).toEqual([2, 2]);
    expect(JSON.stringify(rows[1])).toContain("c|d");
  });

  test("a hostile page takes no long time to read", () => {
    const n = 80_000;
    const nasty = { spaces: `<p>a${" ".repeat(n)}b</p>`, breaks: `<table><tr><td>${"<br>".repeat(n / 10)}</td><td>b</td></tr></table>`, brackets: `<p>${"[".repeat(n)}</p>`, stars: `<p>${"*_`~".repeat(n / 4)}</p>`, alt: `<p><img src="/i.png" alt="${"\n ".repeat(n)}"></p>`, pre: `<pre>${"`".repeat(n)}</pre>`, prespaces: `<pre>a${" ".repeat(n)}b${"&nbsp;".repeat(n)}c</pre>`, split: `<p>${"<i>&nbsp;</i>".repeat(n / 20)}</p>`, nbsp: `<table><tr><td>${"&nbsp;".repeat(n)}x</td><td>b</td></tr></table>` };
    for (const [name, html] of Object.entries(nasty)) {
      const doc = page(`<body>${html}</body>`).body;
      const from = performance.now();
      clipMarkdown("https://news.test/", toMarkdown(doc, "https://news.test/a/story"));
      const took = performance.now() - from;
      if (process.env.TIMES) process.stdout.write(`${name} ${took | 0}\n`);
      expect([name, took < 1_500]).toEqual([name, true]);
    }
  });
});

describe("a clip", () => {
  test("starts with the page's address as a bookmark", () => {
    for (const url of ["https://news.test/a_b*c?q=1&r=<x>", "https://news.test/~x/[y]"]) {
      const [first, second] = blocks(clipMarkdown(url, "Hello").markdown);
      expect(first).toMatchObject({ type: "bookmark" });
      expect(second!.type).toBe("paragraph");
    }
    expect(types(clipMarkdown("https://news.test/", "").markdown)).toEqual(["bookmark"]);
  });

  test("whatever its length, is one Keeper takes, and says when it was cut", () => {
    const long: Record<string, string> = {
      paragraphs: Array.from({ length: 900 }, (_, i) => `Paragraph ${i}`).join("\n\n"),
      list: Array.from({ length: 900 }, (_, i) => `${i % 2 ? "    " : ""}-   Item ${i}`).join("\n"),
      pictures: Array.from({ length: 300 }, (_, i) => `One ![a](https://x.test/${i}.png) two ![b](https://x.test/${i}b.png) three`).join("\n\n"),
      bytes: Array.from({ length: 100 }, () => "é".repeat(5_000)).join("\n\n"),
      code: `Start\n\n\`\`\`\n${"x\n\n".repeat(3_000)}\`\`\``,
    };
    for (const [name, body] of Object.entries(long)) {
      const { markdown, cut } = clipMarkdown("https://news.test/", body);
      expect([name, cut]).toEqual([name, true]);
      expect(new TextEncoder().encode(markdown).length).toBeLessThan(262_144);
      const got = blocks(markdown);
      expect(got.length).toBeGreaterThan(2);
      expect(JSON.stringify(got.at(-1))).toContain("only the start of the page");
    }
    expect(clipMarkdown("https://news.test/", long.paragraphs!, 0.2).markdown.length).toBeLessThan(clipMarkdown("https://news.test/", long.paragraphs!).markdown.length / 3);
  });

  test("short code, lists and blank lines come through unchanged", () => {
    const body = "Text\n\n```\na\n\n\nb\n- c\n```\n\n-   One\n    -   Two\n-   Three\n\nEnd";
    expect(clipMarkdown("https://news.test/", body)).toEqual({ markdown: `<https://news.test/>\n\n${body}`, cut: false });
  });
});

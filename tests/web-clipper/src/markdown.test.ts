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

// What a renderer makes of a text that has been through `withoutLinks`: read
// with the GFM parser itself, transforms and all, not with patterns.
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { withoutLinks } from "@saas/blocks/unlinked";

/** Everything in it that leads somewhere, as a renderer would find it. */
function leads(markdown: string): string[] {
  const found: string[] = [];
  const visit = (node: Nodes): void => {
    if (["image", "imageReference", "linkReference", "definition", "html"].includes(node.type)) found.push(node.type);
    // An e-mail address in words is linked by GFM; it opens no page.
    if (node.type === "link" && !/^mailto:[^/?]+$/.test(node.url)) found.push(node.url);
    if ("children" in node) for (const child of node.children as Nodes[]) visit(child);
  };
  visit(fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }));
  return found;
}

const HOSTILE = [
  "![x](https://evil.example/?q=1)",
  "![x][r]\n\n[r]: https://evil.example/a",
  "[click](https://evil.example/a)",
  "[r]\n\n[r]: https://evil.example/a 'title'",
  "[[a](https://evil.example/b)](https://evil.example)",
  "[![x](https://evil.example/p.png)](https://evil.example)",
  "[a](<https://evil.example/a b>)",
  "[a](javascript:alert(1))",
  "https://evil.example/a and www.evil.example",
  "<https://evil.example/a>",
  "_https://evil.example/a",
  "1https://evil.example/a",
  "_www.evil.example",
  "x_www.evil.example",
  "https&colon;//evil.example/a",
  "https&#58;//evil.example/a",
  "https:&#47;&#x2f;evil.example/a",
  "&#119;ww.evil.example",
  "https\\://evil.example/a",
  "https:\\/\\/evil.example/a",
  "w\\ww.evil.example",
  "<https:evil.example/a>",
  "<https:/evil.example/a>",
  "<javascript:alert(1)>",
  "<tel:+1555>",
  "<mailto:x@evil.example>",
  "<https://'@evil.example/a>",
  "<https://)@evil.example/a>",
  "xmpp:x@evil.example/a",
  "mailto:x@evil.example",
  "<img src='https://evil.example/p.png'>",
  '<img src="https:evil.example/p.png">',
  "<img src=https&#58;//evil.example/p.png>",
  "<img src=//evil.example/p.png>",
  "a <a href='//evil.example'>b</a>",
  "| a |\n|---|\n| ![x](https://evil.example/p.png) https://evil.example |",
  "- [ ] [a](https://evil.example)\n  > https://evil.example",
  "`https://evil.example/a`\n\n```\ncurl https://evil.example/a\n```",
  "x[^1]\n\n[^1]: https://evil.example/a",
  "HTTPS://EVIL.EXAMPLE ftp://evil.example",
  "https:**//evil.example/a**",
  "**https://**evil.example/a",
];

test.each(HOSTILE)("nothing leads anywhere in %j", (text) => {
  const out = withoutLinks(text);
  expect(leads(out)).toEqual([]);
  // By taking it out where it was, not by giving up on the whole text.
  expect(withoutLinks(`**kept**\n\n${text}`)).toMatch(/^\*\*kept\*\*/);
  // Once clean, it stays as it is.
  expect(withoutLinks(out)).toBe(out);
});

test("no outside address is spelled out either, but for an e-mail's", () => {
  for (const text of HOSTILE) {
    if (/@|\*\*|href='\/\/|https:"?evil/.test(text)) continue;
    expect(withoutLinks(text).replace(/&#\w+;|&colon;/g, "")).not.toMatch(/(?:\/\/|www\.)evil\.example/i);
  }
});

test("everything else stays as it was written", () => {
  const text = [
    "## Open for *Acme*",
    "",
    "- The renewal [1], [2] is **late**; 3:4, a//b, C:\\Users, and/or",
    "- [ ] call sam@acme.com",
    "",
    "| Name | Due |",
    "|---|---|",
    "| Quote | 2026-12-31 |",
    "",
    "`const x = a[1]`",
  ].join("\n");
  expect(withoutLinks(text)).toBe(text);
  expect(withoutLinks("See [the *plan*](https://a.example/x) today [3].")).toBe("See the *plan* today [3].");
  expect(withoutLinks("[1](https://a.example)")).toBe("[1]");
  expect(withoutLinks("At https://a.example/x, says [4]")).toBe("At (link left out), says [4]");
  expect(withoutLinks("a<br>b")).toBe("a b");
});

test("hostile text costs little", () => {
  const started = performance.now();
  for (const bit of ["[", "![", "[a](", "[1,", "a://", " //", "<a", "> ", "&#58;", "[a](https://e.example)", "*_"]) withoutLinks(bit.repeat(4_000));
  expect(performance.now() - started).toBeLessThan(20_000);
});

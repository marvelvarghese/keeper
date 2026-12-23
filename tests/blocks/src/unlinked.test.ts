// What a renderer makes of a text that has been through `withoutLinks`: read
// with the GFM parser itself, transforms and all, not with patterns.
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { outsideCode, withoutLinks } from "@saas/blocks/unlinked";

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
  "]www.<br>&",
  "www.x@evil.example",
  "www.x@evil.example/a?q=1",
  "[www.x@evil.example](mailto:www.x@evil.example)",
  "www. /a",
  "x [1]\n\n[1]: /\\evil.example/?d=1",
  "![1]\n\n[1]: /\\evil.example/p.png",
  "[a [1]: b]: /\\evil.example\n\n[a [1]: b]",
];

// What the parser is not given: nested too deep, too long, or with too many marks.
const TOO_MUCH = [">".repeat(22) + " a\n\n", "\n".repeat(4_001), "1. ".repeat(30) + "a\n\n", "*_".repeat(2_001) + "\n\n", "http://a/" + ".".repeat(200) + "\n\n"];
test.each(TOO_MUCH.map((start, i) => [i, start] as const))("nothing leads anywhere in what is not parsed (%i)", (_i, start) => {
  for (const text of HOSTILE) expect(leads(withoutLinks(start + text).slice(-1_000))).toEqual([]);
  expect(withoutLinks(`${start}It is late [3], [4@1:20].`)).toMatch(/It is late \[3\], \[4@1:20\]\.$/);
});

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

test("a line shaped like a definition keeps its words", () => {
  expect(withoutLinks("[Owner]: Sam\n\n[1]: Roadmap")).toBe("[Owner]\\: Sam\n\n[1]\\: Roadmap");
  expect(withoutLinks("“see https://a.example/x”")).toBe("“see (link left out)”");
});

test("a long text is cleaned in pieces that read as they did together", () => {
  const long = [
    "# Tasks",
    ...Array.from({ length: 300 }, (_, i) => `- **Task_${i}** is *late* and owned by \`usr_${i}\` [1]\n  - and [ ] more`),
    "",
    "```ts\nconst a = b[0](c);\n\n- not a list\n\nnor a paragraph\n```",
    "",
    ...Array.from({ length: 60 }, (_, i) => `Paragraph ${i} of *some* length, ${"with words ".repeat(12)}\n`),
    "| a | b |\n|---|---|\n| 1 | 2 |",
    "",
    "- ".repeat(30).trim(),
  ].join("\n");
  expect(long.length).toBeGreaterThan(20_000);
  // Too long to be read whole: the one thing in it a link could be made of has a space.
  expect(withoutLinks(long)).toBe(long.replace("](c)", "] (c)"));
  // What one piece leaves open does not change what the next one is.
  const pad = `${"word ".repeat(790)}\n\n`;
  for (const open of ["```\na", "~~~", "- a\n\n  ```\n  b", "<!--", "<pre>", "> ```", "[a", "`a", "\n\n[^a]: b\n\n    ```"]) {
    for (const next of ["[x](/\\evil.example)", "```\n\n[x](/\\evil.example)\n", "text\n~~~\n[x](/\\evil.example)", "[    \\[x\\](/\\evil.example)](y)", "[99]    [x](/\\evil.example)", "[r]: /\\evil.example\n\n[r]"]) {
      const out = withoutLinks(`${open}\n\n${pad}${next}\n\n${pad}[r]`, (text) => text.replaceAll("[99]", ""));
      expect([open, next, leads(out)]).toEqual([open, next, []]);
    }
  }
});

// What the review of the pieces found: read alone each piece was clean, and together they were not.
const WORDS = "word ".repeat(800);
test.each([
  `${WORDS}[click\n* \n](/\\evil.example/a) end`,
  `${WORDS}![pic\n+ \n](/\\evil.example/p.png) end`,
  `${WORDS}[click\n+     \r](/\\evil.example/a) end`,
  `${WORDS}[click\n* [99]\n](/\\evil.example/a) end`,
  `${WORDS}[click\n2. a\n](/\\evil.example/a) end`,
  `1. a\n\n${WORDS}[click\n2. a](/\\evil.example/a) end`,
  ...["[click](/\\evil.example/a)", "![p](/\\evil.example/p.png)", '<img src="/\\evil.example/p.png">', "https&colon;//evil.example/a"].map((x) => `x[^a\`b] ${x} \`\n\n${WORDS}\n\n[^a\`b]: note\n`),
  ...["\u00a0", "\ufeff", "\u3000", "\u2028", "\f", "\v"].map((s) => `\`\`\`\na\n\`\`\`${s}\n\n${WORDS}\n\n\`\`\`\n[click](/\\evil.example/a)\n\`\`\`\n`),
  `${WORDS}\n- 2.     [click](/\\evil.example/a)`,
  `${WORDS}\n- 2. \`\`\`![p](/\\evil.example/a)`,
  `    ${WORDS}\n\n10.     [click](/\\evil.example/a)`,
  `    ${WORDS}\n\n2. ~~~![p](/\\evil.example/a)`,
  `    ${WORDS}\n\n2.     <1?bcc=x@evil.example>`,
  // Past what is read whole.
  `${WORDS.repeat(5)}\n- 2.     [click](/\\evil.example/a) <img src=x> https&colon;//evil.example`,
])("pieces are clean together too (%#)", (text) => {
  expect(leads(withoutLinks(text, (words) => words.replaceAll("[99]", "")))).toEqual([]);
});

test("long lists, numbered ones too, and long code keep what they are", () => {
  const numbered = Array.from({ length: 200 }, (_, i) => `${i + 1}. **Task ${i}** is late\n   and owned by \`usr_${i}\``).join("\n");
  const code = `Here:\n\n\`\`\`ts\n${"const a = b[0](c) * 2; // and some more words\n\n- x\n".repeat(200)}\`\`\`\n\nDone`;
  for (const text of [numbered, code]) {
    expect(text.length).toBeGreaterThan(9_000);
    expect(withoutLinks(text)).toBe(text);
  }
  const alone = `\`\`\`\n${"const a = 2;\n".repeat(800)}\`\`\`\n`;
  expect(withoutLinks(alone)).toBe(alone);
  expect(withoutLinks(code.replace("- x", "https://evil.example/a"))).toBe(code.replace("- x", "(link left out)"));
});

test("a mark the parser leaves out does not move what is taken out", () => {
  expect(withoutLinks("\ufeffSee [1]![p](/u) ok")).toBe("See [1]p ok");
  expect(withoutLinks("[99]\ufeff![p](/u)", (text) => text.replaceAll("[99]", ""))).toBe("p");
});

test("code past what is read whole is taken apart where it could be a link, and nowhere else", () => {
  const code = `\`\`\`\n${"if (a[0](b) && c < d) x[1] = y;\n".repeat(600)}\`\`\``;
  const long = `Here it is.\n\n${code}\n\nDone`;
  expect(long.length).toBeGreaterThan(16_000);
  expect(withoutLinks(long)).toBe(long.replaceAll("](", "] ("));
});

test("what is changed outside code is changed again when that shows more", () => {
  const cite = (text: string): string => text.replace(/\[\d\]/g, "");
  expect(withoutLinks("Agreed `[2]`[9]`.", cite)).toBe("Agreed ```.");
  expect(withoutLinks("[`[7]` https://a.example](https://a.example)", cite)).not.toContain("[7]");
  expect(withoutLinks("Kept: `b[0](c)`, dropped: [4]", cite)).toBe("Kept: `b[0](c)`, dropped: ");
});

test("code is told from the words around it", () => {
  const out = outsideCode("a[0] `b[0](c)` d[0]\n\n```\ne[0]\n```\n\nf[0]", (text) => text.replaceAll("[0]", ""));
  expect(out).toBe("a `b[0](c)` d\n\n```\ne[0]\n```\n\nf");
});

test("hostile text of an answer's length costs little", () => {
  for (const bit of ["[", "![", "]", "[a](", "](", "[x]", "[1,", "a://", " //", "<a", "<b><", "<!--", "> ", "1. ", "- ", "&#58;", "[a](https://e.example)", "*_", "a*b_", "**[a", "~~a", "|a", "`", "a\n", "\\", "- - - a\n", "a\r", "x@b.c ", "  a", "[a]: b\n\n"]) {
    // After an open bracket or an address each word costs more.
    for (const [start, length] of [["", 4_000], ["", 64_000], ["[", 64_000], ["http://a/", 64_000]] as const) {
      const started = performance.now();
      withoutLinks(`${start}${bit.repeat(length / bit.length)}a`);
      // A few hundred milliseconds here: the room is for a busy machine.
      expect([start, bit, length, performance.now() - started < 8_000]).toEqual([start, bit, length, true]);
    }
  }
}, 300_000);

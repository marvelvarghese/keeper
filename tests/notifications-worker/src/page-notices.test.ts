// KC-10: the inbox's emails — page.mentioned and comment.created.

import { renderEmailTemplate } from "@notifications-worker/templates/index";

const LINK = "https://app.example/w/acme/p/pg_0123456789abcdef0123456789abcdef#block-b1";

describe("page.mentioned", () => {
  test("says who, which page, what was said, and links to the block", () => {
    const mail = renderEmailTemplate(
      "page.mentioned",
      { actorName: "Ada Lovelace", pageTitle: "Trip plan", snippet: "Ask @ about the train", kind: "mention", link: LINK },
      { brandName: "Keeper" },
    )!;
    expect(mail.subject).toBe("Ada Lovelace mentioned you in Trip plan");
    expect(mail.text).toContain('"Ask @ about the train"');
    expect(mail.text).toContain(LINK);
    expect(mail.html).toContain(`href="${LINK}"`);
    expect(mail.html).toContain("Open Trip plan");
  });

  test("escapes everything, keeps the subject on one line, and writes no unsafe link", () => {
    const mail = renderEmailTemplate("page.mentioned", {
      actorName: "Eve\r\nBcc: x@evil.example",
      pageTitle: "<script>alert(1)</script>",
      snippet: '<img src=x onerror="alert(1)">',
      kind: "mention",
      link: "javascript:alert(1)",
    })!;
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<img");
    expect(mail.html).not.toContain("javascript:");
    expect(mail.text).not.toContain("javascript:");
  });

  test("falls back to plain words without a name, a title or a link", () => {
    const mail = renderEmailTemplate("page.mentioned", { kind: "mention" })!;
    expect(mail.subject).toBe("Someone mentioned you in Untitled");
    expect(mail.html).not.toContain("href=");
  });
});

describe("comment.created", () => {
  test("a mention in a comment, and a reply, read differently", () => {
    const mention = renderEmailTemplate("comment.created", { actorName: "Ada", pageTitle: "Plan", kind: "comment", snippet: "x", link: LINK })!;
    expect(mention.subject).toBe("Ada mentioned you in a comment on Plan");
    const reply = renderEmailTemplate("comment.created", { actorName: "Ada", pageTitle: "Plan", kind: "reply", snippet: "On it", link: LINK })!;
    expect(reply.subject).toBe("Ada replied in Plan");
    expect(reply.text).toContain('"On it"');
  });
});

// KB-7: a reminder on a date in a page.
describe("page.reminder", () => {
  test("names the page, quotes the words around the date and links to the block", () => {
    const mail = renderEmailTemplate("page.reminder", { pageTitle: "Trip plan", snippet: "Book the train 2026-12-24", link: LINK }, { brandName: "Keeper" })!;
    expect(mail.subject).toBe("Reminder: Trip plan");
    expect(mail.text).toContain('"Book the train 2026-12-24"');
    expect(mail.html).toContain(`href="${LINK}"`);
  });

  test("escapes the page's words and writes no unsafe link", () => {
    const mail = renderEmailTemplate("page.reminder", { pageTitle: "A\r\nBcc: x@evil.example", snippet: "<script>x</script>", link: "javascript:alert(1)" })!;
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("javascript:");
  });
});

// KS-7: a page shared with an email.
describe("page.shared", () => {
  test("says who shared which page and how, and links to it", () => {
    const link = "https://app.example/shared/org_1/pg_1";
    const mail = renderEmailTemplate("page.shared", { actorName: "Ada", pageTitle: "Roadmap", kind: "comment", link }, { brandName: "Keeper" })!;
    expect(mail.subject).toBe("Ada shared Roadmap with you (can comment)");
    expect(mail.html).toContain(`href="${link}"`);
  });
  test("names no one when the sharer is unknown, and escapes the title", () => {
    const mail = renderEmailTemplate("page.shared", { actorName: "", pageTitle: "<b>x</b>", kind: "view", link: "javascript:alert(1)" })!;
    expect(mail.subject).toBe("Someone shared <b>x</b> with you (can view)");
    expect(mail.html).not.toContain("<b>x</b>");
    expect(mail.html).not.toContain("javascript:");
  });
});

// KU-4: a database automation's message.
describe("automation.notify", () => {
  test("names the row, carries the message escaped and links to it", () => {
    const mail = renderEmailTemplate("automation.notify", { pageTitle: "Ship it", snippet: "Ship it is now <Done>", link: LINK }, { brandName: "Keeper" })!;
    expect(mail.subject).toBe("Update on Ship it");
    expect(mail.text).toContain('"Ship it is now <Done>"');
    expect(mail.html).toContain("Ship it is now &lt;Done&gt;");
    expect(mail.html).toContain(`href="${LINK}"`);
  });
});

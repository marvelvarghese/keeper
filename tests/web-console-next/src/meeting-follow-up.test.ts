import { isPersistedQueryKey } from "@web-console-next/lib/offline-cache";
import { addPeople, mailtoLink, MAILTO_MAX, readAddresses, signature, stillToSuggest } from "@web-console-next/lib/meetings/follow-up";
import { qk } from "@web-console-next/lib/query-keys";

const URL_ = "https://app.example.com/w/acme/p/pg_1";
/** The address as a mail app reads it. */
function open(link: string) {
  const [path, query] = link.slice("mailto:".length).split("?");
  const params = new Map(query!.split("&").map((p) => p.split("=") as [string, string]));
  return { to: path!, subject: decodeURIComponent(params.get("subject")!), body: decodeURIComponent(params.get("body")!), headers: [...params.keys()] };
}

describe("the address a mail app opens (KX-2)", () => {
  it("has the people, the subject and the message, and no header of its own from their text", () => {
    const link = mailtoLink({ to: ["ada@x.org", "o'b+1@x.org"], subject: "Q&A? 100%", body: "Hi\nall &bcc=eve@x.org" }, URL_);
    expect(open(link)).toEqual({ to: "ada@x.org,o'b%2B1@x.org", subject: "Q&A? 100%", body: "Hi\r\nall &bcc=eve@x.org", headers: ["subject", "body"] });
  });

  it("opens with no one in it", () => {
    expect(open(mailtoLink({ to: [], subject: "s", body: "b" }, URL_)).to).toBe("");
  });

  it.each([
    ["words", "word ".repeat(2_000)],
    ["no spaces", "語".repeat(3_000)],
    ["characters of two halves", "🙂".repeat(2_000)],
    ["line breaks", "a line\n".repeat(1_000)],
  ])("cuts a long message of %s to a safe length and says where the rest is", (_, body) => {
    const link = mailtoLink({ to: ["ada@x.org"], subject: "s", body }, URL_);
    expect(link.length).toBeLessThanOrEqual(MAILTO_MAX);
    expect(link.length).toBeGreaterThan(MAILTO_MAX * 0.8);
    const said = open(link).body;
    expect(said).toMatch(/…\r\n\r\nThe rest is in the notes: https:\/\/app\.example\.com\/w\/acme\/p\/pg_1$/);
    expect(body.replace(/\n/g, "\r\n").startsWith(said.split("…")[0]!)).toBe(true);
  });
});

it("reads addresses as people paste them, and keeps what is none", () => {
  expect(readAddresses("Ada <ada@x.org>, bob@x.org; carl@x.org dora@x.org\neve")).toEqual({ addresses: ["ada@x.org", "bob@x.org", "carl@x.org", "dora@x.org"], rest: "eve" });
  expect(readAddresses(" , ")).toEqual({ addresses: [], rest: "" });
});

it("puts each person in once, and offers who is not in yet", () => {
  expect(addPeople(["ada@x.org"], ["ADA@x.org", "bob@x.org", "bob@x.org"])).toEqual(["ada@x.org", "bob@x.org"]);
  expect(addPeople([], Array.from({ length: 60 }, (_, i) => `a${i}@x.org`))).toHaveLength(50);
  expect(stillToSuggest([{ name: "Ada", email: "ada@x.org" }, { name: null, email: "bob@x.org" }], ["Ada@x.org"])).toEqual([{ name: null, email: "bob@x.org" }]);
});

it("is signed with the first name", () => {
  expect(signature(" Ada Lindqvist ")).toBe("Ada");
  expect(signature(null)).toBeUndefined();
  expect(signature("  ")).toBeUndefined();
});

it("a draft is not kept on the device", () => {
  expect(isPersistedQueryKey(qk.followUp("org_1", "pg_1"))).toBe(false);
});

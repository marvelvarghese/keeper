// KW-5: card, bank and ID numbers, phone numbers and addresses, out of a transcript.
// Every number here is a published test number or made up.

import { endsInNumber, hideInterim, hideNumbers } from "@meetings-worker/hide-numbers";

const hide = (text: string) => hideNumbers([text])[0];

describe("what is hidden", () => {
  it.each([
    ["my card is 4242 4242 4242 4242.", "my card is [card number]."],
    ["It's 4242-4242-4242-4242, thanks", "It's [card number], thanks"],
    ["4242424242424242", "[card number]"],
    ["amex 3782 822463 10005 ok", "amex [card number] ok"],
    ["5555 5555, 5555. 4444", "[card number]"],
    ["2223 0031 2200 3222", "[card number]"],
    ["6011 1111 1111 1117", "[card number]"],
    // Its date and code, said in the same breath.
    ["4242 4242 4242 4242 12 26 123 and then", "[card number] and then"],
    ["four two four two, four two four two four two four two four two four two", "[card number]"],
    ["Double four, um, " + "four ".repeat(13) + "eight", "[card number]"],
    ["forty-two forty-two forty two forty two forty-two forty-two forty-two forty-two please", "[card number] please"],
    ["٤٢٤٢ ٤٢٤٢ ٤٢٤٢ ٤٢٤٢", "[card number]"],
    // Misheard: it fails its check, but was said to be a card.
    ["my card number is 4242 4242 4242 4243", "my card number is [card number]"],
    ["the CVC is 123", "the CVC is [security code]"],
    ["IBAN DE89 3704 0044 0532 0130 00.", "IBAN [bank account]."],
    ["DE89370400440532013000", "[bank account]"],
    ["GB29 NWBK 6016 1331 9268 19", "[bank account]"],
    ["D E eight nine three seven oh four oh oh four four oh five three two oh one three oh oh oh", "[bank account]"],
    ["the account number is 12345678", "the account number is [bank account]"],
    ["routing 021000021", "routing [bank account]"],
    ["123-45-6789", "[ID number]"],
    ["my social security number is one two three four five six seven eight nine", "my social security number is [ID number]"],
    ["call (415) 555-0123 or 1-212-555-0199", "call [phone number] or [phone number]"],
    ["+44 20 7946 0958 works", "[phone number] works"],
    ["plus four nine one five one two three four five six seven", "[phone number]"],
    ["06 12 34 56 78", "[phone number]"],
    ["four one five, five five five, oh one two three", "[phone number]"],
    ["my mobile is 555 0123", "my mobile is [phone number]"],
    ["write to Jo.Smith+x@mail.acme.co.uk, please", "write to [email address], please"],
    ["it's jo dot smith at acme dot com", "it's [email address]"],
  ])("%s", (said, kept) => {
    expect(hide(said)).toBe(kept);
  });

  it.each([
    "We grew 12% to 1,250,000 dollars in 2026, from 980,000.",
    "The years 2023, 2024 and 2025",
    "On 2026-12-23 at 10:30, room 4",
    "It costs $4155550123 in total",
    "one two three, testing one two",
    "ten twenty thirty forty fifty",
    "Order 1234 5678 9012 3456 shipped",
    "4242 4242 4242 4241 is not one",
    "Look at this at the office. Two of us will.",
    "No one oh well six people",
    "version 3.14159 of it",
    "Paragraph DE 12 of the law",
  ])("left alone: %s", (text) => {
    expect(hide(text)).toBe(text);
  });
});

describe("over several texts", () => {
  it("one number is found, and labelled once", () => {
    expect(hideNumbers(["Sure. My card is 4242 4242", "4242", "4242, and the name is Jo", "2026"])).toEqual(["Sure. My card is [card number]", "", ", and the name is Jo", "2026"]);
    expect(hideNumbers(["Call me: 415", "555 0123. Bye."])).toEqual(["Call me: [phone number]", ". Bye."]);
    expect(hideNumbers(["a", "b"])).toEqual(["a", "b"]);
    expect(hideNumbers([])).toEqual([]);
  });

  it("a piece at the edge of the audio goes too, when the audio was cut there", () => {
    const texts = ["4242 4242, hi", "in 2026 we sold 12345 of them", "it's 4242 4242"];
    expect(hideNumbers(texts)).toEqual(texts);
    expect(hideNumbers(texts, { cutAtStart: true, cutAtEnd: true })).toEqual(["[number], hi", texts[1], "it's [number]"]);
    expect(hideNumbers(["It was 2026"], { cutAtEnd: true })).toEqual(["It was 2026"]);
  });

  it("knows what the next text may go on with", () => {
    for (const text of ["my card is 4242", "four two.", "it's D E", "GB29 NWBK"]) expect([text, endsInNumber(text)]).toEqual([text, true]);
    for (const text of ["", "4242 and so on", "We agreed.", "I"]) expect([text, endsInNumber(text)]).toEqual([text, false]);
  });
});

describe("text still being written down", () => {
  it("shows no part of a number until it is complete", () => {
    expect(hideInterim("my card is 4242 42", false)).toBe("my card is");
    expect(hideInterim("my card is 4242 4242 4242 4242 and", false)).toBe("my card is [card number] and");
    expect(hideInterim("4242 4242 expires", true)).toBe("expires");
    expect(hideInterim("4242 42", true)).toBe("");
    expect(hideInterim("we agreed", true)).toBe("we agreed");
  });
});

it("a long text of nothing but numbers is read in good time", () => {
  const started = Date.now();
  const lines = Array.from({ length: 50_000 }, (_, i) => `${i % 10} ${(i * 7919) % 100} one two A B`);
  expect(hideNumbers(lines)).toHaveLength(50_000);
  expect(hideNumbers(["1 ".repeat(200_000), "a".repeat(200_000), "a.".repeat(100_000), "one ".repeat(50_000)])).toHaveLength(4);
  expect(hideNumbers(Array.from({ length: 20_000 }, () => "call 415 555 0123 or jo@acme.com"))[19_999]).toBe("call [phone number] or [email address]");
  expect(Date.now() - started).toBeLessThan(10_000);
}, 60_000);

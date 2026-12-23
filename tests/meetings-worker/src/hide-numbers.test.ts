// KW-5: card, bank and ID numbers, phone numbers and addresses, out of a transcript.
// Every number here is a published test number or made up.

import { hideLive, hideNumbers, opensIn } from "@meetings-worker/hide-numbers";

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
    // What an independent review found missed.
    ["it's jo.smith at acme.com", "it's [email address]"],
    ["my social is 123456789", "my social is [ID number]"],
    ["sort code 20-00-00 account 55779911", "sort code [bank account] account [bank account]"],
    ["my account is 55779911", "my account is [bank account]"],
    ["it's 415 5550123", "it's [phone number]"],
    ["De89 3704 0044 0532 0130 00", "[bank account]"],
    ["gb29 nwbk 6016 1331 9268 19", "[bank account]"],
    ["card number 4242 and 4242 and 4242 and 4242", "card number [card number] and and and"],
    ["4242 4242. Okay. 4242 4242. Got it.", "[card number]. Okay. . Got it."],
    ["4242 4242. Perfect. 4242. One moment. 4242", "[card number]. Perfect. . One moment."],
    ["passport number X1234567", "passport number [ID number]"],
    ["national insurance number QQ 12 34 56 C", "national insurance number [ID number] C"],
    ["IBAN DE89 3704 0044 0532 0130 01", "IBAN [bank account]"],
    ["call me on 415 and 555 0123", "call me on [phone number] and"],
    ["call me on 415 and 555 and 0123", "call me on [phone number] and and"],
    ["my number is 415 555, and then 0123", "my number is [phone number], and then"],
    ["my email is jo at acme.com", "my email is [email address]"],
    ["send it to jo at acme.com", "send it to [email address]"],
    ["email sales at stripe.com please", "email [email address] please"],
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
    // Wrongly hidden before, as the review found.
    "Our card revenue grew from 2023 2024 2025",
    "We have mobile users 1200000",
    "text me the 1000000 row csv",
    "call me on 12 5 2026",
    "phone interviews scheduled 2026-12-23",
    "The passport project: 2023, 2024",
    "routing took 250000 requests",
    "the pin code changed 300 times",
    "a share of 0.123456789",
    "Look at acme.com, or meet at example.org",
    "2026-12-23 10:30:15",
    "We hired 212 and 555 and 1234 people",
    "The team at acme.com",
    "our co-founder at stripe.com",
    "we grew the account to 250000 users",
    "the account of 500000 dollars",
    "routing to 250000 requests",
    "passport to 1200000 people",
    "Sales at stripe.com",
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

  it("one plain amount at the edge is no piece", () => {
    for (const text of ["the budget for IT 2025 2026", "We compare DE 2023, 2024", "we sold 25000", "in 2025, 2026", "on 2026-12-23"]) expect(hideNumbers([text], { cutAtEnd: true })).toEqual([text]);
    expect(hideNumbers(["it's 1234 5678 uh"], { cutAtEnd: true })).toEqual(["it's [number] uh"]);
    expect(hideNumbers(["it's 1234 5678", "Okay."], { cutAtEnd: true })).toEqual(["it's [number]", "Okay."]);
  });

  it("what was said before tells a short piece, and what is left beside a card is one", () => {
    expect(hideNumbers(["my card is 4242"], { cutAtEnd: true })).toEqual(["my card is [number]"]);
    expect(hideNumbers(["it's 4155550"], { cutAtEnd: true })).toEqual(["it's [number]"]);
    expect(hideNumbers(["4242 4242 4242 4242 1111 1111 1111 1111 1111"], { cutAtEnd: true })).toEqual(["[card number] [number]"]);
    expect(hideNumbers(["it's FR14 2004 1010 0505 0001 3M"], { cutAtEnd: true })).toEqual(["it's [number]"]);
  });

  it("knows which text holds what the next may go on with", () => {
    for (const text of ["my card is 4242", "four two.", "4242 4242 uh", "4242\nOkay.", "it's D E", "GB29 NWBK", "jo dot smith at", "it's double"]) expect([text, opensIn(["Hello.", text])]).toEqual([text, 1]);
    for (const text of ["", "4242 and so on", "We agreed.", "I"]) expect([text, opensIn(["Hello.", text])]).toEqual([text, null]);
    expect(opensIn(["Hello.", "it's 4242", "Okay.", "4242"])).toBe(1);
  });
});

describe("a number the audio was cut in", () => {
  /** Line after line, each read with what is kept of those before; and once it is over. */
  const live = (...lines: string[]) => {
    let kept: string[] = [];
    let shown: string[] = [];
    for (const line of lines) ({ kept, shown } = hideLive([...kept, line]));
    const over = hideNumbers(kept, { cutAtEnd: true, cutAtLines: true });
    // What is hidden in the end was not shown before.
    over.forEach((text, n) => text.includes("[") && expect(shown[n]).not.toMatch(/\d{3}|\d, \d/));
    return over;
  };

  it("both pieces go, as they came on stage, and stay gone", () => {
    const said = ["Hello.", "And my phone number is 4143", "I'm, I'm, I'm, I'm, 0, 1, 2, 3.", "We agreed to move the launch to Friday, and 12 people will come."];
    expect(live(...said)).toEqual(["Hello.", "And my phone number is [number]", "I'm, I'm, I'm, I'm, [number].", said[3]]);
    expect(live(...said, "In room 4143.")).toEqual(["Hello.", "And my phone number is [number]", "I'm, I'm, I'm, I'm, [number].", said[3], "In room 4143."]);
    // Read at once too.
    expect(hideNumbers(said, { cutAtLines: true })).toEqual(live(...said));
  });

  it.each([
    [["my card number is 4242", "the the the 4242, right"], ["my card number is [number]", "the the the [number], right"]],
    [["call me on 415", "Okay.", "I'm I'm 0 1 2 3 thanks"], ["call me on [number]", "Okay.", "I'm I'm [number] thanks"]],
    [["the account number is 5577.", "We go on."], ["the account number is [number].", "We go on."]],
    // The second piece heard well.
    [["My phone number is 415", "555", "I'm, I'm, 0123, thanks"], ["My phone number is [number]", "", "I'm, I'm, [number], thanks"]],
    [["My phone number is 415", "555 and then I forget the rest"], ["My phone number is [number]", "and then I forget the rest"]],
    [["My phone number is", "415", "I'm, I'm, 0123."], ["My phone number is", "[number]", "I'm, I'm, [number]."]],
    // The next line begins with a number of its own.
    [["The account number is 5577", "One more thing before we go"], ["The account number is [number]", "One more thing before we go"]],
    [["My phone number is 415", "300 people came to the launch"], ["My phone number is [number]", "300 people came to the launch"]],
    [["Call me on 415.", "Okay.", "Two, three, four people came"], ["Call me on [number].", "Okay.", "Two, three, four people came"]],
    // Other ways to say it.
    [["My mobile is 415", "I'm, I'm, 0123."], ["My mobile is [number]", "I'm, I'm, [number]."]],
    [["My card is 4242", "the the the 4242."], ["My card is [number]", "the the the [number]."]],
    [["My phone number's 415", "I'm, I'm, 0123."], ["My phone number's [number]", "I'm, I'm, [number]."]],
    [["My phone number is +44 77", "I'm, I'm, 0123."], ["My phone number is +[number]", "I'm, I'm, [number]."]],
    // Heard whole after all.
    [["my phone number is 415", "555 0123 thanks"], ["my phone number is [phone number]", "thanks"]],
  ])("%j", (said, kept) => {
    expect(live(...said)).toEqual(kept);
  });

  it.each([
    [["We meet in room 4143", "0, 1, 2, 3 and go"]],
    [["The invitation went to 4143", "people last week"]],
    [["It is 4143 people", "and 500 more"]],
    [["my phone number is new", "4143, 4144 and 4145 are rooms"]],
    [["The account is at 400", "users now"]],
    [["call me at 1030", "or later"]],
    [["my phone number is from 2019", "2020, 2021"]],
    [["my card is $400", "and 300"]],
    [["The phone costs 400", "dollars"]],
    [["my phone number is long", "I'm, I'm, 0, 1, 2, 3."]],
    // What a review found hidden.
    [["The phone number is 450", "thousand of them"]],
    [["Call me on 12 5", "2026 in the morning"]],
    [["My number is 350", "for the quarter, and I am confident"]],
    [["On mobile it's 400", "milliseconds slower than desktop"]],
    [["The visa is for 180", "days and then you renew"]],
    [["The business card is 350", "gram paper"]],
    [["We tested the card on 300", "devices"]],
    [["Our phone number is on 300", "flyers and mugs"]],
    [["If it breaks, call me.", "It's 250", "people we have to move"]],
    [["That is the phone number. It's 250", "for the team"]],
    [["On my phone it's 1130", "so let's stop here"]],
    [["Call me on 1130", "or so"]],
    [["The new phone is 999", "dollars at launch"]],
    [["Call me at 9", "500 people will be there"]],
    [["Text me at 8", "100 invites are left"]],
  ])("left alone: %j", (said) => {
    expect(live(...said)).toEqual(said);
  });

  it("only the next line goes on with it, and not with an ordinary number", () => {
    expect(live("my phone number is 4143", "4143 people came")).toEqual(["my phone number is [phone number]", "people came"]);
    expect(live("my phone number is 4143", "I'm, I'm, 500 people came")).toEqual(["my phone number is [number]", "I'm, I'm, 500 people came"]);
    expect(live("my phone number is 4143", "We sold 500.", "I'm, I'm, 300.")).toEqual(["my phone number is [number]", "We sold 500.", "I'm, I'm, 300."]);
    expect(live("my phone number is 4143", "I'm, I'm, 2026.")).toEqual(["my phone number is [number]", "I'm, I'm, 2026."]);
  });

  it("an answer after an okay is not taken for the rest of it", () => {
    expect(live("Call me on 415.", "Okay.", "300.", "That's what we sold")).toEqual(["Call me on [number].", "Okay.", "300.", "That's what we sold"]);
  });

  it("where nothing was cut, nothing changes", () => {
    const said = ["my phone number is 4143", "I'm, I'm, 0, 1, 2, 3."];
    expect(hideNumbers(said)).toEqual(said);
  });
});

describe("the last texts of a talk that goes on", () => {
  it("a number that may go on is not said until what follows shows it is none", () => {
    expect(hideLive(["We sold 2026"])).toEqual({ shown: ["We sold …"], kept: ["We sold 2026"] });
    expect(hideLive(["We sold 2026", "of them"])).toEqual({ shown: ["We sold 2026", "of them"], kept: ["We sold 2026", "of them"] });
    const first = hideLive(["It is 4242 4242", "Okay."]);
    expect(first.shown).toEqual(["It is …", "Okay."]);
    expect(hideLive([...first.kept, "4242 4242", "thanks"]).shown).toEqual(["It is [card number]", "Okay.", "", "thanks"]);
  });

  it("no part of one that does not look like it goes on is said either", () => {
    expect(hideLive(["it's 4242 4242 4242 double"]).shown).toEqual(["it's … double"]);
    expect(hideLive(["it's 4242 4242 4242 double.", "four two four two"]).shown).toEqual(["it's [card number]", ""]);
    const iban = hideLive(["it's FR14 2004 1010 0505 0001 3M"]);
    expect(iban.shown).toEqual(["it's …"]);
    expect(hideLive([...iban.kept, "02 606 thanks"]).shown).toEqual(["it's [bank account]", "thanks"]);
  });

  it("a word or two that say a digit are said as they are", () => {
    for (const text of ["we chose the second one", "in room 12"]) expect(hideLive([text]).shown).toEqual([text]);
    expect(hideLive(["4242", "Okay.", "4"]).shown).toEqual(["…", "Okay.", "…"]);
  });

  it("one that is complete is labelled at once, and gone for good once something else is said", () => {
    const { shown, kept } = hideLive(["it's 415 555 0123"]);
    expect([shown, kept]).toEqual([["it's [phone number]"], ["it's 415 555 0123"]]);
    expect(hideLive([...kept, "call me"]).kept).toEqual(["it's [phone number]", "call me"]);
  });

  it("what was said before tells what a number is", () => {
    expect(hideLive(["My mobile number is", "555 0123 thanks"]).shown).toEqual(["My mobile number is", "[phone number] thanks"]);
    expect(hideLive(["jo dot smith at", "acme dot com please"]).shown).toEqual(["[email address]", "please"]);
  });
});

it("a long text of nothing but numbers is read in good time", () => {
  const started = Date.now();
  const lines = Array.from({ length: 50_000 }, (_, i) => `${i % 10} ${(i * 7919) % 100} one two A B`);
  expect(hideNumbers(lines)).toHaveLength(50_000);
  expect(hideNumbers(["1 ".repeat(200_000), "a".repeat(200_000), "a.".repeat(100_000), "one ".repeat(50_000)])).toHaveLength(4);
  expect(hideNumbers(Array.from({ length: 20_000 }, () => "call 415 555 0123 or jo@acme.com"))[19_999]).toBe("call [phone number] or [email address]");
  expect(hideNumbers(["415 555 0123 ".repeat(150_000) + "okay 1"])).toHaveLength(1);
  expect(hideNumbers(["415 555 0123 okay ".repeat(100_000)])).toHaveLength(1);
  expect(Date.now() - started).toBeLessThan(30_000);
}, 60_000);

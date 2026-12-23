import { page } from "./dom";
import { inCall, nameOn, people, readable, Speaking } from "@web-clipper/meet-page";

// A page shaped as meet-page.ts says Meet's is. It is made up: Meet's own page
// can only be tried in a call.
const tile = (id: string, name: string, own = false) =>
  `<div data-participant-id="${id}"><div data-requested-participant-id="${id}"><video></video><div class="a b" id="mark-${id}"><div></div></div><button class="x"><i id="icon-${id}">mic</i></button><span data-self-name="You">${own ? "You" : name}</span></div></div>`;
const meet = (tiles: string) => page(`<body><div>${tiles}</div><div id="outside" class="q"></div></body>`, "https://meet.google.com/abc-defg-hij");
const at = (doc: Document, id: string) => doc.getElementById(id)!;

test("knows a call's address from Meet's other pages", () => {
  expect(["/abc-defg-hij", "/lookup/standup-1"].every(inCall)).toBe(true);
  expect(["/", "/landing", "/new", "/abc-defg-hij/x", "/abcdefghij"].some(inCall)).toBe(false);
});

test("reads the name on a tile, and never the member's own", () => {
  const doc = meet(tile("1", "Priya Shah") + tile("2", "", true) + `<div data-participant-id="3"><span class="notranslate">Tom</span></div><div data-participant-id="4"><video></video></div>`);
  expect([...doc.querySelectorAll("[data-participant-id]")].map(nameOn)).toEqual(["Priya Shah", null, "Tom", null]);
  expect([readable(doc), people(doc), people(meet(""))]).toEqual([true, true, false]);
  expect(readable(meet(`<div data-participant-id="4"><video></video></div>`))).toBe(false);
  expect(readable(meet(""))).toBe(false);
});

test("an icon is not a name, though it is marked as one", () => {
  const icon = `<i class="google-material-icons notranslate">mic_off</i><span class="notranslate" aria-hidden="true">push_pin</span><span class="notranslate">more_vert</span>`;
  const doc = meet(`<div data-participant-id="1">${icon}</div><div data-participant-id="2">${icon}<span class="notranslate">Tom</span></div>`);
  expect([...doc.querySelectorAll("[data-participant-id]")].map(nameOn)).toEqual([null, "Tom"]);
  expect(readable(meet(`<div data-participant-id="1">${icon}</div>`))).toBe(false);
});

test("who speaks is whose mark keeps moving", () => {
  const doc = meet(tile("1", "Priya") + tile("2", "Tom") + tile("3", "", true));
  const speaking = new Speaking();
  for (let t = 0; t <= 600; t += 200) speaking.changed(at(doc, "mark-1"), t);
  speaking.changed(at(doc, "mark-2"), 100); // once: muted, or the layout
  for (const t of [0, 200, 400]) speaking.changed(at(doc, "mark-3"), t);
  expect(speaking.names(600)).toEqual(["Priya"]);
  expect(speaking.names(1_100)).toEqual([]);
  speaking.changed(at(doc, "mark-2"), 2_000);
  speaking.changed(at(doc, "mark-2"), 2_200);
  expect(speaking.names(2_300)).toEqual(["Tom"]);
  doc.querySelector("[data-participant-id='2']")!.remove();
  expect(speaking.names(2_300)).toEqual([]);
});

test("what has text, is large, is a tile or is outside one says nothing", () => {
  const doc = meet(tile("1", "Priya"));
  const speaking = new Speaking();
  const big = at(doc, "mark-1").firstElementChild!;
  big.getBoundingClientRect = () => ({ width: 640, height: 360 }) as DOMRect;
  for (const el of [at(doc, "icon-1"), at(doc, "outside"), doc.querySelector("[data-participant-id]")!, big]) for (const t of [0, 100, 200]) speaking.changed(el, t);
  expect(speaking.names(200)).toEqual([]);
});

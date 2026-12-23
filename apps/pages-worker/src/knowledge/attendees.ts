// keeper-knowledge KE-2 (design §2): which of a meeting's attendees are people
// to remember, and which company each is from. Only what the invite says:
// nobody is looked up.

/** Mail anyone can have an address at: it says nothing about where someone works. */
const FREE_MAIL: ReadonlySet<string> = new Set(
  (
    "gmail.com googlemail.com outlook.com hotmail.com hotmail.co.uk hotmail.fr hotmail.de hotmail.it hotmail.es live.com live.co.uk live.fr live.nl msn.com " +
    "yahoo.com yahoo.co.uk yahoo.co.in yahoo.in yahoo.fr yahoo.de yahoo.es yahoo.it yahoo.ca yahoo.com.br yahoo.com.au yahoo.co.jp ymail.com rocketmail.com aol.com " +
    "icloud.com me.com mac.com proton.me protonmail.com pm.me gmx.com gmx.de gmx.net gmx.at gmx.ch web.de t-online.de freenet.de mail.com zoho.com zohomail.com zohomail.in " +
    "yandex.com yandex.ru ya.ru mail.ru bk.ru list.ru inbox.ru rambler.ru fastmail.com fastmail.fm hey.com tutanota.com tuta.com tuta.io hushmail.com mailbox.org posteo.de duck.com " +
    "rediffmail.com qq.com 163.com 126.com sina.com foxmail.com naver.com daum.net hanmail.net orange.fr wanadoo.fr free.fr laposte.net sfr.fr libero.it virgilio.it tiscali.it alice.it " +
    "comcast.net verizon.net att.net sbcglobal.net bellsouth.net cox.net btinternet.com sky.com talktalk.net virginmedia.com ntlworld.com shaw.ca rogers.com sympatico.ca bigpond.com optusnet.com.au " +
    "uol.com.br bol.com.br terra.com.br seznam.cz wp.pl o2.pl onet.pl interia.pl telenet.be skynet.be ziggo.nl kpnmail.nl bluewin.ch privaterelay.appleid.com users.noreply.github.com"
  ).split(" "),
);

/** Calendars, rooms and lists, by where their addresses are. */
const NOT_PEOPLE_DOMAIN = /(^|\.)(calendar\.google\.com|resource\.calendar\.google\.com|googlegroups\.com|groups\.outlook\.com|lists?\.[^.]+\.[^.]+)$/;

/** Addresses nobody answers as themselves: machines, shared mailboxes, lists, rooms. */
const NOT_PEOPLE_LOCAL =
  /^(no-?reply|do-?not-?reply|donotreply|notifications?|alerts?|mailer-daemon|postmaster|bounces?|calendar|invites?|bot|automated|info|contact|hello|hi|hey|office|team|all|everyone|everybody|staff|company|sales|support|help|helpdesk|service|customerservice|admin|administrator|webmaster|billing|accounts?|accounting|finance|invoices?|payments?|hr|people|jobs?|careers?|recruiting|recruitment|talent|press|media|marketing|pr|news|newsletter|events?|legal|privacy|security|abuse|it|ops|engineering|dev|developers?|product|design|feedback|orders?|bookings?|reservations?|reception|frontdesk|groups?|lists?|rooms?|conference|boardroom|resources?|equipment)$|(^|[._+-])(no-?reply|donotreply|room|list|group|team|all)$|^(room|conf|conference|meeting-?room|list|group|team)[._-]/;

/** `Ada <ada@x>` is not what a calendar gives; this is an address or nothing. */
const ADDRESS = /^[^\s@<>()[\]\\,;:"]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/;

export interface Person {
  /** Lowercase. */
  email: string;
  /** What the calendar calls them, or null. */
  name: string | null;
  /** Their company's domain, or null for free mail. */
  domain: string | null;
}

export function domainOf(email: string): string | null {
  return ADDRESS.exec(email.trim().toLowerCase())?.[1] ?? null;
}

/** The same mailbox however it is written: Gmail ignores dots, and most ignore what follows a plus. */
function mailbox(email: string): string {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  const plain = local.split("+")[0]!;
  return domain === "gmail.com" || domain === "googlemail.com" ? `${plain.replaceAll(".", "")}@gmail.com` : `${plain}@${domain}`;
}

/**
 * The attendees from outside, once each. `own`: the member's addresses, whose
 * domains are colleagues' too, unless anyone can have one there. `colleagues`:
 * the addresses of the workspace's people.
 */
export function outsiders(attendees: ReadonlyArray<{ name: string | null; email: string | null }>, own: readonly string[], colleagues: ReadonlySet<string>): Person[] {
  const mine = new Set(own.map(mailbox));
  const inside = new Set([...colleagues].map(mailbox));
  const home = new Set(own.map(domainOf).filter((d): d is string => d !== null && !FREE_MAIL.has(d)));
  const out = new Map<string, Person>();
  for (const a of attendees) {
    const email = (a.email ?? "").trim().toLowerCase();
    const domain = domainOf(email);
    if (!domain || email.length > 320) continue;
    const key = mailbox(email);
    if (mine.has(key) || inside.has(key) || home.has(domain)) continue;
    if (NOT_PEOPLE_DOMAIN.test(domain) || NOT_PEOPLE_LOCAL.test(email.slice(0, email.lastIndexOf("@")))) continue;
    const given = (a.name ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    const name = given && !given.includes("@") ? given : null;
    const known = out.get(key);
    if (known) known.name ??= name;
    else out.set(key, { email, name, domain: FREE_MAIL.has(domain) ? null : domain });
  }
  return [...out.values()];
}

/** Endings of two parts: `acme.co.uk` is Acme, not Co. */
const SECOND_LEVEL = /\.(?:co|com|org|net|gov|gob|gouv|ac|edu|or|ne|go|nic|mil)\.[a-z]{2}$/;

/** A company's name until someone gives it one: its domain without the ending. */
export function companyName(domain: string): string {
  const bare = SECOND_LEVEL.test(domain) ? domain.replace(SECOND_LEVEL, "") : domain.slice(0, domain.lastIndexOf("."));
  const name = bare.slice(bare.lastIndexOf(".") + 1) || domain;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

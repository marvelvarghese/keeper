// keeper-teams KT-6 (design §5.1): a workspace shows that it owns an email
// domain by publishing a TXT record, which Keeper reads over DNS-over-HTTPS.

import { DOMAIN_RECORD_PREFIX, DOMAIN_TOKEN_PREFIX } from "@saas/contracts/sso";

const DOH_URL = "https://cloudflare-dns.com/dns-query";
const LOOKUP_MS = 5000;

/** Mail for anybody: no workspace can own these. */
const PUBLIC_MAIL_DOMAINS: ReadonlySet<string> = new Set(
  `gmail.com googlemail.com outlook.com hotmail.com live.com msn.com passport.com outlook.fr outlook.de outlook.es outlook.it outlook.in outlook.jp
   hotmail.co.uk hotmail.fr hotmail.de hotmail.it hotmail.es live.co.uk live.fr live.nl live.de
   yahoo.com yahoo.co.uk yahoo.co.in yahoo.co.jp yahoo.fr yahoo.de yahoo.it yahoo.es yahoo.ca yahoo.com.br yahoo.com.au yahoo.in ymail.com rocketmail.com myyahoo.com
   icloud.com me.com mac.com privaterelay.appleid.com
   aol.com aim.com verizon.net att.net sbcglobal.net bellsouth.net comcast.net cox.net charter.net spectrum.net earthlink.net
   proton.me protonmail.com protonmail.ch pm.me tutanota.com tutanota.de tuta.io tuta.com tutamail.com keemail.me
   fastmail.com fastmail.fm hey.com hushmail.com zoho.com zohomail.com zohomail.in zohomail.eu mail.com email.com usa.com post.com engineer.com consultant.com
   gmx.com gmx.net gmx.de gmx.at gmx.ch web.de t-online.de freenet.de arcor.de posteo.de mailbox.org
   orange.fr wanadoo.fr free.fr laposte.net sfr.fr neuf.fr bbox.fr libero.it virgilio.it tiscali.it alice.it tin.it
   btinternet.com sky.com talktalk.net virginmedia.com ntlworld.com blueyonder.co.uk
   telus.net shaw.ca rogers.com sympatico.ca bigpond.com optusnet.com.au iinet.net.au xtra.co.nz
   mail.ru bk.ru inbox.ru list.ru internet.ru yandex.ru yandex.com ya.ru rambler.ru ukr.net i.ua
   qq.com foxmail.com 163.com 126.com yeah.net sina.com sina.cn sohu.com aliyun.com 139.com 189.cn naver.com daum.net hanmail.net nate.com kakao.com
   docomo.ne.jp ezweb.ne.jp softbank.ne.jp i.softbank.jp nifty.com
   rediffmail.com sify.com uol.com.br bol.com.br terra.com.br ig.com.br globo.com globomail.com
   seznam.cz centrum.cz wp.pl o2.pl onet.pl interia.pl op.pl abv.bg mail.bg freemail.hu citromail.hu
   ziggo.nl kpnmail.nl planet.nl xs4all.nl telenet.be skynet.be bluewin.ch
   duck.com simplelogin.com anonaddy.com addy.io mozmail.com
   mailinator.com guerrillamail.com 10minutemail.com tempmail.com temp-mail.org yopmail.com trashmail.com sharklasers.com getnada.com maildrop.cc dispostable.com`
    .split(/\s+/)
    .filter(Boolean),
);

export const isPublicMailDomain = (domain: string): boolean => PUBLIC_MAIL_DOMAINS.has(domain);

/** The domain as it is stored: lower case, in its ASCII form. Null when it is not one. */
export function normalizeDomain(raw: string): string | null {
  const typed = raw.trim().replace(/^@/, "").replace(/\.$/, "").toLowerCase();
  if (!typed || typed.length > 253 || /[\s/:@?#\\%[\]]/.test(typed)) return null;
  let host: string;
  try {
    host = new URL(`https://${typed}`).hostname;
  } catch {
    return null;
  }
  // Room for the record's own label in front.
  if (host.length > 240 || !host.includes(".")) return null;
  const labels = host.split(".");
  if (!labels.every((l) => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l))) return null;
  // A top-level domain is never a number: that is an IP address.
  return /^\d+$/.test(labels[labels.length - 1]!) ? null : host;
}

/** An email's domain, as `normalizeDomain` gives it. */
export function domainOf(email: string): string | null {
  const at = email.lastIndexOf("@");
  return at < 1 ? null : normalizeDomain(email.slice(at + 1));
}

export const recordName = (domain: string): string => `${DOMAIN_RECORD_PREFIX}.${domain}`;
export const recordValue = (token: string): string => `${DOMAIN_TOKEN_PREFIX}${token}`;

/** Whether the domain's TXT records hold the value; null when DNS did not answer. */
export async function hasTxtRecord(domain: string, value: string): Promise<boolean | null> {
  const url = new URL(DOH_URL);
  url.searchParams.set("name", recordName(domain));
  url.searchParams.set("type", "TXT");
  try {
    const res = await fetch(url.toString(), { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(LOOKUP_MS) });
    if (!res.ok) return null;
    const body = (await res.json()) as { Status?: unknown; Answer?: unknown };
    // 0 found, 3 no such name. Anything else is a failure to look, not an answer.
    if (body.Status === 3) return false;
    if (body.Status !== 0) return null;
    const answers = Array.isArray(body.Answer) ? (body.Answer as Array<{ type?: unknown; data?: unknown }>) : [];
    return answers.some((a) => a.type === 16 && typeof a.data === "string" && txtValue(a.data) === value);
  } catch {
    return null;
  }
}

/** A TXT record's text: DNS sends a long one in quoted pieces that belong together. */
function txtValue(data: string): string {
  const pieces = data.match(/"(?:[^"\\]|\\.)*"/g);
  return (pieces ? pieces.map((p) => p.slice(1, -1).replace(/\\(.)/g, "$1")).join("") : data).trim();
}

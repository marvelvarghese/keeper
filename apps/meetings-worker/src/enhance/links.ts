// The addresses a text names, whole: a link the model writes is kept only when
// it is one of them (KY-2). Part of one is another address: acme.co is not
// acme.com.

const ADDRESS_RE = /https?:\/\/[^\s<>"'`|]+/gi;
const AFTER_RE = /[.,;:!?*_~\]})]$/;

function whole(address: string): string | null {
  try {
    return new URL(address).href;
  } catch {
    return null;
  }
}

/** Whether an address is one the text names, however it is written there: bare, in Markdown, at the end of a sentence. */
export function addressesOf(text: string): (href: string) => boolean {
  const known = new Set<string>();
  const add = (one: string) => {
    const address = whole(one);
    if (address) known.add(address);
  };
  // The notes' Markdown escapes some of its marks (`https\://`).
  const plain = text.replace(/\\(?=[^A-Za-z0-9\s])/g, "");
  // Two in one piece: `[https://a](https://b)`.
  for (const found of [...plain.matchAll(ADDRESS_RE)].flatMap(([piece]) => piece.split(/(?=https?:\/\/)/i))) {
    // `[words](address), and`: up to its first closing bracket.
    add(found.split(/[\])}]/)[0]!);
    // One with brackets of its own, at the end of a sentence: without what may close it, a mark at a time.
    let one = found;
    add(one);
    while (AFTER_RE.test(one)) add((one = one.slice(0, -1)));
  }
  return (href) => {
    const address = whole(href);
    return address !== null && known.has(address);
  };
}

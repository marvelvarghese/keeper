import { initials } from "@/lib/room-sync";

/** The five grounds the design gives people, by their name: the same one each time. */
function groundOf(name: string): number {
  let sum = 0;
  for (const letter of name) sum = (sum * 31 + letter.codePointAt(0)!) % 9973;
  return sum % 5;
}

/** Somebody, as the first letters of their names in a circle (keeper-phones KZ-21). */
export function Letter({ name, size }: { name: string; size: number }) {
  return (
    <span className="letter" data-ground={groundOf(name)} style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }} aria-hidden>
      {initials(name)}
    </span>
  );
}

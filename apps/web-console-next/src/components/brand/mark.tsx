import * as React from "react";

/**
 * The Memorize mark: a rounded square with a bold M cut out of it, in the text
 * colour. The M is a hole, so the mark sits on any surface without a second
 * colour. The same drawing is the favicon and the web manifest icon
 * (`src/app/icon.svg`, kept in step by hand: it is one path).
 */
export const MARK_PATH =
  "M6.5 2h11A4.5 4.5 0 0 1 22 6.5v11a4.5 4.5 0 0 1-4.5 4.5h-11A4.5 4.5 0 0 1 2 17.5v-11A4.5 4.5 0 0 1 6.5 2Z" +
  "M6.8 17.5v-11h2.8l2.4 4.1 2.4-4.1h2.8v11h-2.6v-6.3L12 15.2l-2.6-4v6.3Z";

export function KeeperMark({
  size = 20,
  className,
  title,
}: {
  size?: number;
  className?: string;
  /** Read out when the mark stands alone; leave unset beside the name. */
  title?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      fillRule="evenodd"
      clipRule="evenodd"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <path d={MARK_PATH} />
    </svg>
  );
}

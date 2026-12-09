import * as React from "react";

/**
 * Keeper's mark: a rounded square with a bold K cut out of it, in the text
 * colour. The K is a hole, so the mark sits on any surface without a second
 * colour. The same drawing is the favicon and the web manifest icon
 * (`src/app/icon.svg`, kept in step by hand: it is one path).
 */
export const MARK_PATH =
  "M6.5 2h11A4.5 4.5 0 0 1 22 6.5v11a4.5 4.5 0 0 1-4.5 4.5h-11A4.5 4.5 0 0 1 2 17.5v-11A4.5 4.5 0 0 1 6.5 2Z" +
  "M7.6 6.5v11h2.8v-3.3l1.15-1.3 2.95 4.6h3.4l-4.4-6.6 4.1-4.4h-3.4l-3.8 4.3V6.5Z";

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

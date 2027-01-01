import { Ellipsis, EllipsisVertical } from "lucide-react";

/** "More", as each phone draws it: across on an iPhone, upright on Android (styles/phone.css). */
export function MoreGlyph() {
  return (
    <>
      <Ellipsis className="not-android h-[22px] w-[22px]" aria-hidden />
      <EllipsisVertical className="only-android h-[22px] w-[22px]" aria-hidden />
    </>
  );
}

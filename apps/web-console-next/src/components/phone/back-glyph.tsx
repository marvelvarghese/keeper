import { ArrowLeft, ChevronLeft } from "lucide-react";

/** The way back, as an iPhone and as an Android phone draw it. */
export function BackGlyph() {
  return (
    <>
      <ChevronLeft className="not-android h-6 w-6" aria-hidden />
      <ArrowLeft className="only-android h-[22px] w-[22px]" aria-hidden />
    </>
  );
}

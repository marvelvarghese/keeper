/** The two lines that open the side menu. */
export function MenuGlyph({ className = "h-[22px] w-[22px]" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" className={className} aria-hidden>
      <path d="M4 8.5h16M4 15.5h10" />
    </svg>
  );
}

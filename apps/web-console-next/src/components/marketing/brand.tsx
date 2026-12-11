import * as React from "react";
import Link from "next/link";
import "@fontsource-variable/familjen-grotesk";
import "@/styles/memorize.css";
import { KeeperMark } from "@/components/brand/mark";

/** The mark and the name, linking home. */
export function BrandLockup({ name, href = "/" }: { name: string; href?: string }) {
  return (
    <Link href={href} className="mz-brand" aria-label={`${name} home`}>
      <KeeperMark size={26} />
      <span>{name}</span>
    </Link>
  );
}

/**
 * The cover: ruled lines like a notebook page, crossed by three marker
 * strokes. Purely decorative.
 */
export function CoverArt({ seed = 0 }: { seed?: number }) {
  const rules = Array.from({ length: 14 }, (_, i) => 18 + i * 22);
  return (
    <svg viewBox="0 0 800 300" preserveAspectRatio="xMidYMid slice" aria-hidden focusable="false">
      {rules.map((y) => (
        <line key={y} x1="0" x2="800" y1={y} y2={y} stroke="rgba(255,255,255,0.09)" strokeWidth="1" />
      ))}
      <line x1="96" x2="96" y1="0" y2="300" stroke="rgba(255,255,255,0.14)" strokeWidth="1" />
      <g fill="none" strokeLinecap="round">
        <path
          d={seed % 2 ? "M430 70 C520 58 640 66 760 54" : "M470 86 C560 72 660 80 790 66"}
          stroke="#f7e15a"
          strokeOpacity="0.9"
          strokeWidth="26"
        />
        <path d="M150 196 C260 186 360 194 470 182" stroke="#f7e15a" strokeOpacity="0.55" strokeWidth="20" />
        <path d="M560 236 C620 230 690 236 760 228" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="14" />
      </g>
    </svg>
  );
}

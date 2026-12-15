#!/usr/bin/env node
// THE APP ICONS (keeper-offline KN-5, design §7).
//
//   pnpm --filter @saas/web-console-next icons
//
// Draws the mark (src/components/brand/mark.tsx: a rounded square with an M
// cut out of it) into the PNGs the web manifest and iOS ask for, in
// public/icons/. The PNGs are committed: the build and the deploy never run
// this (sharp is a devDependency for this script only). Run it again when the
// mark changes, and commit what it writes.
//
//   icon-192.png, icon-512.png   purpose "any": the rounded square in the
//                                mark's colour, the M in white, transparent
//                                corners (what a desktop dock or a launcher
//                                that keeps the shape shows)
//   maskable-512.png             purpose "maskable": the colour to every edge
//                                and the M inside the safe zone (the centre
//                                circle of 80% diameter), so a launcher can
//                                crop it to any shape
//   apple-touch-icon.png (180)   iOS fills transparency with black and rounds
//                                the corners itself: full bleed, like maskable

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(app, "public", "icons");

/** The mark's paths, in a 24×24 box (src/components/brand/mark.tsx, MARK_PATH). */
const SQUARE = "M6.5 2h11A4.5 4.5 0 0 1 22 6.5v11a4.5 4.5 0 0 1-4.5 4.5h-11A4.5 4.5 0 0 1 2 17.5v-11A4.5 4.5 0 0 1 6.5 2Z";
const M = "M6.8 17.5v-11h2.8l2.4 4.1 2.4-4.1h2.8v11h-2.6v-6.3L12 15.2l-2.6-4v6.3Z";
/** The mark's colour (src/app/icon.svg, light theme). */
const INK = "#37352f";

function anySvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="2 2 20 20"><path d="${SQUARE}" fill="${INK}"/><path d="${M}" fill="#ffffff"/></svg>`;
}

/** Full bleed; the M (about 46% of the side) sits well inside the 80% safe circle. */
function bleedSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="${INK}"/><path d="${M}" fill="#ffffff"/></svg>`;
}

export const ICONS = [
  { file: "icon-192.png", size: 192, svg: anySvg },
  { file: "icon-512.png", size: 512, svg: anySvg },
  { file: "maskable-512.png", size: 512, svg: bleedSvg },
  { file: "apple-touch-icon.png", size: 180, svg: bleedSvg },
];

async function main() {
  fs.mkdirSync(out, { recursive: true });
  for (const { file, size, svg } of ICONS) {
    const png = await sharp(Buffer.from(svg()), { density: (72 * size) / 20 })
      .resize(size, size)
      .png({ compressionLevel: 9 })
      .toBuffer();
    fs.writeFileSync(path.join(out, file), png);
    console.log(`✓ icons: ${file} ${size}×${size} (${png.length} bytes)`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

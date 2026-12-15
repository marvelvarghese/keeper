#!/usr/bin/env python3
"""Draw the desktop app's icons from the app's mark (keeper-offline KN-6).

The mark is apps/web-console-next/src/app/icon.svg: a rounded square with an
M cut out of it. This draws it (the square dark, the M white) with the
standard library only, so no image tool is needed:

    python3 apps/desktop/scripts/make-icons.py

writes src-tauri/icons/{32x32,128x128,128x128@2x,icon}.png and icon.ico, and
on macOS (iconutil) icon.icns. Run it again only if the mark changes; the
files are committed. (`tauri icon <1024px png>` would do the same job.)
"""

import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "src-tauri", "icons")

TILE = (0x37, 0x35, 0x2F)
MARK = (0xFF, 0xFF, 0xFF)
# The M of icon.svg, in its 24-unit view box.
M = [(6.8, 17.5), (6.8, 6.5), (9.6, 6.5), (12, 10.6), (14.4, 6.5), (17.2, 6.5), (17.2, 17.5),
     (14.6, 17.5), (14.6, 11.2), (12, 15.2), (9.4, 11.2), (9.4, 17.5)]


def in_rounded_square(x, y, lo=2.0, hi=22.0, r=4.5):
    cx = min(max(x, lo + r), hi - r)
    cy = min(max(y, lo + r), hi - r)
    return lo <= x <= hi and lo <= y <= hi and (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_polygon(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def render(size, ss=4):
    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            tile = mark = 0
            for sy in range(ss):
                for sx in range(ss):
                    x = (px + (sx + 0.5) / ss) * 24 / size
                    y = (py + (sy + 0.5) / ss) * 24 / size
                    if in_rounded_square(x, y):
                        if in_polygon(x, y, M):
                            mark += 1
                        else:
                            tile += 1
            n = ss * ss
            a = (tile + mark) / n
            if a == 0:
                row += bytes((0, 0, 0, 0))
                continue
            f = mark / (tile + mark)
            rgb = [round(TILE[k] * (1 - f) + MARK[k] * f) for k in range(3)]
            row += bytes(rgb + [round(a * 255)])
        rows.append(bytes(row))
    return rows


def png(rows):
    size = len(rows)
    raw = b"".join(b"\x00" + r for r in rows)

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def ico(pngs):
    header = struct.pack("<HHH", 0, 1, len(pngs))
    entries = b""
    offset = 6 + 16 * len(pngs)
    data = b""
    for size, blob in pngs:
        dim = 0 if size >= 256 else size
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
        data += blob
    return header + entries + data


def main():
    os.makedirs(OUT, exist_ok=True)
    cache = {}

    def get(size):
        if size not in cache:
            cache[size] = png(render(size))
        return cache[size]

    for name, size in [("32x32.png", 32), ("128x128.png", 128), ("128x128@2x.png", 256), ("icon.png", 512)]:
        with open(os.path.join(OUT, name), "wb") as f:
            f.write(get(size))
    with open(os.path.join(OUT, "icon.ico"), "wb") as f:
        f.write(ico([(s, get(s)) for s in (16, 32, 48, 256)]))
    if shutil.which("iconutil"):
        with tempfile.TemporaryDirectory() as tmp:
            iconset = os.path.join(tmp, "icon.iconset")
            os.makedirs(iconset)
            for base in (16, 32, 128, 256, 512):
                for scale in (1, 2):
                    suffix = "" if scale == 1 else "@2x"
                    with open(os.path.join(iconset, f"icon_{base}x{base}{suffix}.png"), "wb") as f:
                        f.write(get(base * scale))
            subprocess.run(["iconutil", "-c", "icns", iconset, "-o", os.path.join(OUT, "icon.icns")], check=True)
    else:
        print("iconutil not found (not macOS): icon.icns left as it is", file=sys.stderr)


if __name__ == "__main__":
    main()

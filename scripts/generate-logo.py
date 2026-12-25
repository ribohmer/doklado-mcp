#!/usr/bin/env python3
"""Generate a 512x512 RGBA PNG logo with a geometric invoice/document motif."""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

SIZE = 512


def chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def write_png(path: Path, pixels: list[tuple[int, int, int, int]]) -> None:
    raw = bytearray()
    for y in range(SIZE):
        raw.append(0)
        for x in range(SIZE):
            raw.extend(pixels[y * SIZE + x])
    ihdr = struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)


def blend(dst: tuple[int, int, int, int], src: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    sr, sg, sb, sa = src
    if sa == 0:
        return dst
    if sa == 255:
        return src
    dr, dg, db, da = dst
    a = sa / 255
    out_a = sa + da * (1 - a)
    if out_a == 0:
        return (0, 0, 0, 0)
    r = int((sr * sa + dr * da * (1 - a)) / out_a)
    g = int((sg * sa + dg * da * (1 - a)) / out_a)
    b = int((sb * sa + db * da * (1 - a)) / out_a)
    return (r, g, b, int(out_a))


def set_px(pixels: list[tuple[int, int, int, int]], x: int, y: int, color: tuple[int, int, int, int]) -> None:
    if 0 <= x < SIZE and 0 <= y < SIZE:
        i = y * SIZE + x
        pixels[i] = blend(pixels[i], color)


def fill_rect(pixels, x0, y0, x1, y1, color) -> None:
    for y in range(y0, y1):
        for x in range(x0, x1):
            set_px(pixels, x, y, color)


def fill_round_rect(pixels, x0, y0, x1, y1, radius, color) -> None:
    for y in range(y0, y1):
        for x in range(x0, x1):
            dx = 0
            dy = 0
            if x < x0 + radius:
                dx = x0 + radius - x
            elif x >= x1 - radius:
                dx = x - (x1 - radius - 1)
            if y < y0 + radius:
                dy = y0 + radius - y
            elif y >= y1 - radius:
                dy = y - (y1 - radius - 1)
            if dx and dy and dx * dx + dy * dy > radius * radius:
                continue
            set_px(pixels, x, y, color)


def fill_poly(pixels, points, color) -> None:
    ys = [p[1] for p in points]
    for y in range(min(ys), max(ys) + 1):
        xs = []
        for i, (x1, y1) in enumerate(points):
            x2, y2 = points[(i + 1) % len(points)]
            if (y1 <= y < y2) or (y2 <= y < y1):
                t = (y - y1) / (y2 - y1) if y2 != y1 else 0
                xs.append(int(x1 + t * (x2 - x1)))
        xs.sort()
        for i in range(0, len(xs) - 1, 2):
            for x in range(xs[i], xs[i + 1] + 1):
                set_px(pixels, x, y, color)


def main() -> None:
    pixels = [(0, 0, 0, 0)] * (SIZE * SIZE)
    navy = (18, 42, 74, 255)
    teal = (14, 148, 136, 255)
    paper = (248, 250, 252, 255)
    line = (148, 163, 184, 255)
    accent = (15, 118, 110, 255)
    fold = (203, 213, 225, 255)

    fill_round_rect(pixels, 96, 56, 416, 456, 36, navy)
    fill_round_rect(pixels, 118, 78, 394, 434, 24, paper)
    fill_poly(pixels, [(314, 78), (394, 78), (394, 158)], fold)
    fill_poly(pixels, [(314, 78), (314, 158), (394, 158)], (226, 232, 240, 255))
    fill_rect(pixels, 150, 188, 362, 200, teal)
    fill_rect(pixels, 150, 220, 330, 230, line)
    fill_rect(pixels, 150, 248, 346, 258, line)
    fill_rect(pixels, 150, 276, 310, 286, line)
    fill_rect(pixels, 150, 320, 250, 332, accent)
    fill_rect(pixels, 270, 320, 362, 332, teal)
    fill_round_rect(pixels, 150, 360, 250, 400, 10, teal)
    fill_rect(pixels, 168, 376, 232, 384, paper)

    out = Path(__file__).resolve().parents[1] / "assets" / "logo.png"
    out.parent.mkdir(parents=True, exist_ok=True)
    write_png(out, pixels)
    print(f"wrote {out} ({out.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

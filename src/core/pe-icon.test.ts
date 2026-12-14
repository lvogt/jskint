import { describe, expect, it } from "vitest";

import { decodeIconImage, exeIcon } from "./pe-icon.ts";

/** A 2×2 icon DIB: BITMAPINFOHEADER, palette, XOR rows and AND mask rows (bottom-up). */
function dib(
  bits: number,
  palette: number[][],
  xorRows: number[][],
  maskRows: number[][],
): Uint8Array {
  const header = new Uint8Array(40);
  const v = new DataView(header.buffer);
  v.setUint32(0, 40, true);
  v.setInt32(4, 2, true);
  v.setInt32(8, 4, true); // XOR + AND
  v.setUint16(12, 1, true);
  v.setUint16(14, bits, true);
  v.setUint32(32, palette.length, true);
  return Uint8Array.from([...header, ...palette.flat(), ...xorRows.flat(), ...maskRows.flat()]);
}

describe("decodeIconImage", () => {
  it("decodes a paletted icon with the AND mask as transparency", () => {
    const blue = [255, 0, 0, 0]; // BGRx
    const red = [0, 0, 255, 0];
    // 4 bpp rows padded to 4 bytes; bottom row first: [red, blue], top row: [blue, red]
    const image = decodeIconImage(
      dib(
        4,
        [blue, red],
        [
          [0x10, 0, 0, 0],
          [0x01, 0, 0, 0],
        ],
        [
          [0, 0, 0, 0],
          [0x40, 0, 0, 0],
        ],
      ),
    );
    expect(image).toEqual({
      kind: "rgba",
      width: 2,
      height: 2,
      // top row: blue, red (masked); bottom row: red, blue
      rgba: Uint8Array.from([0, 0, 255, 255, 255, 0, 0, 0, 255, 0, 0, 255, 0, 0, 255, 255]),
    });
  });

  it("uses a 32-bit icon's alpha, or its mask when it has no alpha", () => {
    const px = (a: number): number[] => [10, 20, 30, a];
    const alpha = decodeIconImage(
      dib(
        32,
        [],
        [
          [...px(128), ...px(0)],
          [...px(255), ...px(64)],
        ],
        [
          [0, 0, 0, 0],
          [0, 0, 0, 0],
        ],
      ),
    );
    expect(alpha?.kind === "rgba" && Array.from(alpha.rgba.filter((_, i) => i % 4 === 3))).toEqual([
      255, 64, 128, 0,
    ]);
    const noAlpha = decodeIconImage(
      dib(
        32,
        [],
        [
          [...px(0), ...px(0)],
          [...px(0), ...px(0)],
        ],
        [
          [0x80, 0, 0, 0],
          [0, 0, 0, 0],
        ],
      ),
    );
    expect(
      noAlpha?.kind === "rgba" && Array.from(noAlpha.rgba.filter((_, i) => i % 4 === 3)),
    ).toEqual([255, 255, 0, 255]);
  });

  it("passes PNG icons through and rejects what it cannot decode", () => {
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 1, 0, 0, 0, 1, 0,
    ]);
    expect(decodeIconImage(png)).toEqual({ kind: "png", width: 256, height: 256, png });
    expect(
      decodeIconImage(
        dib(
          16,
          [],
          [
            [0, 0, 0, 0],
            [0, 0, 0, 0],
          ],
          [
            [0, 0, 0, 0],
            [0, 0, 0, 0],
          ],
        ),
      ),
    ).toBeNull();
  });
});

describe("exeIcon", () => {
  it("returns null for files that are not programs", () => {
    expect(exeIcon(new Uint8Array(0))).toBeNull();
    expect(exeIcon(new Uint8Array(100))).toBeNull();
    const mz = new Uint8Array(200);
    mz.set([0x4d, 0x5a]);
    expect(exeIcon(mz)).toBeNull();
  });
});

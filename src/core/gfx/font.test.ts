import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { KFiles } from "../vfs/kfiles.ts";
import { MemFS } from "../vfs/memfs.ts";
import { checkFonts, FontsError, loadFonts } from "./font.ts";

/** One font whose 192 glyph entries all point at one glyph of 10 columns x 2 lines. */
function tinyFonts(): Uint8Array {
  const glyphAt = 2 + 4 + 6 + 4 * 192;
  const data = new Uint8Array(glyphAt + 4 + 2 * 2);
  const v = new DataView(data.buffer);
  v.setUint16(0, 1, true); // one font
  v.setUint32(2, 6, true); // font 0 at offset 6
  v.setUint16(6, 8, true); // cell height
  v.setUint16(8, 6, true); // ascent
  for (let c = 0; c < 192; c++) v.setUint32(12 + 4 * c, glyphAt, true);
  data.set([10, 1, 2, 11], glyphAt); // columns, top pad, lines, advance; then 2 bytes per line
  return data;
}

function damaged(edit: (v: DataView) => void, length?: number): Uint8Array {
  const data = tinyFonts().slice(0, length);
  edit(new DataView(data.buffer));
  return data;
}

describe("checkFonts", () => {
  it("accepts a complete file", () => {
    expect(checkFonts(tinyFonts())).toBeNull();
  });

  it("reports the first problem of a damaged file", () => {
    expect(checkFonts(new Uint8Array(1))).toBe("file too short");
    expect(
      checkFonts(
        damaged((v) => {
          v.setUint16(0, 0, true);
        }),
      ),
    ).toBe("no fonts");
    expect(
      checkFonts(
        damaged((v) => {
          v.setUint16(0, 60000, true);
        }),
      ),
    ).toMatch(/table .* truncated/);
    expect(
      checkFonts(
        damaged((v) => {
          v.setUint32(2, 0xffff, true);
        }),
      ),
    ).toMatch(/font 0 header/);
    expect(
      checkFonts(
        damaged((v) => {
          v.setUint32(12 + 4 * 5, 0xfffff, true);
        }),
      ),
    ).toMatch(/glyph 5 is outside/);
    expect(checkFonts(damaged(() => undefined, tinyFonts().length - 1))).toMatch(
      /glyph 0 pixel data is truncated/,
    );
  });

  const real = process.env["KINT_FONTS"] ?? "vendor/kint50/bin/fonts";
  it.skipIf(!existsSync(real))("accepts the real KINT fonts file", () => {
    expect(checkFonts(new Uint8Array(readFileSync(real)))).toBeNull();
  });
});

describe("loadFonts", () => {
  function files(fonts?: Uint8Array): KFiles {
    const install = new MemFS();
    install.mkdir("GAME");
    if (fonts) install.writeFile("GAME/fonts", fonts);
    return new KFiles({ install, userData: new MemFS(), game: "GAME" });
  }

  it("loads a valid file, returns null if it is missing and throws if it is damaged", () => {
    expect(loadFonts(files(tinyFonts()))?.numFonts).toBe(1);
    expect(loadFonts(files())).toBeNull();
    expect(() => loadFonts(files(tinyFonts().slice(0, 100)))).toThrow(FontsError);
  });
});

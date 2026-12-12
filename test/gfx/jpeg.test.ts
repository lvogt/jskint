// LoadJPEG wrapper against the original (djpeg.c's LoadJPEG with a stand-in decoder), and the
// JPEG cache. The stand-in "JPEG" format is described in reference/gfx-harness.c.
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { DIR_GAME, DIR_IMAGES, DIR_LOSSY } from "../../src/core/constants.ts";
import {
  type DecodedImage,
  JpegCache,
  type JpegDecoder,
  loadJPEG,
} from "../../src/core/gfx/jpeg.ts";
import { BitmapRegistry } from "../../src/core/gfx/registry.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { createRefGfx } from "../reference/ref-gfx.ts";

const r = createRefGfx();

/** The test format of the harness: WORD w, WORD h, RGB rows. */
function fakeJpeg(w: number, h: number, rgb: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + rgb.length);
  out.set([w & 255, w >> 8, h & 255, h >> 8]);
  out.set(rgb, 4);
  return out;
}

/** Decoder for the test format, mirroring the stand-in libjpeg of the harness. */
const fakeDecoder: JpegDecoder = {
  decode(bytes) {
    if (bytes.length < 4) return null;
    const width = (bytes[0] ?? 0) | ((bytes[1] ?? 0) << 8);
    const height = (bytes[2] ?? 0) | ((bytes[3] ?? 0) << 8);
    if (width === 0 || height === 0) return null;
    const data = bytes.subarray(4);
    if (data.length < width * height * 3) return null;
    return { width, height, channels: 3, data };
  },
};

function makeFiles(name: string, data: Uint8Array, folder = ""): KFiles {
  const install = new MemFS();
  const userData = new MemFS();
  install.mkdir("GAME");
  if (folder) install.mkdir(`GAME/${folder}`);
  install.writeFile(`GAME/${folder ? folder + "/" : ""}${name}`, data);
  return new KFiles({ install, userData, game: "GAME" });
}

const caseArb = fc.record({
  w: fc.integer({ min: 0, max: 40 }),
  h: fc.integer({ min: 0, max: 40 }),
  seed: fc.integer({ min: 0, max: 0xffffffff }),
  /** bytes cut off the end of the pixel data (a truncated file) */
  cut: fc.oneof(fc.constant(0), fc.constant(0), fc.integer({ min: 1, max: 60 })),
  dir: fc.constantFrom(DIR_GAME, DIR_IMAGES),
});

describe.skipIf(!r)("LoadJPEG vs. reference", () => {
  if (!r) return;

  it("copies the decoder output like the original", () => {
    let loaded = 0;
    fc.assert(
      fc.property(caseArb, (c) => {
        const rgb = new Uint8Array(c.w * c.h * 3);
        let s = c.seed;
        for (let i = 0; i < rgb.length; i++) {
          s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
          rgb[i] = s >>> 24;
        }
        const file = fakeJpeg(c.w, c.h, rgb.subarray(0, Math.max(0, rgb.length - c.cut)));
        r.reset();
        // folders other than the game folder get ".JPG" appended by Kopen (lossy flag)
        const name = c.dir === DIR_GAME ? "PIC.JPG" : "PIC";
        r.setInFile(file, name);
        const ref = r.readBitmap(r.x.loadJpeg(r.bytes(name), c.dir));
        const refDir = r.x.lastDir();
        const files = makeFiles("PIC.JPG", file, c.dir === DIR_GAME ? "" : "IMAGES");
        const ts = loadJPEG(files, fakeDecoder, name, c.dir);
        expect(refDir).toBe(c.dir | DIR_LOSSY);
        if (ref === null) {
          expect(ts).toBeNull();
          return;
        }
        loaded++;
        expect(ts).not.toBeNull();
        if (!ts) return;
        expect([ts.physW, ts.physH, ts.linelen, ts.orient, ts.logW, ts.logH]).toEqual([
          ref.physW,
          ref.physH,
          ref.linelen,
          ref.orient,
          ref.logW,
          ref.logH,
        ]);
        expect([ts.clipX1, ts.clipY1, ts.clipX2, ts.clipY2]).toEqual(ref.clip);
        expect(ts.and).toBeNull();
        expect(Array.from(ts.bits)).toEqual(Array.from(ref.bits));
      }),
      { numRuns: 300 },
    );
    expect(loaded).toBeGreaterThan(0);
  });
});

describe("loadJPEG", () => {
  it("stores RGB samples as B, G, R", () => {
    const files = makeFiles("A.JPG", fakeJpeg(2, 1, Uint8Array.from([1, 2, 3, 4, 5, 6])));
    const bm = loadJPEG(files, fakeDecoder, "A.JPG", DIR_GAME);
    expect(bm?.physW).toBe(2);
    expect(Array.from(bm?.bits ?? [])).toEqual([3, 2, 1, 6, 5, 4, 0, 0]);
  });

  it("accepts RGBA output and ignores alpha", () => {
    const decoder: JpegDecoder = {
      decode: () => ({ width: 1, height: 1, channels: 4, data: Uint8Array.from([9, 8, 7, 0]) }),
    };
    const files = makeFiles("A.JPG", new Uint8Array(1));
    const bm = loadJPEG(files, decoder, "A.JPG", DIR_GAME);
    expect(Array.from(bm?.bits ?? [])).toEqual([7, 8, 9, 0]);
  });

  it("fails for missing files, bad decoder output and decoder failure", () => {
    const files = makeFiles("A.JPG", fakeJpeg(1, 1, Uint8Array.from([1, 2, 3])));
    expect(loadJPEG(files, fakeDecoder, "B.JPG", DIR_GAME)).toBeNull();
    expect(loadJPEG(files, { decode: () => null }, "A.JPG", DIR_GAME)).toBeNull();
    const short: DecodedImage = { width: 2, height: 2, channels: 3, data: new Uint8Array(5) };
    expect(loadJPEG(files, { decode: () => short }, "A.JPG", DIR_GAME)).toBeNull();
    const huge: DecodedImage = { width: 70000, height: 1, channels: 3, data: new Uint8Array(9) };
    expect(loadJPEG(files, { decode: () => huge }, "A.JPG", DIR_GAME)).toBeNull();
  });

  it("does not append an extension and links the bitmap in the registry", () => {
    const files = makeFiles("A.JPG", fakeJpeg(1, 1, Uint8Array.from([1, 2, 3])));
    expect(loadJPEG(files, fakeDecoder, "A", DIR_GAME)).toBeNull();
    const reg = new BitmapRegistry();
    const bm = loadJPEG(files, fakeDecoder, "A.JPG", DIR_GAME, reg);
    expect(reg.list()).toEqual([bm]);
  });
});

describe("JpegCache", () => {
  const image: DecodedImage = {
    width: 1,
    height: 1,
    channels: 3,
    data: Uint8Array.from([1, 2, 3]),
  };

  it("answers from primed files by content", async () => {
    const cache = new JpegCache();
    const a = Uint8Array.from([0xff, 0xd8, 1, 2]);
    const b = Uint8Array.from([0xff, 0xd8, 1, 3]);
    expect(cache.decode(a)).toBeNull();
    await cache.prime(a, () => Promise.resolve(image));
    expect(cache.decode(Uint8Array.from(a))).toBe(image);
    expect(cache.decode(b)).toBeNull();
    expect(cache.has(a)).toBe(true);
    expect(cache.has(b)).toBe(false);
  });

  it("remembers undecodable files and does not decode twice", async () => {
    const cache = new JpegCache();
    const a = Uint8Array.from([1]);
    let calls = 0;
    const failing = (): Promise<DecodedImage | null> => {
      calls++;
      return Promise.reject(new Error("bad"));
    };
    await cache.prime(a, failing);
    await cache.prime(a, failing);
    expect(calls).toBe(1);
    expect(cache.has(a)).toBe(true);
    expect(cache.decode(a)).toBeNull();
    cache.clear();
    expect(cache.has(a)).toBe(false);
  });

  it("keeps files with the same hash apart and lets a later put replace an entry", () => {
    const cache = new JpegCache();
    // two different files with the same FNV-1a hash (0xb8fa7789)
    const a = Uint8Array.from([114, 197, 254, 121]);
    const b = Uint8Array.from([94, 108, 198, 112]);
    const other: DecodedImage = { ...image, data: Uint8Array.from([4, 5, 6]) };
    cache.put(a, image);
    expect(cache.has(b)).toBe(false);
    cache.put(b, other);
    expect(cache.decode(a)).toBe(image);
    expect(cache.decode(b)).toBe(other);
    cache.put(Uint8Array.from(a), null);
    expect(cache.has(a)).toBe(true);
    expect(cache.decode(a)).toBeNull();
    expect(cache.decode(b)).toBe(other);
  });
});

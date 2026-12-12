// Differential tests: LoadBMB, SaveBMB, CreateMaskBMB against the original C, plus unit tests
// of the file layer integration (folders, the ".BMP" retry).
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { DIR_GAME, DIR_IMAGES } from "../../src/core/constants.ts";
import { Bitmap } from "../../src/core/gfx/bitmap.ts";
import { createMaskBMB, loadBMB, saveBMB } from "../../src/core/gfx/bmp.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { prng } from "../cpu/differential.ts";
import { createRefGfx } from "../reference/ref-gfx.ts";
import { bitmapData, bmSpecArb, fuzz, FUZZ_RUNS, toBitmap, worldArb } from "./diff.ts";

const r = createRefGfx();

function makeFiles(files: Record<string, Uint8Array>): {
  files: KFiles;
  install: MemFS;
  userData: MemFS;
} {
  const install = new MemFS();
  const userData = new MemFS();
  install.mkdir("GAME");
  for (const [name, data] of Object.entries(files)) install.writeFile(`GAME/${name}`, data);
  return { files: new KFiles({ install, userData, game: "GAME" }), install, userData };
}

/** Parameters of a random .BMP file. */
interface BmpCase {
  w: number;
  h: number;
  bits: number; // biBitCount
  palette: number; // number of palette entries stored
  compression: number;
  sizeImage: "zero" | "exact" | "padded";
  sizeField: "exact" | "short" | "long";
  magic: boolean;
  trans: [number, number, number, number];
  seed: number;
  retry: boolean;
}

function buildBmp(c: BmpCase): Uint8Array {
  const rand = prng(c.seed);
  const colors = c.bits === 8 ? c.palette : 0;
  const rowBytes =
    4 * Math.trunc((c.w * (c.bits === 8 ? 1 : c.bits === 24 ? 3 : c.bits / 8) + 3) / 4);
  const dataSize = rowBytes * c.h;
  const offBits = 14 + 40 + 4 * colors;
  const out = new Uint8Array(offBits + dataSize);
  const v = new DataView(out.buffer);
  v.setUint16(0, c.magic ? 0x4d42 : 0x4d43, true);
  const fileSize = offBits + dataSize;
  v.setUint32(
    2,
    c.sizeField === "exact" ? fileSize : c.sizeField === "short" ? fileSize - 7 : fileSize + 7,
    true,
  );
  v.setUint32(10, offBits, true);
  v.setUint32(14, 40, true);
  v.setInt32(18, c.w, true);
  v.setInt32(22, c.h, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, c.bits, true);
  v.setUint32(30, c.compression, true);
  v.setUint32(
    34,
    c.sizeImage === "zero" ? 0 : c.sizeImage === "exact" ? dataSize : dataSize + 8 * c.h,
    true,
  );
  // a small set of values makes equal colours (transparency, 0x81 pixels) likely
  const vals = [0x00, 0x80, 0x81, 0xff, rand() & 0xff, rand() & 0xff];
  for (let i = 54; i < out.length; i++) out[i] = vals[rand() % vals.length] ?? 0;
  return out;
}

const bmpCaseArb: fc.Arbitrary<BmpCase> = fc.record({
  w: fc.integer({ min: 1, max: 30 }),
  h: fc.integer({ min: 1, max: 30 }),
  bits: fc.oneof(
    { arbitrary: fc.constant(24), weight: 4 },
    { arbitrary: fc.constant(8), weight: 4 },
    { arbitrary: fc.constantFrom(4, 1, 16, 32), weight: 1 },
  ),
  palette: fc.integer({ min: 0, max: 256 }),
  compression: fc.oneof({ arbitrary: fc.constant(0), weight: 12 }, fc.constant(1)),
  sizeImage: fc.constantFrom("zero", "exact", "padded"),
  sizeField: fc.oneof(
    { arbitrary: fc.constant("exact" as const), weight: 10 },
    fc.constantFrom("short" as const, "long" as const),
  ),
  magic: fc.oneof({ arbitrary: fc.constant(true), weight: 15 }, fc.constant(false)),
  trans: fc.tuple(
    fc.integer({ min: -1, max: 31 }),
    fc.integer({ min: -1, max: 31 }),
    fc.integer({ min: -1, max: 31 }),
    fc.integer({ min: -1, max: 31 }),
  ),
  seed: fc.integer({ min: 0, max: 0xffffffff }),
  retry: fc.boolean(),
});

describe.skipIf(!r)("BMP files and masks vs. reference", () => {
  if (!r) return;

  it("LoadBMB", () => {
    let loaded = 0;
    let failed = 0;
    const property = fc.property(bmpCaseArb, (c) => {
      const data = buildBmp(c);
      const name = c.retry ? "PIC" : "PIC.BMP";
      const { files } = makeFiles({ "PIC.BMP": data });
      r.reset();
      r.setInFile(data, "PIC.BMP");
      const [t1, t2, t3, t4] = c.trans;
      let ref;
      try {
        ref = r.readBitmap(r.x.load(r.bytes(name), t1, t2, t3, t4, DIR_GAME));
      } catch (e) {
        if (e instanceof WebAssembly.RuntimeError) {
          r.recover();
          return;
        }
        throw e;
      }
      const ts = loadBMB(files, name, t1, t2, t3, t4, DIR_GAME);
      if (ref === null) {
        expect(ts).toBeNull();
        failed++;
        return;
      }
      expect(ts).not.toBeNull();
      if (!ts) return;
      loaded++;
      expect([ts.physW, ts.physH, ts.linelen, ts.orient, ts.logW, ts.logH]).toEqual([
        ref.physW,
        ref.physH,
        ref.linelen,
        ref.orient,
        ref.logW,
        ref.logH,
      ]);
      expect([ts.clipX1, ts.clipY1, ts.clipX2, ts.clipY2]).toEqual(ref.clip);
      expect(Array.from(ts.bits)).toEqual(Array.from(ref.bits));
      expect(ts.and === null ? null : Array.from(ts.and)).toEqual(
        ref.and === null ? null : Array.from(ref.and),
      );
    });
    fc.assert(property, { numRuns: FUZZ_RUNS * 5 });
    if (process.env["FUZZ_STATS"]) console.log(`LoadBMB: ${loaded} loaded, ${failed} rejected`);
    expect(loaded).toBeGreaterThan(0);
  });

  it("SaveBMB", () => {
    const property = fc.property(bmSpecArb(), (spec) => {
      const data = bitmapData(spec);
      r.reset();
      const { files, userData } = makeFiles({});
      expect(saveBMB(files, toBitmap(data), "OUT.BMP", DIR_GAME)).toBe(true);
      const ts = userData.readFile("GAME/OUT.BMP");
      expect(r.x.save(r.createBitmap(data), r.bytes("OUT.BMP"), DIR_GAME)).toBe(1);
      expect(Array.from(ts ?? [])).toEqual(Array.from(r.outFile()));
    });
    fc.assert(property, { numRuns: FUZZ_RUNS });
  });

  it("CreateMaskBMB", () => {
    const channel = fc.constantFrom(0x00, 0x80, 0x81, 0xff, 0x12);
    const color = fc
      .tuple(channel, channel, channel, fc.constantFrom(0, 0xff))
      .map(([a, b, c, d]) => ((d << 24) | (c << 16) | (b << 8) | a) >>> 0);
    fuzz(
      r,
      "CreateMaskBMB",
      worldArb(fc.array(bmSpecArb({ maxDim: 30 }), { minLength: 1, maxLength: 1 }), {
        alpha: false,
      }),
      () => fc.tuple(color, color),
      ([a, b]) => ({
        ts: (s) => {
          createMaskBMB(s.ts(0) ?? new Bitmap(1, 1), a, b);
        },
        ref: (s) => {
          r.x.createMask(s.ref(0), a, b);
        },
      }),
    );
  });
});

describe("LoadBMB file layer", () => {
  const bmp = (): Uint8Array =>
    buildBmp({
      w: 3,
      h: 2,
      bits: 24,
      palette: 0,
      compression: 0,
      sizeImage: "exact",
      sizeField: "exact",
      magic: true,
      trans: [0, 0, -1, -1],
      seed: 5,
      retry: false,
    });

  it("appends .BMP in DIR_GAME only", () => {
    const { files } = makeFiles({ "PIC.BMP": bmp() });
    expect(loadBMB(files, "PIC", -1, -1, -1, -1, DIR_GAME)).not.toBeNull();
    expect(loadBMB(files, "pic.bmp", -1, -1, -1, -1, DIR_GAME)).not.toBeNull();
    expect(loadBMB(files, "NOPE", -1, -1, -1, -1, DIR_GAME)).toBeNull();
  });

  it("reads named folders and rejects other files", () => {
    const { files, install } = makeFiles({ "NOTBMP.BMP": Uint8Array.of(1, 2, 3) });
    install.writeFile("GAME/IMAGES/PIC.BMP", bmp());
    expect(loadBMB(files, "PIC", -1, -1, -1, -1, DIR_IMAGES)?.physW).toBe(3);
    expect(loadBMB(files, "NOTBMP", -1, -1, -1, -1, DIR_GAME)).toBeNull();
  });

  it("round-trips through SaveBMB", () => {
    const { files } = makeFiles({});
    const bm = new Bitmap(5, 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 15; x++) bm.bits[y * bm.linelen + x] = (y * 50 + x * 7) & 0xff;
    }
    expect(saveBMB(files, bm, "RT.BMP", DIR_GAME)).toBe(true);
    const back = loadBMB(files, "RT.BMP", -1, -1, -1, -1, DIR_GAME);
    expect(back).not.toBeNull();
    for (let y = 0; y < 4; y++) {
      const row = (b: Uint8Array | undefined): number[] =>
        Array.from(b?.subarray(y * bm.linelen, y * bm.linelen + 15) ?? []);
      expect(row(back?.bits)).toEqual(row(bm.bits));
    }
  });
});

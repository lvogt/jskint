// CreateBMB against the original (fields, linelen) and the bitmap list / handle table.
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Bitmap, createBitmap } from "../../src/core/gfx/bitmap.ts";
import { Gfx, GfxError } from "../../src/core/gfx/gfx.ts";
import { BitmapRegistry } from "../../src/core/gfx/registry.ts";
import { createRefGfx } from "../reference/ref-gfx.ts";

function must<T>(v: T | null | undefined): T {
  if (v === null || v === undefined) throw new Error("unexpected null");
  return v;
}

const r = createRefGfx();

describe.skipIf(!r)("CreateBMB vs. reference", () => {
  if (!r) return;
  it("sets the same fields", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 0x10000 + 300 }).map((n) => (n < 600 ? n : n & 0xff)),
        fc.integer({ min: 0, max: 0x10000 + 300 }).map((n) => (n < 600 ? n : n & 0xff)),
        fc.boolean(),
        (w, h, sys) => {
          r.reset();
          const ref = r.readBitmap(r.x.create(w, h));
          const ts = new BitmapRegistry().create(w, h, sys);
          expect(ref).not.toBeNull();
          expect(ts).not.toBeNull();
          if (!ref || !ts) return;
          expect([ts.physW, ts.physH, ts.linelen, ts.orient, ts.logW, ts.logH]).toEqual([
            ref.physW,
            ref.physH,
            ref.linelen,
            ref.orient,
            ref.logW,
            ref.logH,
          ]);
          expect([ts.clipX1, ts.clipY1, ts.clipX2, ts.clipY2]).toEqual(ref.clip);
          expect(ts.bits.length).toBe(ref.linelen * ref.physH);
          expect(ts.and).toBeNull();
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("createBitmap", () => {
  it("fails where linelen would not fit a WORD", () => {
    expect(createBitmap(21844, 1)?.linelen).toBe(65532);
    expect(createBitmap(21845, 1)).toBeNull();
    expect(createBitmap(0x10000 + 3, 2)?.physW).toBe(3); // WORD arguments
  });
});

describe("BitmapRegistry", () => {
  it("hands out nonzero handles and lists newest first", () => {
    const reg = new BitmapRegistry();
    const a = reg.createHandle(4, 4);
    const b = must(reg.create(5, 5, true));
    const c = reg.createHandle(6, 6);
    expect([a, c].every((h) => h > 0)).toBe(true);
    expect(a).not.toBe(c);
    expect(reg.list().map((bm) => bm.physW)).toEqual([6, 5, 4]);
    expect(reg.isSystem(b)).toBe(true);
    expect(reg.isSystem(must(reg.get(a)))).toBe(false);
  });

  it("gives system bitmaps no handle, so K code cannot reach them", () => {
    const reg = new BitmapRegistry();
    const sys = must(reg.create(2, 2, true));
    expect(reg.handle(sys)).toBe(0);
    expect(reg.add(sys)).toBe(0); // already linked: stays a system bitmap
    const h = reg.createHandle(1, 1);
    for (let i = -2; i <= h + 2; i++) expect(reg.get(i)).not.toBe(sys);
    expect(reg.size).toBe(2);
    expect(reg.delete(sys)).toBe(true);
    expect(reg.isSystem(sys)).toBe(false);
  });

  it("unlinks on delete and keeps deleted handles invalid", () => {
    const reg = new BitmapRegistry();
    const a = reg.createHandle(1, 1);
    const b = reg.createHandle(2, 2);
    const c = reg.createHandle(3, 3);
    expect(reg.deleteHandle(b)).toBe(true);
    expect(reg.list().map((bm) => bm.physW)).toEqual([3, 1]);
    expect(reg.get(b)).toBeUndefined();
    expect(reg.deleteHandle(b)).toBe(false);
    const d = reg.createHandle(4, 4);
    expect(d).not.toBe(b);
    expect(reg.deleteHandle(c)).toBe(true); // first in the list
    expect(reg.deleteHandle(a)).toBe(true); // last
    expect(reg.list().map((bm) => bm.physW)).toEqual([4]);
    expect(reg.size).toBe(1);
    expect(reg.delete(new Bitmap(1, 1))).toBe(false); // never linked
  });

  it("skips 0 and live handles when the counter wraps around", () => {
    const reg = new BitmapRegistry();
    const low = [reg.createHandle(1, 1), reg.createHandle(1, 1)];
    expect(low).toEqual([1, 2]);
    // 2^32 - 3 allocations later:
    (reg as unknown as { nextHandle: number }).nextHandle = 0xffffffff;
    expect(reg.createHandle(1, 1)).toBe(0xffffffff);
    expect(reg.createHandle(1, 1)).toBe(3); // not 0, 1 or 2
  });

  it("treats 0 as the screen and as failure, and reads handles as DWORDs", () => {
    const reg = new BitmapRegistry();
    expect(reg.get(0)).toBeNull();
    expect(reg.get(0x100000000)).toBeNull();
    expect(reg.get(12345)).toBeUndefined();
    expect(reg.deleteHandle(0)).toBe(false);
    expect(reg.delete(null)).toBe(false);
    expect(reg.createHandle(30000, 1)).toBe(0); // linelen does not fit a WORD
    const h = reg.createHandle(1, 65535);
    expect(h).not.toBe(0);
    expect(reg.get(h + 0x100000000)).toBe(reg.get(h));
    expect(reg.size).toBe(1);
  });

  it("adds bitmaps made elsewhere once", () => {
    const reg = new BitmapRegistry();
    const bm = new Bitmap(2, 2);
    const h = reg.add(bm);
    expect(reg.add(bm)).toBe(h);
    expect(reg.handle(bm)).toBe(h);
    expect(reg.handle(new Bitmap(1, 1))).toBe(0);
    expect(reg.get(h)).toBe(bm);
    reg.deleteAll();
    expect(reg.size).toBe(0);
    expect(reg.get(h)).toBeUndefined();
  });
});

describe("Gfx screen bitmap", () => {
  it("creates the screen as a system bitmap and replaces it", () => {
    const g = new Gfx();
    const s1 = g.createScreen(10, 8);
    expect(s1).toBe(g.kBuf);
    expect(g.bitmaps.isSystem(must(s1))).toBe(true);
    const s2 = g.createScreen(20, 8);
    expect(g.bitmaps.list()).toEqual([s2]);
    g.deleteBitmap(s2);
    expect(g.kBuf).toBeNull();
    expect(g.bitmaps.size).toBe(0);
    g.createScreen(1, 1);
    g.deleteAllBitmaps();
    expect(g.kBuf).toBeNull();
    expect(g.bitmaps.size).toBe(0);
  });

  it("sets the logical size without touching the clip rectangle", () => {
    const s = must(new Gfx().createScreen(30, 20, 0x10000 + 12, 9));
    expect([s.physW, s.physH, s.logW, s.logH]).toEqual([30, 20, 12, 9]);
    expect([s.clipX1, s.clipY1, s.clipX2, s.clipY2]).toEqual([0, 0, 30, 20]);
  });

  it("sizes the screen like InitScreen", () => {
    const g = new Gfx();
    expect(() => g.initScreen(1920, 1080, -1, -1)).toThrow(GfxError);
    const s1 = must(g.initScreen(1920, 1080, 0, 0)); // start-up
    expect([s1.physW, s1.physH, s1.logW, s1.logH]).toEqual([3072, 2048, 0, 0]);
    s1.logW = 800;
    s1.logH = 600;
    const s2 = must(g.initScreen(1920, 1080, -1, -1)); // keeps the logical size
    expect(g.kBuf).toBe(s2);
    expect([s2.physW, s2.physH, s2.logW, s2.logH]).toEqual([3072, 2048, 800, 600]);
    const s3 = must(g.initScreen(3840, 1000, 1024, 2100)); // display or request beyond 3072 x 2048
    expect([s3.physW, s3.physH, s3.logW, s3.logH]).toEqual([3840, 2100, 1024, 2100]);
    expect([s3.clipX2, s3.clipY2]).toEqual([3840, 2100]);
    expect(g.bitmaps.list()).toEqual([s3]);
  });
});

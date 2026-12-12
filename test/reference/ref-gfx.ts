// Loader for the reference graphics module (the original KINT graphics functions of pmach.c
// compiled to WebAssembly by `pnpm build:reference`, see reference/gfx-harness.c). Everything
// returns undefined when the build is missing, so tests depending on it can be skipped.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { missingReference } from "./require.ts";

const wasmPath = fileURLToPath(new URL("../../reference/build/gfx-ref.wasm", import.meta.url));

interface GfxExports {
  memory: WebAssembly.Memory;
  __stack_pointer: WebAssembly.Global;
  alloc(n: number): number;
  reset(): void;
  create(w: number, h: number): number;
  setState(
    screen: number,
    alphaD: number,
    lineStyle: number,
    textColor: number,
    backColor: number,
    font: number,
  ): void;
  getLineStyle(): number;
  invalCount(): number;
  invalLog(): number;
  sysMessages(): number;
  fontBuf(): number;
  fontBufSize(): number;
  initFonts(): void;
  inFile(): number;
  inFileSize(): number;
  setInFile(len: number, name: number): void;
  outFile(): number;
  outLen(): number;
  textOut(): number;
  load(name: number, tx1: number, ty1: number, tx2: number, ty2: number, dir: number): number;
  loadJpeg(name: number, dir: number): number;
  lastDir(): number;
  save(bm: number, name: number, dir: number): number;
  createMask(bm: number, t1: number, t2: number): void;
  point(bm: number, x: number, y: number, clr: number): void;
  line(bm: number, x1: number, y1: number, x2: number, y2: number, clr: number): void;
  rect(
    bm: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    fill: number,
    edge: number,
  ): void;
  oval(
    bm: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    fill: number,
    edge: number,
  ): void;
  gradient(bm: number, xo: number, yo: number, wo: number, ho: number, hue: number): void;
  blt(...args: number[]): void;
  stretch(...args: number[]): void;
  compress(...args: number[]): void;
  gray(
    bm: number,
    x: number,
    y: number,
    w: number,
    h: number,
    light: number,
    contrast: number,
  ): void;
  colorize(...args: number[]): void;
  textSize(str: number): void;
  text(bm: number, x: number, y: number, str: number): void;
  fitFont(text: number, w: number, h: number, flags: number): number;
}

/** Byte offsets of the fields of the wasm32 BMB struct. */
const F = {
  pBits: 0,
  pAND: 4,
  linelen: 8,
  orient: 10,
  physW: 12,
  physH: 14,
  logW: 16,
  logH: 18,
  clipX1: 20,
  clipX2: 24,
  clipY1: 28,
  clipY2: 32,
} as const;

/** A bitmap as plain data (both sides are built from this). */
export interface BitmapData {
  physW: number;
  physH: number;
  linelen: number;
  orient: number;
  logW: number;
  logH: number;
  clip: [number, number, number, number]; // x1, y1, x2, y2
  bits: Uint8Array;
  and: Uint8Array | null;
}

export class RefGfx {
  x!: GfxExports;
  mem!: Uint8Array;
  dv!: DataView;
  /** Initial C stack pointer; a trap leaves the stack pointer wherever it was. */
  private stackPointer = 0;

  private readonly module: WebAssembly.Module;

  constructor(module: WebAssembly.Module) {
    this.module = module;
    this.recover();
  }

  /**
   * A fresh instance. The original runs off the bitmap in a few degenerate cases (and may
   * corrupt its own memory before it traps), so the tests start over after every trap.
   */
  recover(): void {
    const instance = new WebAssembly.Instance(this.module, {});
    this.x = instance.exports as unknown as GfxExports;
    this.mem = new Uint8Array(this.x.memory.buffer);
    this.dv = new DataView(this.x.memory.buffer);
    this.stackPointer = this.x.__stack_pointer.value as number;
  }

  /** Clears the arena (all bitmaps, strings, files) and the invalidation log. */
  reset(): void {
    this.x.__stack_pointer.value = this.stackPointer;
    this.x.reset();
  }

  /** A NUL-terminated copy of `bytes` in wasm memory. */
  bytes(bytes: Uint8Array | string): number {
    const b = typeof bytes === "string" ? Uint8Array.from(bytes, (c) => c.charCodeAt(0)) : bytes;
    const p = this.x.alloc(b.length + 1);
    this.mem.set(b, p);
    return p;
  }

  /** CreateBMB() plus the given contents and fields. Returns the PBMB. */
  createBitmap(bm: BitmapData): number {
    const h = this.x.create(bm.physW, bm.physH);
    const bits = this.dv.getUint32(h + F.pBits, true);
    this.mem.set(bm.bits, bits);
    if (bm.and) {
      const and = this.x.alloc(bm.and.length);
      this.mem.set(bm.and, and);
      this.dv.setUint32(h + F.pAND, and, true);
    }
    this.dv.setUint16(h + F.orient, bm.orient, true);
    this.dv.setUint16(h + F.logW, bm.logW, true);
    this.dv.setUint16(h + F.logH, bm.logH, true);
    this.dv.setInt32(h + F.clipX1, bm.clip[0], true);
    this.dv.setInt32(h + F.clipY1, bm.clip[1], true);
    this.dv.setInt32(h + F.clipX2, bm.clip[2], true);
    this.dv.setInt32(h + F.clipY2, bm.clip[3], true);
    return h;
  }

  /** Reads a bitmap (null for a NULL handle) back into plain data. */
  readBitmap(h: number): BitmapData | null {
    if (h === 0) return null;
    const dv = this.dv;
    const physW = dv.getUint16(h + F.physW, true);
    const physH = dv.getUint16(h + F.physH, true);
    const linelen = dv.getUint16(h + F.linelen, true);
    const bits = dv.getUint32(h + F.pBits, true);
    const and = dv.getUint32(h + F.pAND, true);
    return {
      physW,
      physH,
      linelen,
      orient: dv.getUint16(h + F.orient, true),
      logW: dv.getUint16(h + F.logW, true),
      logH: dv.getUint16(h + F.logH, true),
      clip: [
        dv.getInt32(h + F.clipX1, true),
        dv.getInt32(h + F.clipY1, true),
        dv.getInt32(h + F.clipX2, true),
        dv.getInt32(h + F.clipY2, true),
      ],
      bits: this.mem.slice(bits, bits + linelen * physH),
      and: and ? this.mem.slice(and, and + physW * physH) : null,
    };
  }

  setState(
    screen: number,
    alphaD: number,
    lineStyle: number,
    textColor: number,
    backColor: number,
    font: number,
  ): void {
    this.x.setState(screen, alphaD, lineStyle >>> 0, textColor >>> 0, backColor >>> 0, font);
  }

  /** The (x1, y1, x2, y2) rectangles passed to InvalidateScreen() since reset(). */
  invalidations(): number[][] {
    const n = Math.min(this.x.invalCount(), 256);
    const p = this.x.invalLog();
    const out: number[][] = [];
    for (let i = 0; i < n; i++) {
      out.push([0, 1, 2, 3].map((k) => this.dv.getInt32(p + 16 * i + 4 * k, true)));
    }
    return out;
  }

  loadFonts(data: Uint8Array): void {
    if (data.length > this.x.fontBufSize()) throw new Error("font data too large");
    this.mem.set(data, this.x.fontBuf());
    this.x.initFonts();
  }

  setInFile(data: Uint8Array, name: string): void {
    if (data.length > this.x.inFileSize()) throw new Error("file too large");
    this.mem.set(data, this.x.inFile());
    this.x.setInFile(data.length, this.bytes(name));
  }

  outFile(): Uint8Array {
    const p = this.x.outFile();
    return this.mem.slice(p, p + this.x.outLen());
  }

  textSize(str: Uint8Array): { w: number; h: number; a: number } {
    this.x.textSize(this.bytes(str));
    const p = this.x.textOut();
    return {
      w: this.dv.getUint16(p, true),
      h: this.dv.getUint16(p + 2, true),
      a: this.dv.getUint16(p + 4, true),
    };
  }
}

let module: WebAssembly.Module | undefined;

export function gfxReferenceAvailable(): boolean {
  return existsSync(wasmPath);
}

/** A fresh reference graphics instance, or undefined if the reference is not built. */
export function createRefGfx(): RefGfx | undefined {
  if (!gfxReferenceAvailable()) {
    missingReference("reference/build/gfx-ref.wasm");
    return;
  }
  module ??= new WebAssembly.Module(readFileSync(wasmPath));
  return new RefGfx(module);
}

/**
 * The KINT `fonts` file: KINT_FONTS, or vendor/kint50/bin/fonts of this checkout (or of the
 * main checkout, via KINT_VENDOR).
 */
export function realFontsPath(): string | undefined {
  const candidates = [
    process.env["KINT_FONTS"],
    process.env["KINT_VENDOR"] ? `${process.env["KINT_VENDOR"]}/bin/fonts` : undefined,
    fileURLToPath(new URL("../../vendor/kint50/bin/fonts", import.meta.url)),
  ];
  return candidates.find((p): p is string => p !== undefined && existsSync(p));
}

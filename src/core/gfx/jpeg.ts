// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

// LoadJPEG (djpeg.c): the KINT-specific wrapper around the IJG libjpeg 6b decoder. The decoder
// itself is not ported; it is injected as a `JpegDecoder` (see README, "JPEG").
import { DIR_LOSSY, O_RDBIN, SEEK_END, SEEK_SET } from "../constants.ts";
import type { KFiles } from "../vfs/kfiles.ts";
import { type Bitmap, createBitmap } from "./bitmap.ts";
import type { BitmapRegistry } from "./registry.ts";

/** A decoded image: 8 bit samples, rows top to bottom, no row padding. */
export interface DecodedImage {
  width: number;
  height: number;
  /** R, G, B (channels = 3) or R, G, B, A (channels = 4; alpha is ignored) per pixel. */
  data: Uint8Array;
  channels: 3 | 4;
}

/**
 * Decodes a complete JPEG file (like djpeg.c with libjpeg's defaults: JCS_RGB output, ISLOW
 * DCT, fancy upsampling). Synchronous, as the C decoder is; returns null for anything it
 * cannot decode. Platforms whose native decoder is asynchronous use {@link JpegCache}.
 */
export interface JpegDecoder {
  decode(bytes: Uint8Array): DecodedImage | null;
}

/** Reads a whole file through KFiles (Kseek to the end for the size, then Kread). */
function readWholeFile(files: KFiles, fd: number): Uint8Array | null {
  const size = files.seek(fd, 0, SEEK_END);
  files.seek(fd, 0, SEEK_SET);
  if (size < 0) return null;
  const data = new Uint8Array(size);
  return files.read(fd, data) === size ? data : null;
}

/**
 * Port of LoadJPEG(jname, dir): opens `jname` in folder `dir | DIR_LOSSY` (KFiles appends the
 * default extension ".JPG" outside the game folder; there is no retry with an extension as
 * in LoadBMB), decodes it and returns a new bitmap without
 * mask, or null on any failure. The decoder's RGB samples are stored in the bitmap's
 * B, G, R order (the C loop reads the scanline as three bytes b, g, r and writes r, g, b).
 *
 * The C code decodes scanline by scanline and fails on a corrupt file even after the
 * bitmap exists; here the decoder has already succeeded or failed as a whole. A truncated
 * file that libjpeg would still decode (with a warning) is up to the decoder.
 *
 * With `registry` the bitmap is created through `CreateBMB` and linked there (use its
 * `add()` otherwise).
 */
export function loadJPEG(
  files: KFiles,
  decoder: JpegDecoder,
  jname: string,
  dir: number,
  registry?: BitmapRegistry,
): Bitmap | null {
  const fd = files.open(jname, O_RDBIN, (dir | DIR_LOSSY) & 0xff);
  if (fd === -1) return null;
  const bytes = readWholeFile(files, fd);
  files.close(fd);
  if (bytes === null) return null;

  const img = decoder.decode(bytes);
  if (img === null) return null;
  const { width, height, channels, data } = img;
  // CreateBMB((WORD)output_width, (WORD)output_height); JPEG allows at most 65535
  if (!(width > 0 && width <= 0xffff && height > 0 && height <= 0xffff)) return null;
  if (data.length < width * height * channels) return null;

  const bm = registry ? registry.create(width, height) : createBitmap(width, height);
  if (bm === null) return null;
  const { bits, linelen } = bm;
  for (let y = 0; y < height; y++) {
    let o = linelen * y;
    let i = y * width * channels;
    for (let x = 0; x < width; x++) {
      bits[o] = data[i + 2] ?? 0; // B
      bits[o + 1] = data[i + 1] ?? 0; // G
      bits[o + 2] = data[i] ?? 0; // R
      o += 3;
      i += channels;
    }
  }
  return bm;
}

/** FNV-1a over the whole file. */
function fingerprint(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
  return h >>> 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A synchronous {@link JpegDecoder} for platforms that can only decode asynchronously
 * (createImageBitmap, ImageDecoder): images are decoded ahead of time with `prime()` and
 * `decode()` just looks the file's bytes up. Files that were not primed fail to decode
 * (LoadJPEG returns NULL, as for a corrupt file). Entries are matched by content, so it does
 * not matter under which name or folder a game opens the file.
 */
export class JpegCache implements JpegDecoder {
  private readonly entries = new Map<number, { bytes: Uint8Array; image: DecodedImage | null }[]>();

  /** Stores the decoded image of a file (`null`: the file is known to be undecodable). */
  put(bytes: Uint8Array, image: DecodedImage | null): void {
    const key = fingerprint(bytes);
    const list = this.entries.get(key) ?? [];
    const found = list.find((e) => sameBytes(e.bytes, bytes));
    if (found) found.image = image;
    else list.push({ bytes, image });
    this.entries.set(key, list);
  }

  has(bytes: Uint8Array): boolean {
    return this.entries.get(fingerprint(bytes))?.some((e) => sameBytes(e.bytes, bytes)) ?? false;
  }

  /** Decodes `bytes` with the platform's async decoder (once) and stores the result. */
  async prime(
    bytes: Uint8Array,
    decode: (bytes: Uint8Array) => Promise<DecodedImage | null>,
  ): Promise<void> {
    if (this.has(bytes)) return;
    let image: DecodedImage | null = null;
    try {
      image = await decode(bytes);
    } catch {
      // undecodable, remembered as such
    }
    this.put(bytes, image);
  }

  decode(bytes: Uint8Array): DecodedImage | null {
    return (
      this.entries.get(fingerprint(bytes))?.find((e) => sameBytes(e.bytes, bytes))?.image ?? null
    );
  }

  clear(): void {
    this.entries.clear();
  }
}

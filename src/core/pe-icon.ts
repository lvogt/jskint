/**
 * The icon of a Windows program (a PE .exe), for showing games in the library: the
 * largest image of its first icon group, as PNG bytes (Vista-style icons) or decoded from
 * the DIB (1, 4, 8, 24 or 32 bits per pixel, with the AND mask as transparency).
 */

export type IconImage =
  | {
      readonly kind: "png";
      readonly width: number;
      readonly height: number;
      readonly png: Uint8Array;
    }
  | {
      readonly kind: "rgba";
      readonly width: number;
      readonly height: number;
      /** width × height × 4 bytes, top row first. */
      readonly rgba: Uint8Array;
    };

const RT_ICON = 3;
const RT_GROUP_ICON = 14;
const RESOURCE_DIRECTORY = 2;

/** The program's icon, or null if it has none (or the file is not a readable PE). */
export function exeIcon(exe: Uint8Array): IconImage | null {
  try {
    const pe = new PeResources(exe);
    const group = pe.first(RT_GROUP_ICON);
    if (!group) return null;
    const view = new DataView(group.buffer, group.byteOffset, group.byteLength);
    const count = view.getUint16(4, true);
    const candidates: { id: number; size: number; bits: number }[] = [];
    for (let i = 0; i < count; i++) {
      const at = 6 + i * 14;
      candidates.push({
        size: (view.getUint8(at) || 256) * (view.getUint8(at + 1) || 256),
        bits: view.getUint16(at + 6, true),
        id: view.getUint16(at + 12, true),
      });
    }
    candidates.sort((a, b) => b.size - a.size || b.bits - a.bits);
    for (const c of candidates) {
      const data = pe.find(RT_ICON, c.id);
      const image = data && decodeIconImage(data);
      if (image) return image;
    }
    return null;
  } catch (e) {
    if (e instanceof RangeError) return null; // truncated or corrupt
    throw e;
  }
}

/** One RT_ICON resource: a PNG or a DIB (BITMAPINFOHEADER, XOR image, AND mask). */
export function decodeIconImage(data: Uint8Array): IconImage | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length >= 24 && view.getUint32(0) === 0x89504e47) {
    return { kind: "png", width: view.getUint32(16), height: view.getUint32(20), png: data };
  }
  const headerSize = view.getUint32(0, true);
  const width = view.getInt32(4, true);
  const height = view.getInt32(8, true) / 2; // XOR image and AND mask
  const bits = view.getUint16(14, true);
  const compression = view.getUint32(16, true);
  if (width <= 0 || height <= 0 || width > 1024 || !Number.isInteger(height) || compression !== 0)
    return null;
  if (![1, 4, 8, 24, 32].includes(bits)) return null;

  const colors = bits <= 8 ? view.getUint32(32, true) || 1 << bits : 0;
  const palette = headerSize;
  const pixels = palette + colors * 4;
  const stride = ((width * bits + 31) >>> 5) * 4;
  const mask = pixels + stride * height;
  const maskStride = ((width + 31) >>> 5) * 4;
  if (mask + maskStride * height > data.length) return null;

  const rgba = new Uint8Array(width * height * 4);
  let alphaSeen = false;
  for (let y = 0; y < height; y++) {
    const row = pixels + (height - 1 - y) * stride; // bottom-up
    const maskRow = mask + (height - 1 - y) * maskStride;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let b: number, g: number, r: number;
      let a = 255;
      if (bits <= 8) {
        const bitPos = x * bits;
        const byte = data[row + (bitPos >>> 3)] ?? 0;
        const index = (byte >>> (8 - bits - (bitPos & 7))) & ((1 << bits) - 1);
        const p = palette + index * 4;
        [b, g, r] = [data[p] ?? 0, data[p + 1] ?? 0, data[p + 2] ?? 0];
      } else {
        const p = row + x * (bits / 8);
        [b, g, r] = [data[p] ?? 0, data[p + 1] ?? 0, data[p + 2] ?? 0];
        if (bits === 32) {
          a = data[p + 3] ?? 0;
          if (a !== 0) alphaSeen = true;
        }
      }
      const masked = ((data[maskRow + (x >>> 3)] ?? 0) >>> (7 - (x & 7))) & 1;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = bits === 32 ? a : masked ? 0 : 255;
    }
  }
  if (bits === 32 && !alphaSeen) {
    // an old-style 32-bit icon without alpha: the AND mask decides
    for (let y = 0; y < height; y++) {
      const maskRow = mask + (height - 1 - y) * maskStride;
      for (let x = 0; x < width; x++) {
        const masked = ((data[maskRow + (x >>> 3)] ?? 0) >>> (7 - (x & 7))) & 1;
        rgba[(y * width + x) * 4 + 3] = masked ? 0 : 255;
      }
    }
  }
  return { kind: "rgba", width, height, rgba };
}

/** The resource tree of a PE file (type → id → language → data). */
class PeResources {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly sections: { va: number; size: number; raw: number }[] = [];
  private readonly root: number;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const v = this.view;
    if (v.getUint16(0, true) !== 0x5a4d) throw new RangeError("not an MZ file");
    const pe = v.getUint32(0x3c, true);
    if (v.getUint32(pe, true) !== 0x4550) throw new RangeError("not a PE file");
    const sectionCount = v.getUint16(pe + 6, true);
    const optionalSize = v.getUint16(pe + 20, true);
    const optional = pe + 24;
    const magic = v.getUint16(optional, true);
    const directories = optional + (magic === 0x20b ? 112 : 96);
    const resourceRva = v.getUint32(directories + RESOURCE_DIRECTORY * 8, true);
    for (let i = 0; i < sectionCount; i++) {
      const s = optional + optionalSize + i * 40;
      this.sections.push({
        size: Math.max(v.getUint32(s + 8, true), v.getUint32(s + 16, true)),
        va: v.getUint32(s + 12, true),
        raw: v.getUint32(s + 20, true),
      });
    }
    this.root = resourceRva === 0 ? -1 : this.offset(resourceRva);
  }

  /** The data of the first resource of a type. */
  first(type: number): Uint8Array | null {
    const names = this.subdir(this.root, type);
    const first = names === null ? undefined : this.entries(names)[0];
    return first === undefined ? null : this.leaf(first.target);
  }

  /** The data of resource `id` of a type. */
  find(type: number, id: number): Uint8Array | null {
    const names = this.subdir(this.root, type);
    const entry = names === null ? undefined : this.entries(names).find((e) => e.id === id);
    return entry === undefined ? null : this.leaf(entry.target);
  }

  private offset(rva: number): number {
    for (const s of this.sections)
      if (rva >= s.va && rva < s.va + s.size) return rva - s.va + s.raw;
    throw new RangeError("RVA outside the sections");
  }

  private entries(dir: number): { id: number; target: number }[] {
    const v = this.view;
    const count = v.getUint16(dir + 12, true) + v.getUint16(dir + 14, true);
    const out: { id: number; target: number }[] = [];
    for (let i = 0; i < count; i++) {
      const at = dir + 16 + i * 8;
      out.push({ id: v.getUint32(at, true), target: v.getUint32(at + 4, true) });
    }
    return out;
  }

  /** The subdirectory (file offset) of entry `id` of a directory; null if missing or data. */
  private subdir(dir: number, id: number): number | null {
    if (dir < 0) return null;
    const entry = this.entries(dir).find((e) => e.id === id);
    if (!entry || (entry.target & 0x80000000) === 0) return null;
    return this.root + (entry.target & 0x7fffffff);
  }

  /** Follows subdirectories (first entry each) to a data entry; returns its bytes. */
  private leaf(target: number): Uint8Array | null {
    let at = target;
    for (let depth = 0; (at & 0x80000000) !== 0; depth++) {
      const first = this.entries(this.root + (at & 0x7fffffff))[0];
      if (!first || depth > 3) return null;
      at = first.target;
    }
    const entry = this.root + at;
    const start = this.offset(this.view.getUint32(entry, true));
    const size = this.view.getUint32(entry + 4, true);
    if (start + size > this.bytes.length) throw new RangeError("resource outside the file");
    return this.bytes.subarray(start, start + size);
  }
}

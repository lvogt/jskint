import { deflateRaw, inflateRaw, OutputLimitError } from "./compression.ts";
import { decodeUtf8, encodeUtf8 } from "./utf8.ts";

/**
 * Zip archives: a reader (central directory parser, stored and deflated entries, zip64,
 * CP437/UTF-8 names, extended timestamps) and a small writer for exports.
 */

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const EOCD_SIZE = 22;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const EXTRA_ZIP64 = 0x0001;
const EXTRA_TIMESTAMP = 0x5455;

export class ZipError extends Error {
  override name = "ZipError";
}

export interface ZipEntry {
  /** Path inside the archive, "/"-separated, without a trailing "/" for folders. */
  readonly name: string;
  readonly isDirectory: boolean;
  /** Compression method (0 = stored, 8 = deflated; others cannot be read). */
  readonly method: number;
  readonly encrypted: boolean;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly size: number;
  /** Last modification, Unix seconds (extended timestamp, else DOS time read as local time). */
  readonly mtime: number;
  readonly localHeaderOffset: number;
}

/** A zip archive held in memory. */
export class ZipArchive {
  readonly entries: readonly ZipEntry[];
  readonly #bytes: Uint8Array;
  readonly #view: DataView;

  private constructor(bytes: Uint8Array, view: DataView, entries: ZipEntry[]) {
    this.#bytes = bytes;
    this.#view = view;
    this.entries = entries;
  }

  /** Parses the central directory. Throws a ZipError if `bytes` is not a readable zip. */
  static open(bytes: Uint8Array): ZipArchive {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const entries = readCentralDirectory(bytes, view);
    return new ZipArchive(bytes, view, entries);
  }

  /**
   * Extracts an entry's contents, checking its size and CRC. Inflating stops as soon as the
   * output exceeds the size the central directory declares (a decompression bomb fails
   * early); `entries[].size` lets callers budget before reading.
   */
  async read(entry: ZipEntry): Promise<Uint8Array> {
    if (entry.isDirectory) {
      return new Uint8Array(0);
    }
    if (entry.encrypted) {
      throw new ZipError(`Encrypted entry: ${entry.name}`);
    }
    const offset = entry.localHeaderOffset;
    if (offset + 30 > this.#bytes.length || this.#view.getUint32(offset, true) !== SIG_LOCAL) {
      throw new ZipError(`Bad local header: ${entry.name}`);
    }
    const start =
      offset +
      30 +
      this.#view.getUint16(offset + 26, true) +
      this.#view.getUint16(offset + 28, true);
    const end = start + entry.compressedSize;
    if (end > this.#bytes.length) {
      throw new ZipError(`Truncated entry: ${entry.name}`);
    }
    const raw = this.#bytes.subarray(start, end);
    let data: Uint8Array;
    if (entry.method === METHOD_STORED) {
      data = raw.slice();
    } else if (entry.method === METHOD_DEFLATED) {
      try {
        data = await inflateRaw(raw, entry.size);
      } catch (e) {
        if (e instanceof OutputLimitError) {
          throw new ZipError(`Entry larger than declared: ${entry.name}`, { cause: e });
        }
        throw new ZipError(`Corrupt entry: ${entry.name}`, { cause: e });
      }
    } else {
      throw new ZipError(`Unsupported compression method ${entry.method}: ${entry.name}`);
    }
    if (data.length !== entry.size || crc32(data) !== entry.crc32) {
      throw new ZipError(`CRC mismatch: ${entry.name}`);
    }
    return data;
  }
}

function readCentralDirectory(bytes: Uint8Array, view: DataView): ZipEntry[] {
  const eocd = findEOCD(bytes, view);
  let count = view.getUint16(eocd + 10, true);
  let cdSize = view.getUint32(eocd + 12, true);
  let cdOffset = view.getUint32(eocd + 16, true);

  const locator = eocd - 20;
  if (locator >= 0 && view.getUint32(locator, true) === SIG_ZIP64_LOCATOR) {
    const z = safeNumber(view.getBigUint64(locator + 8, true));
    if (z + 56 > bytes.length || view.getUint32(z, true) !== SIG_ZIP64_EOCD) {
      throw new ZipError("Bad zip64 end of central directory");
    }
    count = safeNumber(view.getBigUint64(z + 32, true));
    cdSize = safeNumber(view.getBigUint64(z + 40, true));
    cdOffset = safeNumber(view.getBigUint64(z + 48, true));
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new ZipError("Truncated central directory");
  }

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== SIG_CENTRAL) {
      throw new ZipError("Bad central directory entry");
    }
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const dosTime = view.getUint16(p + 12, true);
    const dosDate = view.getUint16(p + 14, true);
    const crc = view.getUint32(p + 16, true);
    let compressedSize = view.getUint32(p + 20, true);
    let size = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const externalAttributes = view.getUint32(p + 38, true);
    let localHeaderOffset = view.getUint32(p + 42, true);
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLength);
    const extraStart = p + 46 + nameLength;
    p = extraStart + extraLength + commentLength;
    if (p > bytes.length) {
      throw new ZipError("Truncated central directory entry");
    }

    let mtime = dosToUnix(dosDate, dosTime);
    for (let e = extraStart; e + 4 <= extraStart + extraLength;) {
      const id = view.getUint16(e, true);
      const length = view.getUint16(e + 2, true);
      let q = e + 4;
      const fieldEnd = q + length;
      if (id === EXTRA_ZIP64) {
        if (size === 0xffffffff && q + 8 <= fieldEnd) {
          size = safeNumber(view.getBigUint64(q, true));
          q += 8;
        }
        if (compressedSize === 0xffffffff && q + 8 <= fieldEnd) {
          compressedSize = safeNumber(view.getBigUint64(q, true));
          q += 8;
        }
        if (localHeaderOffset === 0xffffffff && q + 8 <= fieldEnd) {
          localHeaderOffset = safeNumber(view.getBigUint64(q, true));
        }
      } else if (id === EXTRA_TIMESTAMP && length >= 5 && (view.getUint8(q) & 1) !== 0) {
        mtime = view.getInt32(q + 1, true);
      }
      e = fieldEnd;
    }

    const rawName = (flags & FLAG_UTF8) !== 0 ? decodeUtf8(nameBytes) : decodeCP437(nameBytes);
    const slashed = rawName.replaceAll("\\", "/");
    const isDirectory = slashed.endsWith("/") || (externalAttributes & 0x10) !== 0;
    entries.push({
      name: slashed.replace(/\/+$/, ""),
      isDirectory,
      method,
      encrypted: (flags & FLAG_ENCRYPTED) !== 0,
      crc32: crc,
      compressedSize,
      size,
      mtime,
      localHeaderOffset,
    });
  }
  return entries;
}

/**
 * The end of central directory record: the last signature whose comment fits in the file and
 * whose central directory lies before it, starting with a central header. (The archive
 * comment may itself contain an EOCD signature.)
 */
function findEOCD(bytes: Uint8Array, view: DataView): number {
  const last = bytes.length - EOCD_SIZE;
  const first = Math.max(0, last - 0xffff);
  for (let p = last; p >= first; p--) {
    if (
      view.getUint32(p, true) === SIG_EOCD &&
      p + EOCD_SIZE + view.getUint16(p + 20, true) <= bytes.length &&
      centralDirectoryFits(view, p)
    ) {
      return p;
    }
  }
  throw new ZipError("Not a zip file");
}

function centralDirectoryFits(view: DataView, eocd: number): boolean {
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return true; // zip64: checked when its record is read
  }
  if (cdOffset + cdSize > eocd) return false;
  return count === 0 || view.getUint32(cdOffset, true) === SIG_CENTRAL;
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ZipError("Zip64 value too large");
  }
  return Number(value);
}

/** Converts a DOS date/time (local time, 2-second resolution) to Unix seconds. */
export function dosToUnix(date: number, time: number): number {
  if (date === 0) {
    return 0;
  }
  const d = new Date(
    (date >> 9) + 1980,
    ((date >> 5) & 0x0f) - 1,
    date & 0x1f,
    time >> 11,
    (time >> 5) & 0x3f,
    (time & 0x1f) * 2,
  );
  return Math.floor(d.getTime() / 1000);
}

/** Converts Unix seconds to a DOS date/time pair (local time). */
export function unixToDos(seconds: number): { date: number; time: number } {
  const d = new Date(seconds * 1000);
  const year = d.getFullYear();
  if (year < 1980) {
    return { date: (1 << 5) | 1, time: 0 }; // 1980-01-01 00:00
  }
  return {
    date: ((Math.min(year, 2107) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
  };
}

/** Upper half of code page 437, the default encoding of zip entry names. */
const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

export function decodeCP437(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) {
    s += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH.charAt(b - 0x80);
  }
  return s;
}

let crcTable: Uint32Array | undefined;

export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[n] = c >>> 0;
    }
  }
  const table = crcTable;
  let crc = 0xffffffff;
  for (const b of data) {
    crc = (table[(crc ^ b) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipInput {
  /** "/"-separated path inside the archive. */
  readonly path: string;
  /** File contents; omit for a folder entry. */
  readonly data?: Uint8Array;
  /** Last modification, Unix seconds. */
  readonly mtime: number;
}

/**
 * Builds a zip archive (no zip64: entries and the archive must stay below 4 GiB). Files
 * are deflated unless `compress` is false or deflating does not make them smaller.
 * Names are stored as UTF-8; modification times as DOS time plus an extended timestamp.
 */
export async function writeZip(
  inputs: readonly ZipInput[],
  options: { compress?: boolean } = {},
): Promise<Uint8Array> {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const input of inputs) {
    const isDirectory = input.data === undefined;
    const name = encodeUtf8(isDirectory ? `${input.path.replace(/\/+$/, "")}/` : input.path);
    const data = input.data ?? new Uint8Array(0);
    const crc = crc32(data);
    let method = METHOD_STORED;
    let stored = data;
    if (!isDirectory && options.compress !== false && data.length > 0) {
      const deflated = await deflateRaw(data);
      if (deflated.length < data.length) {
        method = METHOD_DEFLATED;
        stored = deflated;
      }
    }
    const { date, time } = unixToDos(input.mtime);
    const flags = /^[\x20-\x7e]*$/.test(input.path) ? 0 : FLAG_UTF8;
    const extra = new Uint8Array(9);
    const ev = new DataView(extra.buffer);
    ev.setUint16(0, EXTRA_TIMESTAMP, true);
    ev.setUint16(2, 5, true);
    ev.setUint8(4, 1);
    ev.setInt32(5, input.mtime, true);

    const local = new Uint8Array(30 + name.length + extra.length + stored.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, SIG_LOCAL, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, stored.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, extra.length, true);
    local.set(name, 30);
    local.set(extra, 30 + name.length);
    local.set(stored, 30 + name.length + extra.length);

    const central = new Uint8Array(46 + name.length + extra.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, 20, true); // made by: FAT (DOS attributes), version 2.0
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, stored.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, extra.length, true);
    cv.setUint32(38, isDirectory ? 0x10 : 0x20, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    central.set(extra, 46 + name.length);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }

  const cdSize = centrals.reduce((sum, c) => sum + c.length, 0);
  if (offset + cdSize > 0xffffffff || inputs.length > 0xffff) {
    throw new ZipError("Archive too large (zip64 is not written)");
  }
  const out = new Uint8Array(offset + cdSize + EOCD_SIZE);
  let p = 0;
  for (const part of [...locals, ...centrals]) {
    out.set(part, p);
    p += part.length;
  }
  const v = new DataView(out.buffer);
  v.setUint32(p, SIG_EOCD, true);
  v.setUint16(p + 8, inputs.length, true);
  v.setUint16(p + 10, inputs.length, true);
  v.setUint32(p + 12, cdSize, true);
  v.setUint32(p + 16, offset, true);
  return out;
}

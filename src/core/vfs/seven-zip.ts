import type { Archive, ArchiveEntry } from "./archive.ts";
import { decodeBcjX86, decodeLzma, decodeLzma2, LzmaError } from "./lzma.ts";
import { crc32 } from "./zip.ts";

/**
 * A reader for 7z archives, also behind a self-extractor (an .exe with the archive
 * appended); format: 7zFormat.txt of the LZMA SDK. It reads what 7-Zip makes of an
 * installer by default: stored, LZMA and LZMA2 data, optionally with the x86 filter (BCJ).
 * Other methods (BCJ2, PPMd, encryption, …) are reported when an entry is read.
 *
 * Files are compressed together in "folders" (blocks): reading a file decompresses its
 * whole block, so the last block is kept for the next file.
 */

const SIGNATURE = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];
const START_HEADER_SIZE = 32;

// property ids of the header
const END = 0x00;
const HEADER = 0x01;
const ARCHIVE_PROPERTIES = 0x02;
const ADDITIONAL_STREAMS = 0x03;
const MAIN_STREAMS = 0x04;
const FILES = 0x05;
const PACK_INFO = 0x06;
const UNPACK_INFO = 0x07;
const SUBSTREAMS = 0x08;
const SIZE = 0x09;
const CRC = 0x0a;
const FOLDER = 0x0b;
const CODERS_UNPACK_SIZE = 0x0c;
const NUM_UNPACK_STREAMS = 0x0d;
const EMPTY_STREAM = 0x0e;
const EMPTY_FILE = 0x0f;
const NAMES = 0x11;
const MTIME = 0x14;
const ATTRIBUTES = 0x15;
const ENCODED_HEADER = 0x17;

const ATTRIBUTE_DIRECTORY = 0x10;

// coder ids
const COPY = "00";
const LZMA = "030101";
const LZMA2 = "21";
const BCJ_X86 = "03030103";

/** Sizes no real archive here comes near (a damaged or hostile one). */
const MAX_HEADER = 64 << 20;
const MAX_FOLDER = 1 << 30;

export class SevenZipError extends Error {
  override name = "SevenZipError";
}

export interface SevenZipEntry extends ArchiveEntry {
  readonly crc32: number | undefined;
  /** The block holding the data and where it starts there; null for empty files and folders. */
  readonly data: { readonly folder: number; readonly offset: number } | null;
}

interface Coder {
  readonly id: string;
  readonly numIn: number;
  readonly numOut: number;
  readonly properties: Uint8Array;
}

interface Folder {
  readonly coders: readonly Coder[];
  /** Which coder's output feeds which input. */
  readonly bindings: readonly { readonly input: number; readonly output: number }[];
  /** The inputs read from the archive. */
  readonly packed: readonly number[];
  /** Output size of each coder. */
  unpackSizes: number[];
  crc32: number | undefined;
  /** Index of its first packed stream. */
  readonly firstPacked: number;
}

interface Stream {
  readonly folder: number;
  readonly offset: number;
  readonly size: number;
  readonly crc32: number | undefined;
}

interface Streams {
  /** Position and size of each packed stream, from the end of the start header. */
  packed: { readonly offset: number; readonly size: number }[];
  folders: Folder[];
  /** The files' contents, in the order of the files that have some. */
  contents: Stream[];
}

/** Whether `bytes` holds a 7z archive (perhaps a damaged one), at its start or further on. */
export const isSevenZip = (bytes: Uint8Array): boolean => findArchive(bytes) >= 0;

/** A 7z archive held in memory. */
export class SevenZipArchive implements Archive<SevenZipEntry> {
  readonly entries: readonly SevenZipEntry[];
  /** The archive after its start header. */
  readonly #body: Uint8Array;
  readonly #streams: Streams;
  #lastFolder: { readonly index: number; readonly data: Uint8Array } | null = null;

  private constructor(body: Uint8Array, streams: Streams, entries: SevenZipEntry[]) {
    this.#body = body;
    this.#streams = streams;
    this.entries = entries;
  }

  /** Reads the archive's header. Throws a SevenZipError if `bytes` holds no readable 7z. */
  static open(bytes: Uint8Array): SevenZipArchive {
    const start = findArchive(bytes);
    if (start < 0) throw new SevenZipError("Not a 7z file");
    const view = new DataView(bytes.buffer, bytes.byteOffset + start, START_HEADER_SIZE);
    const offset = safeNumber(view.getBigUint64(12, true));
    const size = safeNumber(view.getBigUint64(20, true));
    const body = bytes.subarray(start + START_HEADER_SIZE);
    if (size === 0) return new SevenZipArchive(body, noStreams(), []);
    let header = slice(body, offset, size);
    if (crc32(header) !== view.getUint32(28, true)) throw new SevenZipError("Damaged 7z header");

    let reader = new Reader(header);
    let id = reader.byte();
    while (id === ENCODED_HEADER) {
      const streams = readStreams(reader);
      const [content] = streams.contents;
      if (!content || content.size > MAX_HEADER) {
        throw new SevenZipError("Bad 7z header");
      }
      header = extract(decodeFolder(body, streams, content.folder), content, "header");
      reader = new Reader(header);
      id = reader.byte();
    }
    if (id !== HEADER) throw new SevenZipError("Bad 7z header");
    const { streams, entries } = readHeader(reader);
    return new SevenZipArchive(body, streams, entries);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- errors must reject
  async read(entry: SevenZipEntry): Promise<Uint8Array> {
    if (!entry.data) return new Uint8Array(0);
    const { folder, offset } = entry.data;
    if (this.#lastFolder?.index !== folder) {
      this.#lastFolder = null; // not two blocks in memory at once
      this.#lastFolder = { index: folder, data: decodeFolder(this.#body, this.#streams, folder) };
    }
    const content = { folder, offset, size: entry.size, crc32: entry.crc32 };
    return extract(this.#lastFolder.data, content, entry.name);
  }
}

/** Where the 7z archive starts: a signature with a valid start header; -1 if there is none. */
function findArchive(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let p = bytes.indexOf(0x37); p >= 0; p = bytes.indexOf(0x37, p + 1)) {
    if (p + START_HEADER_SIZE > bytes.length) return -1;
    if (
      SIGNATURE.every((b, i) => bytes[p + i] === b) &&
      crc32(bytes.subarray(p + 12, p + START_HEADER_SIZE)) === view.getUint32(p + 8, true)
    ) {
      return p;
    }
  }
  return -1;
}

const noStreams = (): Streams => ({ packed: [], folders: [], contents: [] });

function slice(bytes: Uint8Array, offset: number, size: number): Uint8Array {
  if (offset + size > bytes.length) throw new SevenZipError("Truncated 7z file");
  return bytes.subarray(offset, offset + size);
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new SevenZipError("Bad 7z header");
  return Number(value);
}

/** A copy of a file's bytes in its decompressed block. */
function extract(folder: Uint8Array, content: Stream, name: string): Uint8Array {
  const data = folder.slice(content.offset, content.offset + content.size);
  if (
    data.length !== content.size ||
    (content.crc32 !== undefined && crc32(data) !== content.crc32)
  ) {
    throw new SevenZipError(`CRC mismatch: ${name}`);
  }
  return data;
}

// ---- decompression ------------------------------------------------------------------------

function decodeFolder(body: Uint8Array, streams: Streams, index: number): Uint8Array {
  const folder = streams.folders[index];
  if (!folder) throw new SevenZipError("Bad 7z header");
  // every method read here has one input and one output: the coders form a chain
  const complex = folder.coders.find((c) => c.numIn !== 1 || c.numOut !== 1);
  if (complex) throw unsupported(complex);
  const packed = streams.packed[folder.firstPacked];
  if (!packed) throw new SevenZipError("Bad 7z header");

  let data = slice(body, packed.offset, packed.size);
  let next = folder.packed[0];
  for (let steps = folder.coders.length; next !== undefined; steps--) {
    if (steps === 0) throw new SevenZipError("Bad 7z header"); // a loop
    const index: number = next;
    data = decode(folder.coders[index], data, folder.unpackSizes[index] ?? 0);
    next = folder.bindings.find((b) => b.output === index)?.input;
  }
  return data;
}

function decode(coder: Coder | undefined, input: Uint8Array, size: number): Uint8Array {
  if (!coder) throw new SevenZipError("Bad 7z header");
  if (size > MAX_FOLDER) throw new SevenZipError("7z block too large");
  try {
    switch (coder.id) {
      case COPY:
        return slice(input, 0, size);
      case LZMA:
        return decodeLzma(input, coder.properties, size);
      case LZMA2:
        return decodeLzma2(input, size);
      case BCJ_X86: {
        const data = input.slice(0, size);
        decodeBcjX86(data);
        return data;
      }
    }
  } catch (e) {
    if (!(e instanceof LzmaError)) throw e;
    throw new SevenZipError(`Damaged 7z file: ${e.message}`, { cause: e });
  }
  throw unsupported(coder);
}

const unsupported = (coder: Coder): SevenZipError =>
  new SevenZipError(`Unsupported 7z method ${coder.id}`);

// ---- header -------------------------------------------------------------------------------

class Reader {
  readonly #bytes: Uint8Array;
  #pos = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  get remaining(): number {
    return this.#bytes.length - this.#pos;
  }

  byte(): number {
    const b = this.#bytes[this.#pos++];
    if (b === undefined) throw new SevenZipError("Bad 7z header");
    return b;
  }

  bytes(length: number): Uint8Array {
    if (length > this.remaining) throw new SevenZipError("Bad 7z header");
    this.#pos += length;
    return this.#bytes.subarray(this.#pos - length, this.#pos);
  }

  expect(id: number): void {
    if (this.byte() !== id) throw new SevenZipError("Bad 7z header");
  }

  uint32(): number {
    return (this.byte() | (this.byte() << 8) | (this.byte() << 16) | (this.byte() << 24)) >>> 0;
  }

  uint64(): bigint {
    const low = this.uint32();
    return BigInt(low) | (BigInt(this.uint32()) << 32n);
  }

  /** A number of 1 to 9 bytes: the first one's leading 1 bits count the bytes that follow. */
  number(): number {
    const first = this.byte();
    let value = 0;
    let scale = 1;
    let mask = 0x80;
    for (; mask !== 0 && (first & mask) !== 0; mask >>>= 1) {
      value += this.byte() * scale;
      scale *= 256;
    }
    if (mask !== 0) value += (first & (mask - 1)) * scale;
    if (value > Number.MAX_SAFE_INTEGER) throw new SevenZipError("Bad 7z header");
    return value;
  }

  /** The number of things described next, at least a byte each. */
  count(): number {
    const n = this.number();
    if (n > this.remaining) throw new SevenZipError("Bad 7z header");
    return n;
  }

  bits(count: number): boolean[] {
    const bits: boolean[] = [];
    let byte = 0;
    for (let i = 0; i < count; i++) {
      if ((i & 7) === 0) byte = this.byte();
      bits.push((byte & (0x80 >>> (i & 7))) !== 0);
    }
    return bits;
  }

  /** Which of `count` items have a value: a byte saying all do, or a bit for each. */
  defined(count: number): boolean[] {
    return this.byte() !== 0 ? new Array<boolean>(count).fill(true) : this.bits(count);
  }

  crcs(count: number): (number | undefined)[] {
    return this.defined(count).map((d) => (d ? this.uint32() : undefined));
  }

  /** The data is here, not in an additional stream (which 7-Zip never writes). */
  notExternal(): void {
    if (this.byte() !== 0) throw new SevenZipError("Unsupported 7z header");
  }
}

function readStreams(r: Reader): Streams {
  const streams = noStreams();
  let id = r.byte();
  if (id === PACK_INFO) {
    streams.packed = readPackInfo(r);
    id = r.byte();
  }
  if (id === UNPACK_INFO) {
    streams.folders = readFolders(r);
    id = r.byte();
  }
  if (id === SUBSTREAMS) {
    streams.contents = readSubstreams(r, streams.folders);
    id = r.byte();
  } else {
    streams.contents = streams.folders.map((f, folder) => ({
      folder,
      offset: 0,
      size: unpackedSize(f),
      crc32: f.crc32,
    }));
  }
  if (id !== END) throw new SevenZipError("Bad 7z header");
  return streams;
}

function readPackInfo(r: Reader): Streams["packed"] {
  let offset = r.number();
  const count = r.count();
  const packed: Streams["packed"] = [];
  let id = r.byte();
  if (id === SIZE) {
    for (let i = 0; i < count; i++) {
      const size = r.number();
      packed.push({ offset, size });
      offset += size;
    }
    id = r.byte();
  }
  if (id === CRC) {
    r.crcs(count); // the files have their own
    id = r.byte();
  }
  if (id !== END) throw new SevenZipError("Bad 7z header");
  return packed;
}

function readFolders(r: Reader): Folder[] {
  r.expect(FOLDER);
  const count = r.count();
  r.notExternal();
  const folders: Folder[] = [];
  let firstPacked = 0;
  for (let i = 0; i < count; i++) {
    const folder = readFolder(r, firstPacked);
    firstPacked += folder.packed.length;
    folders.push(folder);
  }
  r.expect(CODERS_UNPACK_SIZE);
  for (const folder of folders) {
    const outputs = folder.coders.reduce((sum, c) => sum + c.numOut, 0);
    for (let i = 0; i < outputs; i++) folder.unpackSizes.push(r.number());
  }
  let id = r.byte();
  if (id === CRC) {
    const crcs = r.crcs(count);
    folders.forEach((folder, i) => {
      folder.crc32 = crcs[i];
    });
    id = r.byte();
  }
  if (id !== END) throw new SevenZipError("Bad 7z header");
  return folders;
}

function readFolder(r: Reader, firstPacked: number): Folder {
  const coders: Coder[] = [];
  let inputs = 0;
  let outputs = 0;
  const numCoders = r.count();
  for (let i = 0; i < numCoders; i++) {
    const flags = r.byte();
    const id = Array.from(r.bytes(flags & 0x0f), (b) => b.toString(16).padStart(2, "0")).join("");
    const complex = (flags & 0x10) !== 0;
    const numIn = complex ? r.count() : 1;
    const numOut = complex ? r.count() : 1;
    const properties = (flags & 0x20) !== 0 ? r.bytes(r.number()) : new Uint8Array(0);
    coders.push({ id, numIn, numOut, properties });
    inputs += numIn;
    outputs += numOut;
  }
  if (outputs === 0 || inputs < outputs - 1) throw new SevenZipError("Bad 7z header");
  const bindings: { input: number; output: number }[] = [];
  for (let i = 0; i < outputs - 1; i++) bindings.push({ input: r.number(), output: r.number() });
  const packed: number[] = [];
  const numPacked = inputs - bindings.length;
  if (numPacked === 1) {
    for (let i = 0; i < inputs; i++) if (!bindings.some((b) => b.input === i)) packed.push(i);
  } else {
    for (let i = 0; i < numPacked; i++) packed.push(r.number());
  }
  return { coders, bindings, packed, unpackSizes: [], crc32: undefined, firstPacked };
}

/** A folder's decompressed size: that of the output no other coder reads. */
function unpackedSize(folder: Folder): number {
  const last = folder.unpackSizes.findIndex((_, i) => !folder.bindings.some((b) => b.output === i));
  return folder.unpackSizes[last] ?? 0;
}

function readSubstreams(r: Reader, folders: readonly Folder[]): Stream[] {
  let id = r.byte();
  let counts = folders.map(() => 1);
  if (id === NUM_UNPACK_STREAMS) {
    counts = folders.map(() => r.count());
    id = r.byte();
  }
  const hasSizes = id === SIZE;
  const contents: Stream[] = [];
  folders.forEach((folder, index) => {
    const count = counts[index] ?? 0;
    const total = unpackedSize(folder);
    let offset = 0;
    for (let i = 0; i < count; i++) {
      // the last file's size is what the others leave
      const isLast = i === count - 1;
      if (!isLast && !hasSizes) throw new SevenZipError("Bad 7z header");
      const size = isLast ? total - offset : r.number();
      if (size < 0) throw new SevenZipError("Bad 7z header");
      contents.push({
        folder: index,
        offset,
        size,
        crc32: count === 1 ? folder.crc32 : undefined,
      });
      offset += size;
    }
  });
  if (hasSizes) id = r.byte();
  if (id === CRC) {
    // those the folders' CRCs do not give already
    const missing = contents.flatMap((c, i) => (c.crc32 === undefined ? [i] : []));
    const crcs = r.crcs(missing.length);
    missing.forEach((i, n) => {
      const content = contents[i];
      if (content) contents[i] = { ...content, crc32: crcs[n] };
    });
    id = r.byte();
  }
  if (id !== END) throw new SevenZipError("Bad 7z header");
  return contents;
}

function readHeader(r: Reader): { streams: Streams; entries: SevenZipEntry[] } {
  let streams = noStreams();
  let entries: SevenZipEntry[] = [];
  let id = r.byte();
  if (id === ARCHIVE_PROPERTIES) {
    while (r.byte() !== END) r.bytes(r.number());
    id = r.byte();
  }
  if (id === ADDITIONAL_STREAMS) {
    readStreams(r);
    id = r.byte();
  }
  if (id === MAIN_STREAMS) {
    streams = readStreams(r);
    id = r.byte();
  }
  if (id === FILES) {
    entries = readFiles(r, streams.contents);
    id = r.byte();
  }
  if (id !== END) throw new SevenZipError("Bad 7z header");
  return { streams, entries };
}

function readFiles(r: Reader, contents: readonly Stream[]): SevenZipEntry[] {
  const count = r.count();
  let names: string[] = [];
  let mtimes: number[] = [];
  let attributes: number[] = [];
  let emptyStream: boolean[] = [];
  let emptyFile: boolean[] = [];
  for (let id = r.byte(); id !== END; id = r.byte()) {
    const p = new Reader(r.bytes(r.number()));
    switch (id) {
      case NAMES:
        p.notExternal();
        names = readNames(p, count);
        break;
      case MTIME: {
        const defined = p.defined(count);
        p.notExternal();
        mtimes = defined.map((d) => (d ? fileTimeToUnix(p.uint64()) : 0));
        break;
      }
      case ATTRIBUTES: {
        const defined = p.defined(count);
        p.notExternal();
        attributes = defined.map((d) => (d ? p.uint32() : 0));
        break;
      }
      case EMPTY_STREAM:
        emptyStream = p.bits(count);
        break;
      case EMPTY_FILE: // a bit for each file without contents; the others are folders
        emptyFile = p.bits(emptyStream.filter(Boolean).length);
        break;
    }
  }

  const entries: SevenZipEntry[] = [];
  let nextContent = 0;
  let nextEmpty = 0;
  for (let i = 0; i < count; i++) {
    const empty = emptyStream[i] === true;
    const content = empty ? undefined : contents[nextContent++];
    if (!empty && !content) throw new SevenZipError("Bad 7z header");
    const isDirectory =
      (empty && emptyFile[nextEmpty++] !== true) ||
      ((attributes[i] ?? 0) & ATTRIBUTE_DIRECTORY) !== 0;
    entries.push({
      name: (names[i] ?? "").replaceAll("\\", "/").replace(/\/+$/, ""),
      isDirectory,
      size: content?.size ?? 0,
      mtime: mtimes[i] ?? 0,
      crc32: content?.crc32,
      data: content ? { folder: content.folder, offset: content.offset } : null,
    });
  }
  return entries;
}

/** Zero-terminated UTF-16 names. */
function readNames(r: Reader, count: number): string[] {
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    let name = "";
    for (;;) {
      const c = r.byte() | (r.byte() << 8);
      if (c === 0) break;
      name += String.fromCharCode(c);
    }
    names.push(name);
  }
  return names;
}

/** A Windows FILETIME (100 ns since 1601) in Unix seconds. */
const fileTimeToUnix = (t: bigint): number => Number(t / 10_000_000n - 11_644_473_600n);

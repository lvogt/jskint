import { describe, expect, it } from "vitest";

import { crc32, decodeCP437, dosToUnix, unixToDos, writeZip, ZipArchive, ZipError } from "./zip.ts";

/** Made with Info-ZIP: `zip -X -r g.zip A.TXT DIR` (A.TXT stored, DIR/big.txt deflated). */
const INFO_ZIP =
  "UEsDBAoAAAAAAABYdTUX2/M4DQAAAA0AAAAFAAAAQS5UWFRoZWxsbyBzdG9yZWQKUEsDBAoAAAAAAABYdTUAAAAAAAAAAAAAAAAEAAAARElSL1BLAwQUAAAACAAAWHU1juKS+BYAAAB5BQAACwAAAERJUi9iaWcudHh0K0otSE0sUSgapUapUWqUGqXoQ3EBAFBLAQIeAwoAAAAAAABYdTUX2/M4DQAAAA0AAAAFAAAAAAAAAAEAAAC0gQAAAABBLlRYVFBLAQIeAwoAAAAAAABYdTUAAAAAAAAAAAAAAAAEAAAAAAAAAAAAEAD9QTAAAABESVIvUEsBAh4DFAAAAAgAAFh1NY7ikvgWAAAAeQUAAAsAAAAAAAAAAQAAALSBUgAAAERJUi9iaWcudHh0UEsFBgAAAAADAAMAngAAAJEAAAAAAA==";

function ascii(b: Uint8Array): string {
  return String.fromCharCode(...b);
}

describe("ZipArchive", () => {
  it("reads an Info-ZIP archive", async () => {
    const zip = ZipArchive.open(Uint8Array.from(atob(INFO_ZIP), (c) => c.charCodeAt(0)));
    const mtime = new Date(2006, 10, 21, 11, 0, 0).getTime() / 1000;
    expect(zip.entries.map((e) => [e.name, e.isDirectory, e.method, e.size, e.mtime])).toEqual([
      ["A.TXT", false, 0, 13, mtime],
      ["DIR", true, 0, 0, mtime],
      ["DIR/big.txt", false, 8, 1401, mtime],
    ]);
    const [a, dir, big] = zip.entries;
    if (!a || !dir || !big) throw new Error("entries missing");
    expect(ascii(await zip.read(a))).toBe("hello stored\n");
    expect(await zip.read(dir)).toEqual(new Uint8Array(0));
    expect(ascii(await zip.read(big))).toBe(`${"repeat ".repeat(200)}\n`);
  });

  it("round-trips archives it writes", async () => {
    const big = new Uint8Array(5000).map((_, i) => i % 7);
    const random = new Uint8Array(64).map((_, i) => (i * 1103515245 + 12345) >>> 24);
    const bytes = await writeZip([
      { path: "EKS/BAKER", mtime: 1_700_000_001 },
      { path: "EKS/BAKER/MAIN.KE", data: big, mtime: 1_700_000_003 },
      { path: "EKS/BAKER/rnd.bin", data: random, mtime: 1_165_000_000 },
      { path: "EKS/Über.txt", data: new Uint8Array(0), mtime: 0 },
    ]);
    const zip = ZipArchive.open(bytes);
    expect(zip.entries.map((e) => [e.name, e.isDirectory, e.method, e.mtime])).toEqual([
      ["EKS/BAKER", true, 0, 1_700_000_001],
      ["EKS/BAKER/MAIN.KE", false, 8, 1_700_000_003],
      ["EKS/BAKER/rnd.bin", false, 0, 1_165_000_000],
      ["EKS/Über.txt", false, 0, 0],
    ]);
    const [, main, rnd] = zip.entries;
    if (!main || !rnd) throw new Error("entries missing");
    expect(await zip.read(main)).toEqual(big);
    expect(await zip.read(rnd)).toEqual(random);
  });

  it("detects corruption and rejects non-zips", async () => {
    const bytes = await writeZip([{ path: "a", data: new Uint8Array(100).fill(65), mtime: 0 }], {
      compress: false,
    });
    bytes[40] = (bytes[40] ?? 0) ^ 1; // a stored data byte
    const zip = ZipArchive.open(bytes);
    const [entry] = zip.entries;
    if (!entry) throw new Error("entry missing");
    await expect(zip.read(entry)).rejects.toThrow(/CRC/);
    expect(() => ZipArchive.open(new Uint8Array(100))).toThrow(ZipError);
    expect(() => ZipArchive.open(new Uint8Array(5))).toThrow(ZipError);
  });

  it("skips an end-of-directory signature inside the archive comment", async () => {
    const zip = await writeZip([{ path: "a", data: Uint8Array.of(1, 2, 3), mtime: 0 }]);
    const fake = new Uint8Array(30); // EOCD of 7 entries at offset 0, then 8 bytes of comment
    const fv = new DataView(fake.buffer);
    fv.setUint32(0, 0x06054b50, true);
    fv.setUint16(10, 7, true);
    fv.setUint32(12, 46, true);
    const bytes = new Uint8Array(zip.length + fake.length);
    bytes.set(zip);
    bytes.set(fake, zip.length);
    new DataView(bytes.buffer).setUint16(zip.length - 2, fake.length, true); // comment length
    const archive = ZipArchive.open(bytes);
    expect(archive.entries.map((e) => e.name)).toEqual(["a"]);
  });
});

describe("ZipArchive with damaged or unsupported entries", () => {
  /** A one-entry archive and the offset of its central directory entry. */
  async function single(compress: boolean): Promise<{ bytes: Uint8Array; cd: number }> {
    const bytes = await writeZip([{ path: "a", data: new Uint8Array(100_000), mtime: 0 }], {
      compress,
    });
    const view = new DataView(bytes.buffer);
    let cd = bytes.length - 22;
    while (view.getUint32(cd, true) !== 0x02014b50) cd--;
    return { bytes, cd };
  }

  async function readFirst(bytes: Uint8Array): Promise<Uint8Array> {
    const archive = ZipArchive.open(bytes);
    const [entry] = archive.entries;
    if (!entry) throw new Error("entry missing");
    return archive.read(entry);
  }

  it("stops inflating once the output exceeds the declared size", async () => {
    const { bytes, cd } = await single(true);
    new DataView(bytes.buffer).setUint32(cd + 24, 10, true); // declared: 10 bytes
    await expect(readFirst(bytes)).rejects.toThrow(/larger than declared/);
  });

  it("rejects encrypted entries and unsupported methods", async () => {
    const enc = await single(false);
    new DataView(enc.bytes.buffer).setUint16(enc.cd + 8, 1, true);
    expect(ZipArchive.open(enc.bytes).entries[0]?.encrypted).toBe(true);
    await expect(readFirst(enc.bytes)).rejects.toThrow(/Encrypted/);
    const m = await single(false);
    new DataView(m.bytes.buffer).setUint16(m.cd + 10, 99, true);
    await expect(readFirst(m.bytes)).rejects.toThrow(/method 99/);
  });

  it("reports corrupt deflate data", async () => {
    const { bytes } = await single(true);
    const view = new DataView(bytes.buffer);
    const data = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    bytes.fill(0xff, data, data + 8); // the start of the only entry's compressed data
    await expect(readFirst(bytes)).rejects.toThrow(ZipError);
  });
});

describe("zip helpers", () => {
  it("computes CRC-32", () => {
    expect(crc32(Uint8Array.from("123456789", (c) => c.charCodeAt(0)))).toBe(0xcbf43926);
  });

  it("decodes CP437 names", () => {
    expect(decodeCP437(Uint8Array.from([0x41, 0x81, 0x9a, 0xe1, 0xff]))).toBe("AüÜß ");
    expect(decodeCP437(Uint8Array.from({ length: 128 }, (_, i) => 0x80 + i))).toHaveLength(128);
  });

  it("converts DOS times (local, 2 s resolution)", () => {
    const t = new Date(2019, 5, 24, 23, 25, 14).getTime() / 1000;
    const { date, time } = unixToDos(t);
    expect(dosToUnix(date, time)).toBe(t);
    expect(dosToUnix(0, 0)).toBe(0);
  });
});

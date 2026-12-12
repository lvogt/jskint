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

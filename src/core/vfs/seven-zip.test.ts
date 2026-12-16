import { describe, expect, it } from "vitest";

import { isSevenZip, SevenZipArchive, SevenZipError } from "./seven-zip.ts";
import { crc32 } from "./zip.ts";

// Archives of 7-Zip 26 with the files of `contents()` (and a folder EMPTYDIR).

/** `-m0=BCJ -m1=LZMA2`, compressed header */
const LZMA2_BCJ =
  "N3q8ryccAARjWPWUnAMAAAAAAAAjAAAAAAAAAOlLFUPgDH8C9F0AFIjUEBOJz1xQ1O+zl4zZn5jp+HshBuKRuIIN" +
  "Hqpo9kt+hS5ANAntDW1hackkdfaIYEuEyZcZfOuzUp0QN+ktTs/7u1h2AjDQNb6vNhmOrKCXoYLFcamJiMFJVe7G" +
  "yWpJBUVAn7RRjWzezLZXhyhQSb3a1P8tZ6Ng9WRrJGQMlXzb1zsN7v6EvBTGTuesI11wTwCjE0UVH+Dwfn9fsClK" +
  "GR+D7GAL/fwa2wlFWiIaCV4JZN2qTxAVueODbiAS+awnlYepsGgHE4swco6+IZhSfYQN3kDZ14LvqcuHangKv8GV" +
  "T1GzYPnMBh97G0AvWdw5PRjzsQEeblqxRo8/IUYXL9YXRjXvbDmKTTY7j7v4TWZaYnJkYmB9YHy4AQL58nFdYR6N" +
  "7nsPiJhmcRLfxApVwShRi9v8tqMj2VAoWIqlipcx82Kkc9qcSwURicoO4yhcno+0yply8IOm1R+OTVvPoFSx3zq6" +
  "Uki1yRDrk67SKVjBZ3YhzZh3weCGYZflnJbBh806UcAiTGebOnpzevS5hPyMilwRuQObqQUE1Wm9kbK0iPqHza4X" +
  "lowb+Q3LqR9+jqZyp7ebUELNWUA55eyeTc/U1e08NfZv329I38gxb/11ahvB7mVTH+BYblAHG2a98o/K+TZjkOY0" +
  "cclzVNihfrUZc9+EeakzOqfGCa28YZ5l9WV+dvYZhBkj2r1Eoigo1OmTx0d2MmRD08ums2OcoeAKgD9//iALURo3" +
  "MvkoT2Nk9jAHXshVuO0E5lQkdSl6lyftNvwoOv9CZN8DmCX5smPXefs+16XQ+83MWFlIMtqZL0dmCqcdY0thSDrv" +
  "rZ8Uw1eyGVDzS5EdOy9DapGAXJ9VQwdgdSRBPbz+EjWBkdah5UXUAfZHASZ89DS8nytVukyrnyOCv5PlFjPP1ic6" +
  "B/J/6u/NJLh9LNQgoy3DX/L4BgPxS5O8LBGQaNbf4sMUeE8ZYzpE67vyawgM4wZyTQSU0I4X6KfpQgZI5PpTBfzK" +
  "tkgzAAAAgTMHrg/VSGfh1yVFKCk+K4D7tNB83mZ261Ioyx1pw2Xf18EHa/NoyhNJvsDRlBRIBZ4ujc0xJ5PksdI/" +
  "KRCqWk3ZCB1fFYSOGhZnZbydjR5jerDPpNwA7b1actF6AKjTgX/gOuUNLNJy4u8K3Qjge+V+uCUqMUuBR0d/RKQC" +
  "7LRvfh/4IXOFqP1aQyxFgtDkH9kjtgtBL7s5h1SBAAAXBoL8AQmAoAAHCwEAASMDAQEFXQAQAAAMgOIKASlYQm0A" +
  "AA==";

/** `-m0=LZMA:lc=1:lp=2:pb=1 -mhc=off`: plain header */
const LZMA_PLAIN =
  "N3q8ryccAAQn2ND5agIAAAAAAADiAAAAAAAAAN+edugAFIjUjXPcnBPsZo3XK7R6ad+IQpm1YLCzICixMBK8R/YV" +
  "3Z+g2KAYvzlcwEq+ZREHbkYxSHOOIGEkIMiY2xTHSEVKpNZsJMbNkWJMefBGXtHe0wZ0DKteWU8GX+bBx3bXWvie" +
  "NLTb+SFI5cXPr+3r+rzaNoCSZcQ5pCBvC7tbRdw2U2Jgw6FfkdoMzORwzVzG5nllNQ6C8J6/LcKSMam23qMjGNMv" +
  "Fqs1BQeDiM2oZ5mnLOnhaW/r65v6FVKWETiddDKiFUiWZMkXclvHoxrrl5//x46vdcd5ZHroxHWwopxnDZiEmGBr" +
  "jcUuGoGRJq5+cWYyjyAYSWR7QGSHtYCcH2G6SKm8viVtdb3oj9Ti9jlVHer4H+Ozsb1tFo4SDisZAHxFHcYM7b6e" +
  "hRXWSsqjyUxIqXSziWzCvstxl2LcAAxyb9XIMCum7Q4FulXZEMrVsAhzbpxG0SEvLvIROmyrZlvANjG4NcPqAJHG" +
  "R78AwMPcuvmXM+KdOwwm7EbQkc3NMZADP0S29H67hBurCDPd7FaAv9sOY5iPzZblEj9FD+OXKmAYmlrPtOI8iS8+" +
  "6SZLJvt/UpS9vvMnWDnzj8TmsmjaU5dVIiA8qDpMlhCf7f0BVbCU1ZBDIdiS6ACAQYScTsNRIUNGzURTPwJydlk/" +
  "jRerhJNlhJrw2a4X3Uc7LRRVHznvWm37zYAE5sThuq93i3T/fDiJXGGW/dq5IUQvf6oQCETxAHJNJJDEP9mta2CB" +
  "AnirZCwTMQdzVYJjZhlQ9HgAoZRFdfPHMK3kJMNnuU0cNQ281oJMQy+EOQtZH6VOyFyLg3kSLCIBBAYAAQmCagAH" +
  "CwEAASMDAQEFQAAQAAAMjIAACA0CCYPoCgEvavZYhtwXmwAABQUOAeAPASAZBQAAAAAAEVsARQBNAFAAVABZAEQA" +
  "SQBSAAAAUwBVAEIAAABFAE0AUABUAFkALgBUAFgAVAAAAEMATwBEAEUALgBFAFgARQAAAFMAVQBCAC8A3ABCAEUA" +
  "UgAuAFQAWABUAAAAGQAUKgEAcwS1PpSN3QHFjMg+lI3dAQBAKTwPjcYBAEApPA+NxgEAQCk8D43GARUWAQAQgP1B" +
  "EID9QSCAtIEggLSBIIC0gQAA";

/** `-mx=0`: stored; holds SETUP.CTL, SETUP.EXE ("MZ setup") and SHS.EPK */
const STORED =
  "N3q8ryccAAQQMNiVRAEAAAAAAAAiAAAAAAAAAEW3HosjMCBTUw0KDQpTMEE9U2hlcmxvY2sNCiBGPVNoZXJsb2Nr" +
  "DQogWj1zaHMuZXBrDQogQz1zZXR1cC5leGU9RUtTMC5FQksNCk1aIHNldHVwPqkn93s49+MSio4/bqPIE+aLtNUB" +
  "DuZZ4vggMQMxt3wE0w/i6sbAwi25OFcMvh3217jsXkklwZkJAMi7v+LFAqp4r6vk25jWIM3V3DyePumm+F7fmflT" +
  "1zexIp8vpARmY+UHJ/LzdBGbcra6OG6veMNWnxL2/f38tIFl32dvyD4coV3YAACBMweuT6JyLl32urk0IQNjQpzv" +
  "+6W75a2y4U+hpWon7RycDE7/qcYITrWFagCLxuYAsNA0W2Y4KoavauZzWDjMhhC93+lKUhQPyPqh6MDapsbnG29o" +
  "ADGV1DnK8X6sQQmb1cLUOyv35xukomogAAAXBoDTAQlxAAcLAQABIwMBAQVdABAAAAyAqgoBUfFWzQAA";

const T = 1_150_000_000; // 2006
const fromBase64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));

function contents(): Map<string, Uint8Array> {
  // mostly CALL/JMP opcodes and sign bytes: overlapping candidates for the x86 filter
  const ops = [0xe8, 0xe9, 0x00, 0xff];
  let s = 1;
  const code = Uint8Array.from({ length: 1000 }, () => {
    s = (Math.imul(s, 214013) + 2531011) >>> 0;
    const r = s >>> 16;
    return (r & 0x700) === 0 ? r & 0xff : (ops[r & 3] ?? 0);
  });
  return new Map([
    ["CODE.EXE", code],
    ["SUB/ÜBER.TXT", new TextEncoder().encode("All work and no play. ".repeat(100))],
    ["EMPTY.TXT", new Uint8Array(0)],
  ]);
}

async function readAll(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const archive = SevenZipArchive.open(bytes);
  const files = new Map<string, Uint8Array>();
  for (const e of archive.entries) if (!e.isDirectory) files.set(e.name, await archive.read(e));
  return files;
}

describe("SevenZipArchive", () => {
  it.each([
    ["LZMA2 with the x86 filter", LZMA2_BCJ],
    ["LZMA and a plain header", LZMA_PLAIN],
  ])("reads %s", async (_, fixture) => {
    const bytes = fromBase64(fixture);
    expect(await readAll(bytes)).toEqual(contents());
    const { entries } = SevenZipArchive.open(bytes);
    expect(entries.filter((e) => e.isDirectory).map((e) => e.name)).toEqual(["EMPTYDIR", "SUB"]);
    const code = entries.find((e) => e.name === "CODE.EXE");
    expect([code?.size, code?.mtime]).toEqual([1000, T]);
  });

  it("reads stored files", async () => {
    const files = await readAll(fromBase64(STORED));
    expect([...files.keys()]).toEqual(["SETUP.CTL", "SETUP.EXE", "SHS.EPK"]);
    expect(new TextDecoder().decode(files.get("SETUP.EXE"))).toBe("MZ setup");
  });

  it("finds the archive behind a self-extractor, past a bare signature", async () => {
    const archive = fromBase64(LZMA2_BCJ);
    const stub = new Uint8Array(5000).fill(0x37);
    stub.set(archive.subarray(0, 6), 1000); // the stub looks for the signature itself
    const sfx = new Uint8Array(stub.length + archive.length);
    sfx.set(stub);
    sfx.set(archive, stub.length);
    expect(isSevenZip(sfx)).toBe(true);
    expect(await readAll(sfx)).toEqual(contents());
    expect(isSevenZip(stub)).toBe(false);
    expect(() => SevenZipArchive.open(stub)).toThrow(/Not a 7z file/);
  });

  it.each([LZMA2_BCJ, LZMA_PLAIN])(
    "never returns wrong data from a damaged archive",
    async (b64) => {
      const original = fromBase64(b64);
      const expected = contents();
      let rejected = 0;
      for (let i = 0; i < original.length; i++) {
        const damaged = original.slice();
        damaged[i] = (damaged[i] ?? 0) ^ 0x41;
        try {
          expect(await readAll(damaged)).toEqual(expected);
        } catch (e) {
          expect(e, `byte ${i}`).toBeInstanceOf(SevenZipError);
          rejected++;
        }
      }
      expect(rejected).toBeGreaterThan(original.length * 0.95);
      for (let length = 0; length < original.length; length += 7) {
        await expect(readAll(original.slice(0, length))).rejects.toThrow(SevenZipError);
      }
    },
  );

  it("names methods it cannot read", async () => {
    // LZMA's id 03 01 01 becomes PPMd's 03 04 01 in the plain header
    const bytes = fromBase64(LZMA_PLAIN);
    const view = new DataView(bytes.buffer);
    const header = bytes.subarray(32 + view.getUint32(12, true));
    const id = header.findIndex((b, i) => b === 3 && header[i + 1] === 1 && header[i + 2] === 1);
    header[id + 1] = 4;
    view.setUint32(28, crc32(header), true);
    view.setUint32(8, crc32(bytes.subarray(12, 32)), true);
    const archive = SevenZipArchive.open(bytes);
    const code = archive.entries.find((e) => e.name === "CODE.EXE");
    expect(code).toBeDefined();
    if (code) await expect(archive.read(code)).rejects.toThrow("Unsupported 7z method 030401");
  });
});

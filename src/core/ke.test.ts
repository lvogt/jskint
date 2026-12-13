import { describe, expect, it } from "vitest";

import { KE_SLACK, KELoadError, loadKE, requiresNewerInterpreter } from "./ke.ts";

function makeKE(opts: {
  major?: number;
  minor?: number;
  code?: number[];
  zeroSize?: number;
  stackSize?: number;
}): Uint8Array {
  const code = opts.code ?? [];
  const codeSize = 20 + code.length;
  const file = new Uint8Array(codeSize);
  file.set(new TextEncoder().encode("KASMB"));
  file[6] = opts.major ?? 4;
  file[7] = opts.minor ?? 3;
  const view = new DataView(file.buffer);
  view.setUint32(8, codeSize, true);
  view.setUint32(12, opts.zeroSize ?? 0, true);
  view.setUint32(16, opts.stackSize ?? 0, true);
  file.set(code, 20);
  return file;
}

describe("loadKE", () => {
  it("lays out code, zero data and stack like LoadKEFile", () => {
    const ke = loadKE(makeKE({ code: [1, 2, 3, 4], zeroSize: 8, stackSize: 16 }), "main.ke");
    expect(ke.codeSize).toBe(24);
    expect(ke.mem.size).toBe(24 + 8 + 16 + KE_SLACK);
    expect(ke.stackBase).toBe(32);
    expect(ke.reg4).toBe(32);
    expect(ke.reg5).toBe(32);
    expect(ke.mem.view.getUint32(20, true)).toBe(0x04030201);
    expect(ke.mem.view.getUint32(24, true)).toBe(0);
    expect([ke.reqMajor, ke.reqMinor]).toEqual([4, 3]);
  });

  it("has zeroed slack after the stack (C reads past the end without crashing)", () => {
    const ke = loadKE(makeKE({ code: [0xff, 0xff], zeroSize: 4, stackSize: 4 }), "main.ke");
    const end = 22 + 4 + 4;
    expect(ke.mem.bytes.subarray(end).every((b) => b === 0)).toBe(true);
    expect(ke.mem.view.getUint32(end, true)).toBe(0);
  });

  it("rejects short files, wrong magic and truncated code", () => {
    expect(() => loadKE(new Uint8Array(10), "x")).toThrow(KELoadError);
    const bad = makeKE({});
    bad[5] = 0x20; // magic must be NUL-terminated "KASMB"
    expect(() => loadKE(bad, "x")).toThrow("Not a .KE file");
    const truncated = makeKE({ code: [1, 2, 3, 4] }).subarray(0, 22);
    expect(() => loadKE(truncated, "x")).toThrow("Error reading .KE file");
  });

  it("fails like a failed malloc when the memory sizes are too large or wrap", () => {
    for (const [zeroSize, stackSize] of [
      [0x7fffffff, 0], // > 2 GB in all
      [0xffffffff, 0xffffffff], // wraps as a DWORD sum in C
    ]) {
      expect(() => loadKE(makeKE({ zeroSize, stackSize }), "x")).toThrow(
        new KELoadError("Error allocating .KE memory"),
      );
    }
  });

  it("rejects files needing a newer interpreter", () => {
    expect(() => loadKE(makeKE({ major: 5, minor: 1 }), "x")).toThrow(/newer/);
  });
});

describe("requiresNewerInterpreter", () => {
  it.each([
    [3, 3, false],
    [4, 3, false],
    [5, 0, false],
    [5, 1, true],
    [6, 0, true],
    [0x80, 0, true],
  ])("%i.%i -> %s", (major, minor, expected) => {
    expect(requiresNewerInterpreter(major, minor)).toBe(expected);
  });
});

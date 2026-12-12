import { describe, expect, it } from "vitest";

import {
  compareNames,
  isValidName,
  matchPattern,
  nameKey,
  resolvePath,
  splitPath,
} from "./path.ts";

describe("resolvePath", () => {
  it("resolves DOS paths like Win32", () => {
    expect(resolvePath(["BAKER"], "UI\\BOARD.BMP")).toEqual(["BAKER", "UI", "BOARD.BMP"]);
    expect(resolvePath(["BAKER"], "..\\MUSIC\\THEME.MID")).toEqual(["MUSIC", "THEME.MID"]);
    expect(resolvePath(["BAKER"], "a//b/./c\\")).toEqual(["BAKER", "a", "b", "c"]);
    expect(resolvePath(["BAKER"], "SAVE.  ")).toEqual(["BAKER", "SAVE"]);
  });

  it("refuses to climb above the volume root", () => {
    expect(resolvePath(["BAKER"], "..\\..\\x")).toBeNull();
    expect(resolvePath([], "..")).toBeNull();
  });

  it("splitPath rejects '..'", () => {
    expect(splitPath("A/../B")).toBeNull();
    expect(splitPath("A\\B/")).toEqual(["A", "B"]);
    expect(splitPath("")).toEqual([]);
  });
});

describe("names", () => {
  it("compares case-insensitively in NTFS order", () => {
    expect(nameKey("Save1.dat")).toBe("SAVE1.DAT");
    expect(nameKey("straße")).toBe("STRAßE");
    expect(["b", "A", "_x", "a1"].sort(compareNames)).toEqual(["A", "a1", "b", "_x"]);
  });

  it("validates Windows names", () => {
    expect(isValidName("SAVE1.DAT")).toBe(true);
    for (const bad of ["", ".", "..", "a:b", "a*", "a?", "a|b", "a\u0001"]) {
      expect(isValidName(bad)).toBe(false);
    }
  });
});

describe("matchPattern", () => {
  it.each([
    ["*.BMP", "board.bmp", true],
    ["*.BMP", "board.bmpx", false],
    ["B?ARD.*", "BOARD.BMP", true],
    ["*.*", "README", true],
    ["*", ".", true],
    ["*.", "README", true],
    ["*.", "A.TXT", false],
    ["*.", "..", true],
    ["SAVE*.DAT", "save12.dat", true],
    ["SAVE*.DAT", "save12.da", false],
    ["*a*b", "xxaYYb", true],
    ["FOO.*", "FOO", true],
  ])("%s ~ %s = %s", (pattern, name, expected) => {
    expect(matchPattern(pattern, name)).toBe(expected);
  });
});

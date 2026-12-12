import { describe, expect, it } from "vitest";

import { type FsChange, MemFS, VfsError } from "./memfs.ts";

function bytes(s: string): Uint8Array {
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function text(b: Uint8Array | null): string | null {
  return b && String.fromCharCode(...b);
}

function makeFs(): { fs: MemFS; changes: FsChange[]; tick: (t: number) => void } {
  let now = 1000;
  const fs = new MemFS({ now: () => now });
  const changes: FsChange[] = [];
  fs.subscribe((c) => changes.push(c));
  return { fs, changes, tick: (t) => (now = t) };
}

describe("MemFS", () => {
  it("stores names case-preserving and finds them case-insensitively", () => {
    const { fs } = makeFs();
    fs.writeFile("Baker/Saves/Game1.SAV", bytes("abc"), { mtime: 42 });
    expect(text(fs.readFile("BAKER\\SAVES\\game1.sav"))).toBe("abc");
    expect(fs.stat("baker/saves/GAME1.sav")).toEqual({
      name: "Game1.SAV",
      path: "Baker/Saves/Game1.SAV",
      kind: "file",
      size: 3,
      mtime: 42,
    });
    expect(fs.stat("baker")?.kind).toBe("dir");
    expect(fs.stat("nope")).toBeNull();
  });

  it("replaces files keeping the stored name and refuses folders in the way", () => {
    const { fs } = makeFs();
    fs.writeFile("A/x.txt", bytes("1"));
    fs.writeFile("a/X.TXT", bytes("22"));
    expect(fs.list("A")?.map((e) => [e.name, e.size])).toEqual([["x.txt", 2]]);
    expect(() => {
      fs.writeFile("A", bytes(""));
    }).toThrow(VfsError);
    expect(() => {
      fs.writeFile("A/x.txt/y", bytes(""));
    }).toThrow(VfsError);
    expect(() => {
      fs.writeFile("A/b?d", bytes(""));
    }).toThrow(VfsError);
    expect(() => {
      fs.writeFile("", bytes(""));
    }).toThrow(VfsError);
  });

  it("returns copies, so callers cannot change stored data", () => {
    const { fs } = makeFs();
    const data = bytes("abc");
    fs.writeFile("f", data);
    data[0] = 0;
    const read = fs.readFile("f");
    if (read) read[1] = 0;
    expect(text(fs.readFile("f"))).toBe("abc");
  });

  it("lists in NTFS order and walks depth first", () => {
    const { fs } = makeFs();
    for (const p of ["b/2", "B/1", "a", "c/d/e"]) fs.writeFile(p, bytes(""));
    expect(fs.list()?.map((e) => e.name)).toEqual(["a", "b", "c"]);
    expect([...fs.walk()].map((e) => e.path)).toEqual([
      "a",
      "b",
      "c",
      "b/1",
      "b/2",
      "c/d",
      "c/d/e",
    ]);
    expect(fs.list("a")).toBeNull();
  });

  it("mkdir behaves like CreateDirectory unless recursive", () => {
    const { fs } = makeFs();
    expect(fs.mkdir("x/y")).toBe(false);
    expect(fs.mkdir("x")).toBe(true);
    expect(fs.mkdir("X")).toBe(false);
    expect(fs.mkdir("x/y/z", { recursive: true })).toBe(true);
    expect(fs.mkdir("x/y/z", { recursive: true })).toBe(true);
    fs.writeFile("f", bytes(""));
    expect(fs.mkdir("f/g", { recursive: true })).toBe(false);
  });

  it("removes files and only empty folders unless recursive", () => {
    const { fs, changes } = makeFs();
    fs.writeFile("d/e/f", bytes("1"));
    changes.length = 0;
    expect(fs.remove("d")).toBe(false);
    expect(fs.remove("d", { recursive: true })).toBe(true);
    expect(changes).toEqual([
      { op: "delete", kind: "file", path: "d/e/f" },
      { op: "delete", kind: "dir", path: "d/e" },
      { op: "delete", kind: "dir", path: "d" },
    ]);
    expect(fs.remove("d")).toBe(false);
    expect(fs.remove("")).toBe(false);
  });

  it("renames and moves, including case-only renames", () => {
    const { fs, changes } = makeFs();
    fs.writeFile("A/one", bytes("1"));
    fs.rename("a", "a");
    fs.rename("A", "Saves/b");
    expect(text(fs.readFile("saves/B/one"))).toBe("1");
    expect(fs.stat("A")).toBeNull();
    fs.rename("saves/b/one", "saves/b/ONE");
    expect(fs.list("saves/b")?.map((e) => e.name)).toEqual(["ONE"]);
    expect(changes.at(-1)).toEqual({ op: "create", kind: "file", path: "Saves/b/ONE" });
    fs.writeFile("other", bytes(""));
    const count = changes.length;
    expect(() => {
      fs.rename("other", "SAVES");
    }).toThrow(VfsError);
    expect(() => {
      fs.rename("saves", "saves/b/inner");
    }).toThrow(VfsError);
    expect(() => {
      fs.rename("missing", "x");
    }).toThrow(VfsError);
    expect(changes).toHaveLength(count);
  });

  it("reports creates and updates to subscribers until unsubscribed", () => {
    const { fs, changes } = makeFs();
    fs.writeFile("d/f", bytes("1"));
    fs.writeFile("D/F", bytes("2"));
    expect(changes).toEqual([
      { op: "create", kind: "dir", path: "d" },
      { op: "create", kind: "file", path: "d/f" },
      { op: "update", kind: "file", path: "d/f" },
    ]);
    const seen: FsChange[] = [];
    const unsubscribe = fs.subscribe((c) => seen.push(c));
    unsubscribe();
    fs.writeFile("x", bytes(""));
    expect(seen).toEqual([]);
  });

  it("completes a change and tells the other listeners when one listener throws", () => {
    const errors: unknown[] = [];
    const fs = new MemFS({ onListenerError: (e) => errors.push(e) });
    const seen: string[] = [];
    fs.subscribe(() => {
      throw new Error("broken listener");
    });
    fs.subscribe((c) => seen.push(c.path));
    fs.writeFile("d/f", bytes("1"));
    expect(text(fs.readFile("d/f"))).toBe("1");
    expect(seen).toEqual(["d", "d/f"]);
    expect(errors.map(String)).toEqual(["Error: broken listener", "Error: broken listener"]);
  });

  it("file handles read and write at positions, growing and zero-filling", () => {
    const { fs, changes, tick } = makeFs();
    fs.writeFile("f", bytes("hello"), { mtime: 5 });
    const h = fs.openFile("F");
    expect(h).not.toBeNull();
    if (!h) return;
    const buf = new Uint8Array(10);
    expect(h.read(3, buf)).toBe(2);
    expect(text(buf.subarray(0, 2))).toBe("lo");
    expect(h.read(9, buf)).toBe(0);
    tick(77);
    changes.length = 0;
    h.write(7, bytes("!!"));
    expect(Array.from(fs.readFile("f") ?? [])).toEqual([104, 101, 108, 108, 111, 0, 0, 33, 33]);
    expect(fs.stat("f")?.mtime).toBe(77);
    expect(changes).toEqual([{ op: "update", kind: "file", path: "f" }]);
    h.write(0, new Uint8Array(1000).fill(1));
    expect(h.size).toBe(1000);
    h.truncate(2);
    h.truncate(4);
    expect(Array.from(fs.readFile("f") ?? [])).toEqual([1, 1, 0, 0]);
    expect(fs.openFile("missing")).toBeNull();
    expect(fs.openFile("")).toBeNull();
  });

  it("open handles follow moves and go quiet once their file is removed", () => {
    const { fs, changes } = makeFs();
    fs.writeFile("a/f", bytes("1"));
    const h = fs.openFile("a/f");
    if (!h) throw new Error("not opened");
    fs.rename("a", "b");
    changes.length = 0;
    h.write(0, bytes("2"));
    expect(changes).toEqual([{ op: "update", kind: "file", path: "b/f" }]);
    fs.remove("b", { recursive: true });
    changes.length = 0;
    h.write(0, bytes("3"));
    expect(changes).toEqual([]);
    expect(fs.stat("b/f")).toBeNull();
  });
});

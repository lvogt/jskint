import { describe, expect, it, vi } from "vitest";

import { type DirHandle, MemoryDir } from "./dir-handle.ts";
import { Volume } from "./volume.ts";

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const text = (b: Uint8Array | null): string | null => b && new TextDecoder().decode(b);

/** Names in a directory, recursively ("a/b"), sorted. */
async function tree(dir: DirHandle, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for await (const e of dir.values()) {
    out.push(prefix + e.name);
    if (e.kind === "directory") out.push(...(await tree(e, `${prefix}${e.name}/`)));
  }
  return out.sort();
}

describe("Volume", () => {
  it("reads chosen top-level files of a folder, loaded or not", async () => {
    const dir = new MemoryDir();
    const a = await Volume.open(dir);
    a.fs.writeFile("Baker/BAKER.EXE", bytes("exe"));
    a.fs.writeFile("Baker/MAIN.KE", bytes("ke"));
    a.fs.writeFile("Baker/SUB/X.EXE", bytes("deep"));
    await a.flush();
    const exes = (name: string): boolean => /\.exe$/i.test(name);
    const b = await Volume.open(dir);
    const read = async (): Promise<(string | null)[][]> =>
      (await b.readFiles("BAKER", exes)).map((f) => [f.name, text(f.data)]);
    expect(await read()).toEqual([["BAKER.EXE", "exe"]]);
    expect(b.isLoaded("BAKER")).toBe(false);
    await b.load("Baker");
    expect(await read()).toEqual([["BAKER.EXE", "exe"]]);
    expect(await b.readFiles("NONE", exes)).toEqual([]);
  });

  it("writes changes back and loads them with their times", async () => {
    const dir = new MemoryDir();
    const a = await Volume.open(dir);
    a.fs.writeFile("Baker/SAVES/one.sav", bytes("1"), { mtime: 1000 });
    a.fs.writeFile("top.txt", bytes("t"), { mtime: 2000 });
    await a.flush();
    expect(await tree(dir)).toEqual([
      ".jskint-meta.json",
      "Baker",
      "Baker/.jskint-meta.json",
      "Baker/SAVES",
      "Baker/SAVES/one.sav",
      "top.txt",
    ]);

    const b = await Volume.open(dir);
    expect(b.fs.stat("top.txt")?.mtime).toBe(2000); // the root is loaded at once
    expect(b.fs.stat("BAKER")).toBeNull(); // folders on demand
    expect(await b.folders()).toEqual(["Baker"]);
    expect(await b.hasFile("BAKER", "saves")).toBe(false);
    await b.load("BAKER");
    expect(b.isLoaded("baker")).toBe(true);
    expect(text(b.fs.readFile("baker/saves/ONE.SAV"))).toBe("1");
    expect(b.fs.stat("baker/saves/ONE.SAV")).toMatchObject({
      path: "Baker/SAVES/one.sav",
      mtime: 1000,
    });
    expect(b.fs.stat("Baker/.jskint-meta.json")).toBeNull();
  });

  it("flushes on its own after the delay", async () => {
    vi.useFakeTimers();
    try {
      const dir = new MemoryDir();
      const v = await Volume.open(dir, { delayMs: 500 });
      const flushed = vi.fn();
      v.onFlushed = flushed;
      v.fs.writeFile("G/a", bytes("a"));
      v.fs.writeFile("G/b", bytes("b"));
      await vi.advanceTimersByTimeAsync(499);
      expect(flushed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await v.flush();
      expect(flushed).toHaveBeenCalledTimes(1);
      expect(flushed).toHaveBeenCalledWith(["G"]);
      expect(await tree(dir)).toContain("G/b");
    } finally {
      vi.useRealTimers();
    }
  });

  it("removes deleted entries and old names of renamed ones", async () => {
    const dir = new MemoryDir();
    const v = await Volume.open(dir);
    v.fs.writeFile("G/x/one", bytes("1"));
    v.fs.writeFile("G/two", bytes("2"));
    await v.flush();
    v.fs.rename("G/two", "G/TWO");
    v.fs.remove("G/x", { recursive: true });
    await v.flush();
    expect(await tree(dir)).toEqual(["G", "G/.jskint-meta.json", "G/TWO"]);
  });

  it("reloads a folder from the directory, dropping unflushed changes", async () => {
    const dir = new MemoryDir();
    const a = await Volume.open(dir);
    const b = await Volume.open(dir);
    a.fs.writeFile("G/s", bytes("a"));
    await a.flush();
    await b.load("G");
    a.fs.writeFile("G/s", bytes("a2"));
    await a.flush();
    b.fs.writeFile("G/local", bytes("x")); // not flushed
    await b.reload("G");
    expect(text(b.fs.readFile("G/s"))).toBe("a2");
    expect(b.fs.stat("G/local")).toBeNull();
    await b.flush();
    expect(await tree(dir)).not.toContain("G/local");
  });

  it("removes a folder that was never loaded", async () => {
    const dir = new MemoryDir();
    const a = await Volume.open(dir);
    a.fs.writeFile("Old/MAIN.KE", bytes("k"));
    await a.flush();
    const b = await Volume.open(dir);
    expect(await b.hasFile("OLD", "main.ke")).toBe(true);
    const flushed = vi.fn();
    b.onFlushed = flushed;
    await b.removeFolder("old");
    expect(await tree(dir)).toEqual([]);
    expect(flushed).toHaveBeenCalledWith(["old"]);
  });

  it("does not write back what it loads", async () => {
    const dir = new MemoryDir();
    const a = await Volume.open(dir);
    a.fs.writeFile("G/f", bytes("f"));
    await a.flush();
    const b = await Volume.open(dir);
    const flushed = vi.fn();
    b.onFlushed = flushed;
    await b.load("G");
    await b.flush();
    expect(flushed).not.toHaveBeenCalled();
  });

  it("keeps changes a failed flush could not write, and writes them next time", async () => {
    const dir = new MemoryDir();
    const a = await Volume.open(dir);
    const full = vi
      .spyOn(dir, "getFileHandle")
      .mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
    a.fs.writeFile("save.dat", bytes("1"));
    await expect(a.flush()).rejects.toThrow("full");
    full.mockRestore();
    await a.flush();
    const b = await Volume.open(dir);
    expect(text(b.fs.readFile("save.dat"))).toBe("1");
  });

  it("reports failed writes of its own once, until a flush succeeds", async () => {
    const dir = new MemoryDir();
    const a = await Volume.open(dir, { delayMs: 1 });
    const onError = vi.fn();
    a.onError = onError;
    const full = vi
      .spyOn(dir, "getFileHandle")
      .mockRejectedValue(new DOMException("full", "QuotaExceededError"));
    a.fs.writeFile("one.dat", bytes("1"));
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledTimes(1);
    });
    a.fs.writeFile("two.dat", bytes("2"));
    await expect(a.flush()).rejects.toThrow("full");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onError).toHaveBeenCalledTimes(1);
    full.mockRestore();
    await a.flush();
    expect(await tree(dir)).toEqual([".jskint-meta.json", "one.dat", "two.dat"]);
  });

  it("swaps a reloaded folder in one step", async () => {
    const dir = new MemoryDir();
    const a = await Volume.open(dir);
    const b = await Volume.open(dir);
    a.fs.writeFile("MUSIC/A.MID", bytes("old"));
    await a.flush();
    await b.load("MUSIC");
    a.fs.writeFile("MUSIC/A.MID", bytes("new"));
    await a.flush();
    const reloading = b.reload("MUSIC");
    expect(text(b.fs.readFile("MUSIC/A.MID"))).toBe("old"); // still there meanwhile
    await reloading;
    expect(text(b.fs.readFile("MUSIC/A.MID"))).toBe("new");
  });
});

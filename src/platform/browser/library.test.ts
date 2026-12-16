import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportEntry } from "../../core/vfs/install.ts";
import { zipEntries } from "./import.ts";
import { Library } from "./library.ts";

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

const file = (path: string, data: string): ImportEntry => ({
  path,
  kind: "file",
  mtime: 1000,
  read: () => Promise.resolve(bytes(data)),
});

describe("importSaves", () => {
  let library: Library;

  beforeEach(async () => {
    // no OPFS in Node: the library stays in memory, and says so
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    library = await Library.open();
    error.mockRestore();
    library.appData.fs.writeFile("BAKER/OLD.SAV", bytes("old"));
  });

  const saves = (): string[] => [...library.appData.fs.walk(["BAKER"])].map((e) => e.path).sort();

  it("replaces the saves with an exported zip", async () => {
    const zip = await library.exportSaves("BAKER");
    library.appData.fs.writeFile("BAKER/NEW.SAV", bytes("new"));
    expect(await library.importSaves("Baker", zipEntries(zip ?? new Uint8Array()))).toBe(1);
    expect(saves()).toEqual(["BAKER/OLD.SAV"]);
  });

  it("takes a zip without the game folder", async () => {
    const entries = [file("A.SAV", "a"), file("SUB/B.SAV", "b")];
    expect(await library.importSaves("BAKER", entries)).toBe(2);
    expect(saves()).toEqual(["BAKER/A.SAV", "BAKER/SUB", "BAKER/SUB/B.SAV"]);
  });

  it("refuses another game's zip and keeps the saves", async () => {
    library.appData.fs.writeFile("WATSON/W.SAV", bytes("w"));
    const zip = await library.exportSaves("WATSON");
    await expect(library.importSaves("BAKER", zipEntries(zip ?? new Uint8Array()))).rejects.toThrow(
      "The zip holds the folder WATSON, not BAKER",
    );
    expect(saves()).toEqual(["BAKER/OLD.SAV"]);
  });

  it("refuses a zip of several games", async () => {
    const entries = [file("BAKER/A.SAV", "a"), file("WATSON/W.SAV", "w")];
    await expect(library.importSaves("BAKER", entries)).rejects.toThrow("BAKER, WATSON");
    expect(saves()).toEqual(["BAKER/OLD.SAV"]);
  });
});

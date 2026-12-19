import { describe, expect, it } from "vitest";

import {
  findEksRoot,
  type ImportEntry,
  ImportError,
  importInstall,
  listGames,
  zipImportEntries,
} from "./install.ts";
import { MemFS } from "./memfs.ts";
import { listOverlay } from "./overlay.ts";
import { writeZip, ZipArchive } from "./zip.ts";

const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

function entries(files: Record<string, [string, number]>): ImportEntry[] {
  return Object.entries(files).map(([path, [content, mtime]]) => ({
    path,
    kind: path.endsWith("/") ? "dir" : "file",
    mtime,
    read: () => Promise.resolve(enc(content)),
  }));
}

describe("findEksRoot", () => {
  it("is the parent of the shallowest game folder", () => {
    expect(findEksRoot(["BAKER/MAIN.KE", "MUSIC/X.MID"])).toEqual([]);
    expect(findEksRoot(["EKS/BAKER/main.ke", "EKS/BAKER/OLD/MAIN.KE"])).toEqual(["EKS"]);
    expect(findEksRoot(["x/CommonUI/DEFAULT.UI"])).toEqual(["x"]);
    expect(findEksRoot(["MAIN.KE", "fonts"])).toBe("game");
    expect(findEksRoot(["readme.txt", "MUSIC"])).toBeNull();
  });
});

describe("importInstall", () => {
  it("imports an EKS folder from a zip and finds its games", async () => {
    const zip = ZipArchive.open(
      await writeZip([
        { path: "EKS/", mtime: 1 },
        { path: "EKS/CommonUI/DEFAULT.UI", data: enc("ui"), mtime: 10 },
        { path: "EKS/MUSIC/THEME.MID", data: enc("m"), mtime: 10 },
        { path: "EKS/BAKER/MAIN.KE", data: enc("ke"), mtime: 10 },
        { path: "EKS/BAKER/IMAGES/", mtime: 10 },
        { path: "readme.txt", data: enc("r"), mtime: 10 },
        { path: "__MACOSX/EKS/._MAIN.KE", data: enc("junk"), mtime: 10 },
      ]),
    );
    const install = new MemFS();
    const report = await importInstall(install, zipImportEntries(zip));
    expect(report.games).toEqual(["BAKER"]);
    expect(report.written).toEqual(["CommonUI/DEFAULT.UI", "MUSIC/THEME.MID", "BAKER/MAIN.KE"]);
    expect(report.ignored).toEqual(["EKS", "readme.txt"]);
    expect(install.stat("baker/images")?.kind).toBe("dir");
    expect(install.stat("BAKER/MAIN.KE")?.mtime).toBe(10);
    expect(listGames(install)).toEqual([{ name: "BAKER", mtime: 10 }]);
  });

  it("merges separate imports, newer files winning", async () => {
    const install = new MemFS();
    await importInstall(
      install,
      entries({ "SHERLOCK/MAIN.KE": ["s", 10], "MUSIC/A.MID": ["old", 10] }),
    );
    const report = await importInstall(
      install,
      entries({ "WATSON/MAIN.KE": ["w", 10], "MUSIC/A.MID": ["new", 20], "music/b.mid": ["b", 5] }),
    );
    expect(report.written).toEqual(["WATSON/MAIN.KE", "MUSIC/A.MID", "MUSIC/b.mid"]);
    const again = await importInstall(
      install,
      entries({ "MUSIC/A.MID": ["older", 15], "Watson/MAIN.KE": ["w", 10] }),
    );
    expect(again.keptExisting).toEqual(["MUSIC/A.MID", "WATSON/MAIN.KE"]);
    expect(again.games).toEqual(["WATSON"]);
    expect(listGames(install).map((g) => g.name)).toEqual(["SHERLOCK", "WATSON"]);
  });

  it("needs a name for the content of a single game folder", async () => {
    const source = entries({ "MAIN.KE": ["ke", 1], "tone.wav": ["w", 1] });
    await expect(importInstall(new MemFS(), source)).rejects.toThrow(ImportError);
    const install = new MemFS();
    const report = await importInstall(install, source, { gameName: "SAMPLE1" });
    expect(report.games).toEqual(["SAMPLE1"]);
    expect(install.stat("SAMPLE1/tone.wav")).not.toBeNull();
    await expect(importInstall(new MemFS(), entries({ "a.txt": ["", 1] }))).rejects.toThrow(
      ImportError,
    );
  });

  it("ignores unusable names and folder/file clashes", async () => {
    const install = new MemFS();
    install.writeFile("G/IMAGES", enc("a file"));
    const report = await importInstall(
      install,
      entries({
        "G/MAIN.KE": ["", 1],
        "G/IMAGES/X.BMP": ["", 1],
        "G/../escape": ["", 1],
        "G/bad|name": ["", 1],
      }),
    );
    expect(report.ignored).toEqual(["G/IMAGES/X.BMP", "G/../escape", "G/bad|name"]);
  });
});

describe("importInstall of games that do not run", () => {
  it("leaves them out and imports the other games", async () => {
    const install = new MemFS();
    const report = await importInstall(
      install,
      entries({
        "EKS/HLB/MAIN.KE": ["h", 1],
        "EKS/hlb/HELP.TXT": ["h", 1],
        "EKS/BAKER/MAIN.KE": ["b", 1],
        "EKS/MUSIC/A.MID": ["m", 1],
      }),
    );
    expect(report.games).toEqual(["BAKER"]);
    expect(report.refused).toEqual(["His Last Bow"]);
    expect(report.written).toEqual(["BAKER/MAIN.KE", "MUSIC/A.MID"]);
    expect(install.stat("HLB")).toBeNull();
  });

  it("imports nothing if no other game is left", async () => {
    const install = new MemFS();
    const only = entries({ "EKS/HLB/MAIN.KE": ["h", 1], "EKS/MUSIC/A.MID": ["m", 1] });
    await expect(importInstall(install, only)).rejects.toThrow(
      new ImportError("His Last Bow does not run in JSKINT"),
    );
    const folder = entries({ "MAIN.KE": ["h", 1] });
    await expect(importInstall(install, folder, { gameName: "HLB" })).rejects.toThrow(ImportError);
    expect(install.list()).toEqual([]);
  });
});

describe("importInstall with failing entries", () => {
  it("imports the rest and reports what failed", async () => {
    const install = new MemFS();
    install.writeFile("G/DATA", enc("a file"));
    const source: ImportEntry[] = [
      ...entries({ "G/MAIN.KE": ["ke", 1], "g/main.ke": ["ke", 1], "G/A.BMP": ["a", 1] }),
      { path: "G/MAIN.KE/", kind: "dir", mtime: 1, read: () => Promise.resolve(enc("")) },
      {
        path: "G/LOCKED.BMP",
        kind: "file",
        mtime: 1,
        read: () => Promise.reject(new Error("Encrypted entry: G/LOCKED.BMP")),
      },
      ...entries({ "G/DATA/SUB/X.BMP": ["x", 1], "G/Z.BMP": ["z", 1] }),
    ];
    const report = await importInstall(install, source);
    expect(report.games).toEqual(["G"]); // once, and only for MAIN.KE files
    expect(report.failed.map((f) => f.path)).toEqual(["G/LOCKED.BMP", "G/DATA/SUB/X.BMP"]);
    expect(report.failed[0]?.error).toMatch(/Encrypted/);
    expect(report.written).toEqual(["G/MAIN.KE", "G/A.BMP", "G/Z.BMP"]);
    expect(install.stat("G/Z.BMP")).not.toBeNull();
  });
});

describe("listOverlay", () => {
  it("merges program and AppData entries, AppData winning", () => {
    const install = new MemFS();
    const userData = new MemFS();
    install.writeFile("BAKER/MAIN.KE", enc("ke"), { mtime: 1 });
    install.writeFile("BAKER/BAKER.CFG", enc("cfg"), { mtime: 1 });
    userData.writeFile("baker/baker.cfg", enc("user cfg"), { mtime: 2 });
    userData.writeFile("baker/SAVE1.SAV", enc("s"), { mtime: 3 });
    const list = listOverlay(install, userData, "Baker");
    expect(list?.map((e) => [e.name, e.effective.size, !!e.program, !!e.appData])).toEqual([
      ["baker.cfg", 8, true, true],
      ["MAIN.KE", 2, true, false],
      ["SAVE1.SAV", 1, false, true],
    ]);
    expect(listOverlay(install, userData, "")?.map((e) => e.name)).toEqual(["baker"]);
    expect(listOverlay(install, userData, "nope")).toBeNull();
    expect(listOverlay(install, userData, "../x")).toBeNull();
  });
});

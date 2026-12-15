import { describe, expect, it } from "vitest";

import { icnsIcon } from "../icns.ts";
import { ImportError, importInstall, zipImportEntries } from "./install.ts";
import { macAppContents, macAppName } from "./mac-app.ts";
import { MemFS } from "./memfs.ts";
import { writeZip, ZipArchive } from "./zip.ts";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const T = 1_750_000_000;

/** The start of a PNG of a size (signature, IHDR length, type, width, height). */
function png(size: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, size);
  new DataView(b.buffer).setUint32(20, size);
  return b;
}

function icns(chunks: [type: string, data: Uint8Array][]): Uint8Array {
  const parts = chunks.map(([type, data]) => {
    const c = new Uint8Array(8 + data.length);
    c.set(enc(type));
    new DataView(c.buffer).setUint32(4, c.length);
    c.set(data, 8);
    return c;
  });
  const total = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  out.set(enc("icns"));
  new DataView(out.buffer).setUint32(4, total);
  let at = 8;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const ke = (major: number): Uint8Array =>
  Uint8Array.from([...enc("KASMB"), 0, major, 3, ...new Array<number>(12).fill(0)]);

const plist = (name: string): string =>
  `<?xml version="1.0"?><plist><dict><key>CFBundleName</key><string>x</string>` +
  `<key>EKSGameName</key>\n\t<string>${name}</string></dict></plist>`;

async function app(files: Record<string, Uint8Array | string>): Promise<ZipArchive> {
  return ZipArchive.open(
    await writeZip(
      Object.entries(files).map(([path, data]) => ({
        path,
        data: typeof data === "string" ? enc(data) : data,
        mtime: T,
      })),
    ),
  );
}

describe("icnsIcon", () => {
  it("picks the smallest PNG of at least the wanted size, else the largest", () => {
    const file = icns([
      ["ic07", png(128)],
      ["ic04", new Uint8Array(16)], // a raw bitmap: skipped
      ["ic13", png(256)],
      ["ic10", png(1024)],
    ]);
    expect(icnsIcon(file)?.width).toBe(256);
    expect(icnsIcon(file, 100)?.width).toBe(128);
    expect(icnsIcon(file, 2000)?.width).toBe(1024);
    expect(icnsIcon(icns([["ic04", new Uint8Array(16)]]))).toBeNull();
    expect(icnsIcon(enc("not an icon"))).toBeNull();
  });
});

describe("macAppContents", () => {
  const A = "Watson's Map SHAR.app/Contents";

  it("installs the resources as the game, MUSIC and CommonUI as the shared folders", async () => {
    const zip = await app({
      [`${A}/Info.plist`]: plist("Watson&apos;s Map"),
      [`${A}/MacOS/Watson's Map SHAR`]: "binary",
      [`${A}/Resources/MAIN.KE`]: ke(4),
      [`${A}/Resources/HELP`]: "help",
      [`${A}/Resources/PUZZLES/EK01.PRE`]: "p",
      [`${A}/Resources/MUSIC/A.MID`]: "mid",
      [`${A}/Resources/CommonUI/DEFAULT.UI`]: "ui",
      [`${A}/Resources/Base.lproj/MainMenu.nib`]: "nib",
      [`${A}/Resources/Assets.car`]: "car",
      [`${A}/Resources/AppIcon.icns`]: icns([["ic13", png(256)]]),
    });
    const source = zipImportEntries(zip);
    expect(macAppName(source)).toBe("Watson's Map SHAR.app");
    const { game, entries } = await macAppContents(source);
    expect([game.title, game.folder, game.icon?.width]).toEqual(["Watson's Map", "WATSON", 256]);
    const install = new MemFS();
    const report = await importInstall(install, entries);
    expect(report.games).toEqual(["WATSON"]);
    const files = [...install.walk()].filter((e) => e.kind === "file").map((e) => e.path);
    expect(files.sort()).toEqual([
      "CommonUI/DEFAULT.UI",
      "Music/A.MID",
      "WATSON/HELP",
      "WATSON/MAIN.KE",
      "WATSON/PUZZLES/EK01.PRE",
    ]);
    expect(install.stat(["WATSON", "HELP"])?.mtime).toBe(T);
  });

  it.each([
    ["Baker Street", "BAKER"],
    ["Dinner With Moriarty", "Moriarty"],
    ["MESH Hero's Hearts", "HH"], // the Mac apps' names, from kaser.com
    ["Mrs. Hudson", "MH"],
    ["Sherlock7", "Sherlock7"],
  ])("puts %s into its Windows folder %s", async (name, folder) => {
    const zip = await app({
      "X.app/Contents/Info.plist": plist(name),
      "X.app/Contents/Resources/MAIN.KE": ke(4),
    });
    expect((await macAppContents(zipImportEntries(zip))).game.folder).toBe(folder);
  });

  it("names unknown games after their title and refuses KINT 6 games", async () => {
    const unknown = await macAppContents(
      zipImportEntries(
        await app({ "New Game.app/Contents/Resources/MAIN.KE": ke(4) }), // no Info.plist
      ),
    );
    expect([unknown.game.title, unknown.game.folder, unknown.game.icon]).toEqual([
      "New Game",
      "NEWGAME",
      null,
    ]);
    const kint6 = zipImportEntries(await app({ "S.app/Contents/Resources/MAIN.KE": ke(35) }));
    await expect(macAppContents(kint6)).rejects.toThrow(ImportError);
    await expect(macAppContents(kint6)).rejects.toThrow(/KINT 6/);
  });

  it("finds an app in a folder, e.g. one an unzipping tool made", async () => {
    const zip = await app({
      "WatsonsMapDEMO/Watson's Map DEMO.app/Contents/Info.plist": plist(" "), // blank
      "WatsonsMapDEMO/Watson's Map DEMO.app/Contents/Resources/MAIN.KE": ke(4),
      "WatsonsMapDEMO/Watson's Map DEMO.app/Contents/Resources/MUSIC/A.MID": "mid",
    });
    const source = zipImportEntries(zip);
    expect(macAppName(source)).toBe("WatsonsMapDEMO/Watson's Map DEMO.app");
    const { game, entries } = await macAppContents(source);
    expect([game.title, game.folder]).toEqual(["Watson's Map", "WATSON"]);
    const install = new MemFS();
    await importInstall(install, entries);
    const files = [...install.walk()].filter((e) => e.kind === "file").map((e) => e.path);
    expect(files.sort()).toEqual(["Music/A.MID", "WATSON/MAIN.KE"]);
  });

  it("calls a too short MAIN.KE damaged", async () => {
    const zip = await app({ "S.app/Contents/Resources/MAIN.KE": "KASMB" });
    await expect(macAppContents(zipImportEntries(zip))).rejects.toThrow(/damaged/);
  });

  it("is not fooled by zips of installed games", async () => {
    const zip = await app({ "BAKER/MAIN.KE": ke(4) });
    expect(macAppName(zipImportEntries(zip))).toBeNull();
    await expect(macAppContents(zipImportEntries(zip))).rejects.toThrow(ImportError);
  });
});

import { describe, expect, it } from "vitest";

import { importInstall } from "./install.ts";
import {
  decryptEpk,
  epkKey,
  installerContents,
  InstallerError,
  isKaserInstaller,
  licensedSeed,
  parseSetupCtl,
  SHAREWARE_SEED,
} from "./kaser-installer.ts";
import { MemFS } from "./memfs.ts";
import { SevenZipArchive } from "./seven-zip.ts";
import { writeZip, ZipArchive } from "./zip.ts";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const T = 1_150_000_000; // 2006

/** An .EPK: a zip of `files`, encrypted with `seed`. */
async function epk(files: Record<string, string>, seed: number): Promise<Uint8Array> {
  const zip = await writeZip(
    Object.entries(files).map(([path, text]) => ({ path, data: enc(text), mtime: T })),
  );
  return decryptEpk(zip, seed);
}

async function installer(ctl: string, packages: Record<string, Uint8Array>): Promise<ZipArchive> {
  return ZipArchive.open(
    await writeZip([
      { path: "SETUP.EXE", data: enc("MZ setup"), mtime: T },
      { path: "SETUP.CTL", data: enc(ctl), mtime: T },
      ...Object.entries(packages).map(([path, data]) => ({ path, data, mtime: T })),
    ]),
  );
}

const BAKER_CTL = [
  "#26695827 LL",
  "",
  "L06=Baker Street",
  " V=100",
  " F=BAKER",
  " Z=bsl.epk",
  " C=setup.exe=eks0.ebk",
  " C=missing.txt=missing.txt",
  " M=baker.exe=Baker Street",
  "",
].join("\r\n");

describe("EPK encryption", () => {
  it("derives the key like SETUP.EXE (MS LCG high words)", () => {
    // the first key words of every shareware package
    expect(Array.from(epkKey(SHAREWARE_SEED).subarray(0, 6))).toEqual([
      0x6e, 0xe2, 0x24, 0xf3, 0x6f, 0x38,
    ]);
    expect(licensedSeed(6)).toBe(0x8);
    expect(licensedSeed(0x0b)).toBe(0x10020);
    expect(licensedSeed(63)).toBe(0x80010000);
  });

  it("is its own inverse, repeating every 256 bytes", () => {
    const data = Uint8Array.from({ length: 600 }, (_, i) => i * 7);
    const once = decryptEpk(data, 0x1234);
    expect((once[0] ?? 0) ^ (data[0] ?? 0)).toBe((once[256] ?? 0) ^ (data[256] ?? 0));
    expect(decryptEpk(once, 0x1234)).toEqual(data);
  });
});

describe("parseSetupCtl", () => {
  it("reads games and their commands", () => {
    expect(parseSetupCtl(BAKER_CTL)).toEqual([
      {
        licensed: true,
        index: 6,
        title: "Baker Street",
        version: 100,
        commands: [
          { op: "folder", folder: "BAKER" },
          { op: "unpack", epk: "bsl.epk" },
          { op: "copy", from: "setup.exe", to: "eks0.ebk" },
          { op: "copy", from: "missing.txt", to: "missing.txt" },
          { op: "shortcut", exe: "baker.exe", name: "Baker Street" },
        ],
      },
    ]);
  });

  it("reads several games, indexes and unknown commands", () => {
    const games = parseSetupCtl("#0 SS\n\nS0=A 1.0\n F=A\n X=?\n Z=a.epk\nLB=B\n F=B\n");
    expect(games.map((g) => [g.licensed, g.index, g.title, g.commands.length])).toEqual([
      [false, 0, "A 1.0", 2],
      [true, 11, "B", 1],
    ]);
  });

  it("reads indexes in base 32, like SETUP.EXE", () => {
    const ctl = ["S0J=Falling Hero", "S0@=Reichenbach Falls", "S0I=?", " F=X", "L11=Jonah's"];
    expect(parseSetupCtl(ctl.join("\r\n")).map((g) => [g.index, g.title, g.commands])).toEqual([
      [18, "Falling Hero", []],
      [31, "Reichenbach Falls", []], // not F=X: that belongs to the invalid S0I
      [33, "Jonah's", []],
    ]);
  });
});

describe("installerContents", () => {
  it("installs a licensed game, the copies and the shared packages", async () => {
    const zip = await installer(BAKER_CTL, {
      "BSL.EPK": await epk({ "MAIN.KE": "ke", "PUZZLES/P1": "p" }, licensedSeed(6)),
      "MUSIC.EPK": await epk({ "A.MID": "mid" }, SHAREWARE_SEED),
      "COMMONUI.EPK": await epk({ "DEFAULT.UI": "ui" }, SHAREWARE_SEED),
    });
    expect(isKaserInstaller(zip)).toBe(true);
    const { games, entries } = await installerContents(zip);
    expect(games).toEqual([
      { title: "Baker Street", folder: "BAKER", licensed: true, exe: "baker.exe" },
    ]);
    const install = new MemFS();
    const report = await importInstall(install, entries);
    expect(report.games).toEqual(["BAKER"]);
    expect(report.failed).toEqual([]);
    const text = (p: string[]): string =>
      new TextDecoder().decode(install.readFile(p) ?? undefined);
    expect(text(["BAKER", "MAIN.KE"])).toBe("ke");
    expect(text(["BAKER", "PUZZLES", "P1"])).toBe("p");
    expect(text(["BAKER", "EKS0.EBK"])).toBe("MZ setup");
    expect(install.stat(["BAKER", "MISSING.TXT"])).toBeNull();
    expect(text(["Music", "A.MID"])).toBe("mid");
    expect(text(["CommonUI", "DEFAULT.UI"])).toBe("ui");
    expect(install.stat(["BAKER", "MAIN.KE"])?.mtime).toBe(T);
  });

  it("prefers the licensed game and skips games whose packages are missing", async () => {
    const ctl = "S1=Game\n F=G\n Z=gs.epk\nL1=Game\n F=G\n Z=gl.epk\nS2=Other\n F=O\n Z=os.epk\n";
    const zip = await installer(ctl, {
      "GS.EPK": await epk({ "MAIN.KE": "shareware" }, SHAREWARE_SEED),
      "GL.EPK": await epk({ "MAIN.KE": "full" }, licensedSeed(1)),
    });
    const { games, entries } = await installerContents(zip);
    expect(games.map((g) => [g.folder, g.licensed])).toEqual([["G", true]]);
    const install = new MemFS();
    await importInstall(install, entries);
    expect(new TextDecoder().decode(install.readFile(["G", "MAIN.KE"]) ?? undefined)).toBe("full");
  });

  it("reads installers packed with 7-Zip", async () => {
    // SETUP.CTL, SETUP.EXE and SHS.EPK (a MAIN.KE), packed by 7-Zip 26
    const bytes = Buffer.from(
      "N3q8ryccAATg+65qTQEAAAAAAAAiAAAAAAAAAD3r2wDgANIAz10AEYwAJRBw1dHR6SrQEz3ij5ZiHky8d+sx4Oit" +
        "2GwbCz3Eet83PR4KfC8rGuN5TVttFsY0TyX45FtQMJVcFrlVKVMDeyv6cjIba0SbAfB/JKcugnciaiy65oPlaw4L" +
        "8KKIheEDf4sGEZsljePIaDIKY1pXClWCf2n8EjNQEXjiMMx01oPileLhq/n8rUVT9IQRSfL192SM48b4Ajt0sv/i" +
        "ll4qNwtHaGLxP6mcNG5MsUjXT1i0H/o6PAhT92UGCzmu8FRc/8iVU4Htgxh5ex4AAAAAgTMHrg/VMZT61yTT/rNw" +
        "GIFAHj5ky/73wzShCpWtROWe7nI1Pp5hXc5wVkYggMQxaebJbq2Nc5kHe4cH+MSqOadNQ5Xezi96QnTxCG5rn6OW" +
        "a3qSle83uQYxIdtc2FTnmXjwu4p6J7SnQgxkLubZ06FAAAAXBoDXAQl2AAcLAQABIwMBAQVdABAAAAyAqgoB/5JQ" +
        "nQAA",
      "base64",
    );
    const archive = SevenZipArchive.open(new Uint8Array(bytes));
    expect(isKaserInstaller(archive)).toBe(true);
    const { games, entries } = await installerContents(archive);
    expect(games).toEqual([{ title: "Sherlock", folder: "Sherlock", licensed: false }]);
    const install = new MemFS();
    expect((await importInstall(install, entries)).failed).toEqual([]);
    const text = (name: string): string =>
      new TextDecoder().decode(install.readFile(["Sherlock", name]) ?? undefined);
    expect([text("MAIN.KE"), text("EKS0.EBK")]).toEqual(["ke", "MZ setup"]);
  });

  it("leaves out KINT 6 games, refusing an installer with nothing else", async () => {
    const kint6 = "KASMB\0#\x01"; // needs KINT 35.1 (the NULLPTR marker of KINT 6)
    const ctl = "S1=New\n F=N\n Z=n.epk\n";
    const packages = { "N.EPK": await epk({ "MAIN.KE": kint6, "A.TXT": "a" }, SHAREWARE_SEED) };
    await expect(installerContents(await installer(ctl, packages))).rejects.toThrow(
      /New needs a newer KINT .*KINT 6 games do not run$/,
    );
    const both = await installer(`${ctl}S2=Old\n F=O\n Z=o.epk\n`, {
      ...packages,
      "O.EPK": await epk({ "MAIN.KE": "KASMB\0\x05\0" }, SHAREWARE_SEED),
    });
    const { games, entries } = await installerContents(both);
    expect(games.map((g) => g.title)).toEqual(["Old"]);
    expect(entries.map((e) => e.path)).toEqual(["EKS/O", "EKS/O/MAIN.KE"]);
  });

  it("rejects installers without games and packages it cannot decrypt", async () => {
    await expect(installerContents(await installer("S0=X\n F=X\n Z=x.epk\n", {}))).rejects.toThrow(
      InstallerError,
    );
    const wrongKey = await installer("S0=X\n F=X\n Z=x.epk\n", {
      "X.EPK": await epk({ "MAIN.KE": "ke" }, 0x999),
    });
    await expect(installerContents(wrongKey)).rejects.toThrow(/x\.epk: unknown package encryption/);
    const plainZip = ZipArchive.open(
      await writeZip([{ path: "MAIN.KE", data: enc("ke"), mtime: T }]),
    );
    expect(isKaserInstaller(plainZip)).toBe(false);
    await expect(installerContents(plainZip)).rejects.toThrow(/not a Kaser installer/);
  });

  it("rejects folder names with separators and damaged packages", async () => {
    for (const folder of ["../X", "A\\B", "A/B"]) {
      const zip = await installer(`S0=X\n F=${folder}\n Z=x.epk\n`, {
        "X.EPK": await epk({ "MAIN.KE": "ke" }, SHAREWARE_SEED),
      });
      await expect(installerContents(zip)).rejects.toThrow(/Bad folder name/);
    }
    const copy = await installer("S0=X\n F=X\n Z=x.epk\n C=setup.exe=../up.exe\n", {
      "X.EPK": await epk({ "MAIN.KE": "ke" }, SHAREWARE_SEED),
    });
    const { entries } = await installerContents(copy);
    expect(entries.map((e) => e.path)).not.toContain("EKS/X/../up.exe");
    const valid = await epk({ "MAIN.KE": "ke" }, SHAREWARE_SEED);
    const damaged = decryptEpk(decryptEpk(valid, SHAREWARE_SEED).slice(0, 40), SHAREWARE_SEED);
    const broken = await installer("S0=X\n F=X\n Z=x.epk\n", { "X.EPK": damaged });
    await expect(installerContents(broken)).rejects.toThrow(/x\.epk is damaged/);
  });
});

// Kaser's Windows installers (not in git): every .exe in vendor/evs-installer (or
// JSKINT_INSTALLERS) installs at least one game with a MAIN.KE; bs100.exe (Baker Street,
// licensed) installs exactly the files of the installed full version in BAKER-FULL.zip
// (games/ or JSKINT_GAMES), when that is there too.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { importInstall } from "../../src/core/vfs/install.ts";
import { installerContents, isKaserInstaller } from "../../src/core/vfs/kaser-installer.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { nameKey } from "../../src/core/vfs/path.ts";
import { ZipArchive } from "../../src/core/vfs/zip.ts";

const dir = process.env["JSKINT_INSTALLERS"] ?? "vendor/evs-installer";
const installers = existsSync(dir) ? readdirSync(dir).filter((f) => /\.exe$/i.test(f)) : [];
const bakerFull = join(process.env["JSKINT_GAMES"] ?? "games", "BAKER-FULL.zip");

async function install(file: string): Promise<{ fs: MemFS; games: string[]; licensed: boolean[] }> {
  const zip = ZipArchive.open(readFileSync(join(dir, file)));
  expect(isKaserInstaller(zip)).toBe(true);
  const contents = await installerContents(zip);
  const fs = new MemFS();
  const report = await importInstall(fs, contents.entries);
  expect(report.failed).toEqual([]);
  return { fs, games: report.games, licensed: contents.games.map((g) => g.licensed) };
}

describe.skipIf(installers.length === 0)("Kaser installers", () => {
  it.each(installers)("%s installs its game", async (file) => {
    const { fs, games } = await install(file);
    expect(games.length).toBeGreaterThan(0);
    for (const game of games) expect(fs.stat([game, "MAIN.KE"])?.kind).toBe("file");
    expect(fs.stat(["Music"])?.kind).toBe("dir");
  });

  it.skipIf(!installers.some((f) => nameKey(f) === "BS100.EXE") || !existsSync(bakerFull))(
    "bs100.exe installs the licensed Baker Street files",
    async () => {
      const { fs, games, licensed } = await install("bs100.exe");
      expect([games, licensed]).toEqual([["BAKER"], [true]]);
      const full = ZipArchive.open(readFileSync(bakerFull));
      let compared = 0;
      for (const entry of full.entries) {
        const path = entry.name.split("/");
        if (entry.isDirectory || path[0] !== "BAKER" || /\.(CFG|CSV|CTL)$/i.test(entry.name)) {
          continue; // written by the game or by an uninstall-aware SETUP.EXE
        }
        const ours = fs.readFile(path);
        const theirs = await full.read(entry);
        expect(ours && Buffer.compare(ours, theirs) === 0, entry.name).toBe(true);
        compared++;
      }
      expect(compared).toBeGreaterThan(60);
    },
  );
});

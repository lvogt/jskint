// Imports the user's own game archives (gitignored `games/*.zip`, or the folder in
// JSKINT_GAMES) and opens every game's MAIN.KE through the KINT file layer.
// Skipped when there are none.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";

import { DIR_GAME, O_RDBIN, SEEK_END, SEEK_SET } from "../../src/core/constants.ts";
import { loadKE } from "../../src/core/ke.ts";
import {
  findEksRoot,
  importInstall,
  listGames,
  zipImportEntries,
} from "../../src/core/vfs/install.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { ZipArchive } from "../../src/core/vfs/zip.ts";

const dir = process.env["JSKINT_GAMES"] ?? "games";
const zips = existsSync(dir) ? readdirSync(dir).filter((f) => /\.zip$/i.test(f)) : [];

describe.skipIf(zips.length === 0)(`game archives in ${dir}`, () => {
  it.each(zips)("%s imports and its games load MAIN.KE", async (file) => {
    const zip = ZipArchive.open(readFileSync(join(dir, file)));
    const entries = zipImportEntries(zip);
    const single = findEksRoot(entries.map((e) => e.path)) === "game";
    const install = new MemFS();
    const report = await importInstall(install, entries, {
      ...(single && { gameName: basename(file, ".zip").toUpperCase() }),
    });
    expect(report.games.length).toBeGreaterThan(0);
    expect(listGames(install).map((g) => g.name)).toEqual(expect.arrayContaining(report.games));

    for (const game of report.games) {
      const files = new KFiles({ install, userData: new MemFS(), game });
      const fd = files.open("MAIN.KE", O_RDBIN, DIR_GAME);
      expect(fd).toBeGreaterThan(0);
      const size = files.seek(fd, 0, SEEK_END);
      files.seek(fd, 0, SEEK_SET);
      const data = new Uint8Array(size);
      expect(files.read(fd, data)).toBe(size);
      files.close(fd);
      expect(() => loadKE(data, "MAIN.KE")).not.toThrow();
    }
  });
});

// The games of Kaser installers start. Those of old ones (2004, KINT 2) ask GETFONT to fit
// text into a height of 0, which KINT 5.0 reads as a font number: watson.exe and
// moriarty.exe (vendor/evs-installer or JSKINT_INSTALLERS). Sherlock 6's installer is packed
// with 7-Zip: vendor/sherlock-6.exe. All are the user's own.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import { BoxSysFontRenderer } from "../../src/core/gfx/sysfont-box.ts";
import {
  type ClientArea,
  type Platform,
  Program,
  type RunResult,
} from "../../src/core/program/program.ts";
import { NullHost } from "../../src/core/sys/host.ts";
import { importInstall } from "../../src/core/vfs/install.ts";
import { installerContents } from "../../src/core/vfs/kaser-installer.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { isSevenZip, SevenZipArchive } from "../../src/core/vfs/seven-zip.ts";
import { ZipArchive } from "../../src/core/vfs/zip.ts";

const dir = process.env["JSKINT_INSTALLERS"] ?? "vendor/evs-installer";

class HeadlessPlatform extends NullHost implements Platform {
  clientArea(): ClientArea {
    return { w: 1100, h: 762, state: "restored" };
  }
}

it.each([
  [join(dir, "watson.exe"), "Watson"],
  [join(dir, "moriarty.exe"), "Moriarty"],
  ["vendor/sherlock-6.exe", "Sherlock"],
])("%s starts", async (path, game) => {
  if (!existsSync(path)) return;
  const bytes = readFileSync(path);
  const archive = isSevenZip(bytes) ? SevenZipArchive.open(bytes) : ZipArchive.open(bytes);
  const install = new MemFS();
  await importInstall(install, (await installerContents(archive)).entries);
  const platform = new HeadlessPlatform();
  const program = new Program({
    files: new KFiles({ install, userData: new MemFS(), game }),
    platform,
    jpeg: { decode: () => null },
    sysFontRenderer: new BoxSysFontRenderer(),
  });
  let result: RunResult;
  do {
    result = program.run(50);
    if (result.state === "sleeping") platform.time = result.until;
    else if (result.state === "flushing") program.takePainted();
  } while (result.state !== "waiting" && result.state !== "ended");
  expect(result).toEqual({ state: "waiting" }); // for the player's name
});

// The games of old Kaser installers (2004, KINT 2) start: they ask GETFONT to fit text into
// a height of 0, which KINT 5.0 reads as a font number. Needs the user's installers
// (vendor/evs-installer or JSKINT_INSTALLERS): watson.exe and moriarty.exe.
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
import { ZipArchive } from "../../src/core/vfs/zip.ts";

const dir = process.env["JSKINT_INSTALLERS"] ?? "vendor/evs-installer";

class HeadlessPlatform extends NullHost implements Platform {
  clientArea(): ClientArea {
    return { w: 1100, h: 762, state: "restored" };
  }
}

it.each([
  ["watson.exe", "Watson"],
  ["moriarty.exe", "Moriarty"],
])("%s starts", async (file, game) => {
  const path = join(dir, file);
  if (!existsSync(path)) return;
  const install = new MemFS();
  await importInstall(
    install,
    (await installerContents(ZipArchive.open(readFileSync(path)))).entries,
  );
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

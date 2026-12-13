// Regression: Dinner with Moriarty (shareware) crashed with a MemoryFault when quitting after
// printing from its help: the quit handler reads a dword just past the end of the .KE memory
// (harmless in C, see KE_SLACK). Needs the user's MORIARTY-SW.zip (games/ or JSKINT_GAMES).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import type { DecodedImage } from "../../src/core/gfx/jpeg.ts";
import { BoxSysFontRenderer } from "../../src/core/gfx/sysfont-box.ts";
import {
  type ClientArea,
  type Platform,
  Program,
  type RunResult,
} from "../../src/core/program/program.ts";
import { NullHost } from "../../src/core/sys/host.ts";
import { importInstall, zipImportEntries } from "../../src/core/vfs/install.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { ZipArchive } from "../../src/core/vfs/zip.ts";

const zip = join(process.env["JSKINT_GAMES"] ?? "games", "MORIARTY-SW.zip");

/** A gray image of the JPEG's real size (its SOFn marker): the game's layout stays right. */
function grayJpeg(b: Uint8Array): DecodedImage | null {
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = ((b[i + 5] ?? 0) << 8) | (b[i + 6] ?? 0);
      const width = ((b[i + 7] ?? 0) << 8) | (b[i + 8] ?? 0);
      return { width, height, data: new Uint8Array(width * height * 3).fill(160), channels: 3 };
    }
    i += 2 + (((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0));
  }
  return null;
}

class HeadlessPlatform extends NullHost implements Platform {
  clientArea(): ClientArea {
    return { w: 1100, h: 762, state: "restored" };
  }
}

it.skipIf(!existsSync(zip))("Moriarty quits after printing from its help", async () => {
  const install = new MemFS();
  await importInstall(install, zipImportEntries(ZipArchive.open(readFileSync(zip))));
  const platform = new HeadlessPlatform();
  const program = new Program({
    files: new KFiles({ install, userData: new MemFS(), game: "Moriarty" }),
    platform,
    jpeg: { decode: grayJpeg },
    sysFontRenderer: new BoxSysFontRenderer(),
  });
  const settle = (): RunResult => {
    for (;;) {
      const r = program.run(50);
      if (r.state === "sleeping") platform.time = r.until;
      else if (r.state === "flushing") program.takePainted();
      else if (r.state !== "busy") return r;
    }
  };
  const click = (x: number, y: number): void => {
    for (const down of [true, false]) {
      program.post({ type: "button", down, button: "left", x, y, mk: down ? 1 : 0 });
    }
  };

  settle();
  for (const ch of "Player") program.post({ type: "char", code: ch.charCodeAt(0) });
  program.post({ type: "key", down: true, vk: 13, sys: false });
  program.post({ type: "key", down: false, vk: 13, sys: false });
  settle();
  click(880, 620); // welcome screen: "Play game" opens the help
  settle();
  click(459, 701); // help: "Print" (no printer)
  settle();
  click(207, 701); // help: "Close"
  expect(settle().state).toBe("waiting");
  program.post({ type: "close" });
  expect(settle()).toEqual({ state: "ended", end: { reason: "term" } });
});

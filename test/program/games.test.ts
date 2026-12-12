// Starts every game of the user's own archives (gitignored `games/*.zip`, or the folder in
// JSKINT_GAMES) headless: start-up, idle until it waits for input, a few mouse events. JPEGs
// are not decoded (no browser), so games miss those images. Skipped without archives.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";

import { JpegCache } from "../../src/core/gfx/jpeg.ts";
import { BoxSysFontRenderer } from "../../src/core/gfx/sysfont-box.ts";
import {
  type ClientArea,
  type Platform,
  Program,
  type RunResult,
  type WinMsg,
} from "../../src/core/program/program.ts";
import { NullHost } from "../../src/core/sys/host.ts";
import { findEksRoot, importInstall, zipImportEntries } from "../../src/core/vfs/install.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { ZipArchive } from "../../src/core/vfs/zip.ts";

const dir = process.env["JSKINT_GAMES"] ?? "games";
const zips = existsSync(dir) ? readdirSync(dir).filter((f) => /\.zip$/i.test(f)) : [];

class HeadlessPlatform extends NullHost implements Platform {
  clientArea(): ClientArea {
    return { w: 1024, h: 768, state: "restored" };
  }
}

/** Runs until the program waits for input or ends (at most `budgetMs` of real time). */
function settle(program: Program, platform: HeadlessPlatform, budgetMs = 5000): RunResult {
  const stop = Date.now() + budgetMs;
  for (;;) {
    const r = program.run(50);
    if (r.state === "sleeping") platform.time = r.until;
    else if (r.state === "flushing") program.takePainted();
    else if (r.state !== "busy" || Date.now() > stop) return r;
  }
}

describe.skipIf(zips.length === 0)(`games in ${dir}`, () => {
  it.each(zips)("%s starts and takes input", async (file) => {
    const zip = ZipArchive.open(readFileSync(join(dir, file)));
    const entries = zipImportEntries(zip);
    const single = findEksRoot(entries.map((e) => e.path)) === "game";
    const install = new MemFS();
    const report = await importInstall(install, entries, {
      ...(single && { gameName: basename(file, ".zip").toUpperCase() }),
    });
    for (const game of report.games) {
      const platform = new HeadlessPlatform();
      const warnings: string[] = [];
      const program = new Program({
        files: new KFiles({ install, userData: new MemFS(), game }),
        platform,
        jpeg: new JpegCache(),
        sysFontRenderer: new BoxSysFontRenderer(),
        warn: (m) => warnings.push(m),
      });
      const result = settle(program, platform);
      const input: WinMsg[] = [
        { type: "mouseMove", x: 512, y: 384, mk: 0 },
        { type: "button", down: true, button: "left", x: 512, y: 384, mk: 1 },
        { type: "button", down: false, button: "left", x: 512, y: 384, mk: 0 },
        { type: "timer" },
      ];
      for (const m of input) program.post(m);
      const after = settle(program, platform);
      const screen = program.gfx.kBuf;
      const drawn = screen ? screen.bits.subarray(0, screen.linelen * 768).some((b) => b) : false;
      console.log(
        `${file} ${game}: ${result.state} → ${after.state}${
          after.state === "ended" ? ` (${after.end.reason})` : ""
        }; title "${platform.title}"; drawn ${drawn}; messages ${JSON.stringify(platform.messages)}; warnings ${JSON.stringify(warnings)}`,
      );
      // a program may end itself (EXAMPLE3 TERMs on any KEY_UP, also WM_ACTIVATEAPP's)
      if (after.state === "ended") expect(after.end.reason).toBe("term");
      else expect(drawn).toBe(true);
    }
  });
});

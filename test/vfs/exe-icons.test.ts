// The icons of the real games' programs (the user's game zips in games/ or JSKINT_GAMES).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import { exeIcon } from "../../src/core/pe-icon.ts";
import { ZipArchive } from "../../src/core/vfs/zip.ts";

const dir = process.env["JSKINT_GAMES"] ?? "games";

const cases: [zip: string, exe: string, kind: string, size: number, transparent: boolean][] = [
  ["BAKER-FULL.zip", "BAKER/BAKER.EXE", "rgba", 32, true],
  ["MORIARTY-SW.zip", "Moriarty/MORIARTY.EXE", "rgba", 128, false],
  ["SHERLOCK-SW.zip", "Sherlock/SHERLOCK.EXE", "png", 256, true],
  ["WATSON-SW.zip", "WATSON/WM.EXE", "rgba", 32, true],
];

it.each(cases)("%s: %s has a %s icon of %i px", async (zipName, exe, kind, size, transparent) => {
  const path = join(dir, zipName);
  if (!existsSync(path)) return;
  const zip = ZipArchive.open(readFileSync(path));
  const entry = zip.entries.find((e) => e.name === exe);
  expect(entry).toBeDefined();
  if (!entry) return;
  const icon = exeIcon(await zip.read(entry));
  expect([icon?.kind, icon?.width, icon?.height]).toEqual([kind, size, size]);
  if (icon?.kind === "rgba") {
    const alpha = icon.rgba.filter((_, i) => i % 4 === 3);
    expect(alpha.some((a) => a === 0)).toBe(transparent); // Moriarty's is a square picture
    expect(alpha.some((a) => a === 255)).toBe(true);
  }
});

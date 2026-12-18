// Kaser's demos played to a solved puzzle (README.md, "Browser tests"). The moves are made
// for one installer each: a test is skipped if its installer is missing or another version.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "./fixtures.ts";

const dir = process.env["JSKINT_DEMOS"] ?? "vendor/demos";

/** Skips the test unless the installer is there and is the one the moves are made for. */
function installer(file: string, sha256: string): string {
  const path = join(dir, file);
  test.skip(!existsSync(path), `${path} is missing`);
  const actual = createHash("sha256").update(readFileSync(path)).digest("hex");
  test.skip(actual !== sha256, `${path} is another version (SHA-256 ${actual})`);
  return path;
}

type Rgb = [number, number, number];

/**
 * Flipitile's win displays and where to choose them in Player > Win display. The game's
 * default picks one at random: each test chooses its own, so that every one is played.
 */
const WIN_DISPLAYS = [
  ["Fireworks", 311],
  ["Quilt", 335],
  ["Weave", 359],
  ["Bounce", 383],
] as const;

for (const [display, y] of WIN_DISPLAYS) {
  test(`Flipitile: puzzle 1 is solved, with ${display}, and stays solved`, async ({
    jskint,
    page,
  }) => {
    const path = installer(
      "ft.exe",
      "bb78aff979a5aeb13a6a7d61b21962fbc4e0447787208d4b081bc35e9247d99c",
    );
    await jskint.open();
    await jskint.add(path);
    await jskint.play("Flipitile");
    await jskint.step("welcome", async () => {
      await page.keyboard.type("Bob", { delay: 30 });
      await page.keyboard.press("Enter");
    });
    await jskint.step("help over the first puzzle", () => page.keyboard.press("Escape"));
    await jskint.step("puzzle 1", () => page.keyboard.press("Escape"));

    await jskint.step("Player menu", () => page.mouse.click(31, 104));
    await jskint.step("Win display dialog", () => page.mouse.click(145, 344));
    await page.mouse.click(296, y);
    await jskint.step(`${display} chosen`, () => page.mouse.click(523, 544)); // OK

    // the number of the puzzle, under the arrows of the tool bar: red, green once solved
    const puzzleNumber = (): Promise<Rgb[]> => jskint.pixels(8, 316, 56, 20);
    const first = await puzzleNumber();
    const solved = async (): Promise<boolean> => {
      const [[r, g, b]] = (await jskint.pixels(20, 326)) as [Rgb];
      return r < 64 && g > 192 && b < 64;
    };
    expect(await solved(), "solved too early").toBe(false);

    // a click flips the tile and those next to it that show the same image; all must be gold
    const moves = [
      [0, 1],
      [1, 2],
      [2, 0],
      [2, 0],
      [2, 0],
    ] as const;
    for (const [i, [row, column]] of moves.entries()) {
      await jskint.step(`move ${i + 1}`, () =>
        page.mouse.click(152 + 96 * column, 167 + 96 * row, { delay: 20 }),
      );
    }

    // the win display starts after 1.5 s and moves until a click
    expect(await jskint.motion(3000), `${display}: changed pixels`).toBeGreaterThan(5000);
    await jskint.screenshot(display);
    await page.mouse.click(600, 600, { delay: 20 });
    await jskint.settle();
    await jskint.screenshot("after the win display");
    expect(await solved(), "solved").toBe(true);
    // the game asks whether to start a new game
    const [dialog] = (await jskint.pixels(700, 393)) as [Rgb];
    expect(dialog, "dialog").toEqual([168, 140, 144]);

    await jskint.quit();
    await jskint.play("Flipitile");
    await jskint.screenshot("second start");
    await jskint.expectFine();
    // the game goes on with the next puzzle: its number is another one
    expect(await puzzleNumber()).not.toEqual(first);
  });
}

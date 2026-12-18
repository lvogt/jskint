// Kaser's demos played to a solved puzzle (README.md, "Browser tests"). The moves are made
// for one installer each: a test is skipped if its installer is missing or another version.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures.ts";
import type { Jskint } from "./jskint.ts";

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
 * The win displays of Kaser's games and where to choose them in Player > Win display (the same
 * in every game). The default picks one at random: a test chooses its own, so that it does the
 * same in every run.
 */
const WIN_DISPLAYS = {
  Fireworks: 311,
  Quilt: 335,
  Weave: 359,
  Bounce: 383,
} as const;
type WinDisplay = keyof typeof WIN_DISPLAYS;

async function chooseWinDisplay(jskint: Jskint, page: Page, display: WinDisplay): Promise<void> {
  await jskint.step("Player menu", () => page.mouse.click(31, 104));
  await jskint.step("Win display dialog", () => page.mouse.click(145, 344));
  await page.mouse.click(296, WIN_DISPLAYS[display]);
  await jskint.step(`${display} chosen`, () => page.mouse.click(523, 544)); // OK
}

/** Whether the puzzle number in the tool bar is green, as it turns once the puzzle is solved. */
async function solved(jskint: Jskint, x: number, y: number): Promise<boolean> {
  const [[r, g, b]] = (await jskint.pixels(x, y)) as [Rgb];
  return r < 64 && g > 192 && b < 64;
}

/** Waits for the win display, which starts after 1.5 s, sees that it moves, and stops it. */
async function winDisplay(jskint: Jskint, page: Page, display: WinDisplay): Promise<void> {
  expect(await jskint.motion(3000), `${display}: changed pixels`).toBeGreaterThan(5000);
  await jskint.screenshot(display);
  await page.mouse.click(600, 600, { delay: 20 }); // it moves until a click
  await jskint.settle();
  await jskint.screenshot("after the win display");
}

for (const display of Object.keys(WIN_DISPLAYS) as WinDisplay[]) {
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

    await chooseWinDisplay(jskint, page, display);

    // the number of the puzzle, under the arrows of the tool bar: red, green once solved
    const puzzleNumber = (): Promise<Rgb[]> => jskint.pixels(8, 316, 56, 20);
    const first = await puzzleNumber();
    expect(await solved(jskint, 20, 326), "solved too early").toBe(false);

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

    await winDisplay(jskint, page, display);
    expect(await solved(jskint, 20, 326), "solved").toBe(true);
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

/**
 * Baker Street's first puzzle, as played by hand: a left click makes a path (or picks an image),
 * a right click a wall (or removes one). "L347,543" is a left click at that place on the page.
 */
const BAKER_STREET_MOVES = `
  L347,543 R319,550 R354,513 L407,551 R193,702 R340,451 L198,451 R859,271 R525,510
  L552,536 L499,559 R139,692 L228,544 L296,483 R678,392 L435,368 R188,398 L265,404
  L241,438 R250,694 L355,396 R319,388 L404,383 R380,721 L287,188 R534,216 L201,365
  L182,330 L181,241 L180,216 R710,144 L228,195 R244,264 R688,459 L562,185 R325,694
  R162,282 L342,266 R299,257 L314,214 L363,238 R841,139 L448,215 L405,197 R418,248
  R702,603 R357,420 L295,319 L355,332 R863,223 R422,434 L291,431 R689,339 R243,489
  R192,514 R424,306 L489,199 R737,537 L179,292 R481,312 L478,253 R528,243 R727,257
  L476,490 L482,436 L491,384 R525,417 R540,335 R425,484 R200,416 R226,382 R249,307
`
  .trim()
  .split(/\s+/)
  .map((move) => {
    const [x, y] = move.slice(1).split(",").map(Number) as [number, number];
    return { button: move.startsWith("R") ? ("right" as const) : ("left" as const), x, y };
  });

test("Baker Street: puzzle 1 is solved, and the game goes on with puzzle 2", async ({
  jskint,
  page,
}) => {
  const path = installer(
    "baker.exe",
    "1c217e52f7481a30569d388d4b2eeab1dcd60ba5cbd2395784e4df108506dd59",
  );
  await jskint.open();
  await jskint.add(path);
  await jskint.play("Baker Street");
  await jskint.step("welcome", async () => {
    await page.keyboard.type("Bob", { delay: 30 });
    await page.mouse.click(425, 496); // OK
  });
  await jskint.step("help over the first puzzle", () => page.mouse.click(808, 661)); // Play game
  await jskint.step("puzzle 1", () => page.mouse.click(209, 737)); // Close
  await chooseWinDisplay(jskint, page, "Quilt");

  // the number of the puzzle, under the arrows of the tool bar: red, green once solved
  const puzzleNumber = (): Promise<Rgb[]> => jskint.pixels(8, 250, 56, 20);
  const first = await puzzleNumber();
  expect(await solved(jskint, 20, 260), "solved too early").toBe(false);

  // in three steps, each of which changes the picture
  for (let part = 0; part < 3; part++) {
    const moves = BAKER_STREET_MOVES.slice(part * 24, (part + 1) * 24);
    await jskint.step(`moves ${part * 24 + 1} to ${part * 24 + moves.length}`, async () => {
      for (const { button, x, y } of moves) {
        await page.mouse.click(x, y, { button, delay: 20 });
        await page.waitForTimeout(250);
      }
    });
  }

  await winDisplay(jskint, page, "Quilt");
  expect(await solved(jskint, 20, 260), "solved").toBe(true);
  // the game asks whether to start a new game
  const [dialog] = (await jskint.pixels(700, 393)) as [Rgb];
  expect(dialog, "dialog").toEqual([194, 195, 185]);
  await jskint.step("puzzle 2", () => page.mouse.click(488, 433)); // Yes: a new game
  expect(await solved(jskint, 20, 260), "puzzle 2 solved").toBe(false);
  expect(await puzzleNumber()).not.toEqual(first);
  await jskint.quit();
});

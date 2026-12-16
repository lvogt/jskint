// Kaser's demos in the browser, from the download to the saves (README.md, "Browser tests").
// The installers are not in git: a test is skipped if its installer is missing.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "./fixtures.ts";

const dir = process.env["JSKINT_DEMOS"] ?? "vendor/demos";

/** Installer and the title of its game. */
const GAMES = [
  ["baker.exe", "Baker Street"],
  ["moriarty.exe", "Dinner With Moriarty"],
] as const;

/** Games made for KINT 6. */
const REFUSED = [["sherlock.exe", "Sherlock 7"]] as const;

for (const [file, title] of GAMES) {
  test(`${title} plays and keeps its saves`, async ({ jskint, page }) => {
    const installer = join(dir, file);
    test.skip(!existsSync(installer), `${installer} is missing`);

    await jskint.open();
    await jskint.add(installer);
    await expect(jskint.tile(title)).toBeVisible();

    await jskint.play(title);
    await jskint.screenshot("first start");
    await jskint.expectFine();
    await jskint.step("welcome", async () => {
      await page.keyboard.type("Bob", { delay: 30 });
      await page.keyboard.press("Enter");
    });
    await jskint.step("help over the first puzzle", () => page.keyboard.press("Escape"));
    await jskint.step("puzzle", () => page.keyboard.press("Escape"));
    await jskint.step("after clicks", () => jskint.clickAround(40));

    await jskint.quit();
    const saves = await jskint.exportSaves(title);
    expect(saves).not.toEqual([]);
    await jskint.open(); // the page anew: everything comes from the browser's storage
    await expect(jskint.tile(title)).toBeVisible();
    expect(await jskint.exportSaves(title)).toEqual(saves);
    await jskint.play(title);
    await jskint.screenshot("second start"); // knows the player
    await jskint.expectFine();
  });
}

for (const [file, title] of REFUSED) {
  test(`${title} is refused`, async ({ jskint }) => {
    const installer = join(dir, file);
    test.skip(!existsSync(installer), `${installer} is missing`);

    await jskint.open();
    await jskint.add(installer);
    await expect(jskint.message).toHaveText(
      `${file} could not be added: ${title} needs a newer KINT than JSKINT has: KINT 6 games do not run`,
    );
    await expect(jskint.tile(title)).toHaveCount(0);
    expect(jskint.problems).toEqual([]);
  });
}

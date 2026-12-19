// Kaser's demos in the browser, from the download to the saves (README.md, "Browser tests").
// The installers are not in git: a test is skipped if its installer is missing.
import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "./fixtures.ts";

const dir = process.env["JSKINT_DEMOS"] ?? "vendor/demos";

/** Installer and the title of its game. */
const GAMES = [
  ["baker.exe", "Baker Street"],
  ["bb.exe", "Beckett's Books"],
  ["fb.exe", "Floyd's Bumpershoot"],
  ["ff.exe", "Fermat's Fences"],
  ["fhs.exe", "Falling Hero"],
  ["ft.exe", "Flipitile"],
  ["gs.exe", "Greek Squares"],
  ["hchotel.exe", "Honeycomb Hotel"],
  ["hds.exe", "Hero Defiant"],
  ["hhs.exe", "Hero's Hearts"],
  ["il.exe", "Inspector Lestrade"],
  ["jj.exe", "Jonah's Journey"],
  ["ka.exe", "Knarly Asteroids"],
  ["kb.exe", "Knarly Branches"],
  ["kc.exe", "Knarly Combs"],
  ["kg.exe", "Knarly Gridlock"],
  ["kh.exe", "Knarly Hexes"],
  ["kj.exe", "Knarly Jigs"],
  ["kk.exe", "Kinley's Krawl"],
  ["km.exe", "Knarly Mazes"],
  ["knarly.exe", "Knarly Works"],
  ["ls.exe", "Latin Squares"],
  ["lt.exe", "Lunatile"],
  ["mh.exe", "Mrs. Hudson"],
  ["mm.exe", "Mycroft's Map"],
  ["moriarty.exe", "Dinner With Moriarty"],
  ["qg.exe", "Queen's Gambit"],
  ["rf.exe", "Reichenbach Falls"],
  ["st.exe", "Solitile"],
  ["sy.exe", "Scotland Yard"],
  ["watson.exe", "Watson's Map"],
  ["ww.exe", "Willa's Walk"],
] as const;

const KINT6 = "needs a newer KINT than JSKINT has: KINT 6 games do not run";

/** Games that are not added, and why: made for KINT 6, or known not to run. */
const REFUSED = [
  ["ct.exe", "Crocotile", KINT6],
  ["de.exe", "Descartes Enigma", KINT6],
  ["dr.exe", "Descartes Rainbow", KINT6],
  ["hlb.exe", "His Last Bow", "does not run in JSKINT"],
  ["lom.exe", "Lair of Moriarty", KINT6],
  ["quilt.exe", "Occam's Quilt", KINT6],
  ["sherlock.exe", "Sherlock 7", KINT6],
] as const;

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
    await jskint.step("after playing", () => jskint.playAround(40));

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

/** Games that execute an instruction JSKINT does not support (src/core/cpu/fault.ts). */
for (const [file, title, reason] of REFUSED) {
  test(`${title} is refused`, async ({ jskint }) => {
    const installer = join(dir, file);
    test.skip(!existsSync(installer), `${installer} is missing`);

    await jskint.open();
    await jskint.add(installer);
    await expect(jskint.message).toHaveText(`${file} could not be added: ${title} ${reason}`);
    await expect(jskint.tile(title)).toHaveCount(0);
    expect(jskint.problems).toEqual([]);
  });
}

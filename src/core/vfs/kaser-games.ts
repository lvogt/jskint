/**
 * Kaser's games and the folders their Windows installers install them in (SETUP.CTL `F=`,
 * from the installers on kaser.com, 2026). A Mac app does not name its folder; installed
 * from its zip, a game gets the Windows folder, so its saves are where the Windows
 * version keeps them.
 */
const FOLDERS: Record<string, string> = {
  "Baker Street": "BAKER",
  "Beckett's Books": "BB",
  Crocotile: "CT",
  "Descartes Enigma": "DE",
  "Descartes Rainbow": "DR",
  "Dinner With Moriarty": "Moriarty",
  "Falling Hero": "FH",
  "Fermat's Fences": "FF",
  Flipitile: "FT",
  "Floyd's Bumpershoot": "FB",
  "Greek Squares": "GS",
  "Hero Defiant": "HD",
  "Hero's Hearts": "HH",
  "His Last Bow": "HLB",
  "Honeycomb Hotel": "HCH",
  "Inspector Lestrade": "IL",
  "Jonah's Journey": "JJ",
  "Kinley's Krawl": "KK",
  "Knarly Asteroids": "KA",
  "Knarly Branches": "KB",
  "Knarly Combs": "KC",
  "Knarly Gridlock": "KG",
  "Knarly Hexes": "KH",
  "Knarly Jigs": "KJIGS",
  "Knarly Mazes": "KM",
  "Knarly Works": "KWORKS",
  "Latin Squares": "LS",
  Lunatile: "Lunatile",
  "Mrs. Hudson": "MH",
  "Mycroft's Map": "MM",
  "Occam's Quilt": "QUILT",
  "Queen's Gambit": "QG",
  "Reichenbach Falls": "RF",
  "Scotland Yard": "SY",
  "Sherlock 7": "Sherlock7",
  Solitile: "SOLITILE",
  "Watson's Map": "WATSON",
  "Willa's Walk": "WW",
};

/** How titles are compared: letters and digits, any case, without a "MESH:" prefix. */
const titleKey = (title: string): string =>
  title
    .toLowerCase()
    .replace(/^mesh\s*:?\s*/, "")
    .replace(/[^a-z0-9]/g, "");

const BY_KEY = new Map(Object.entries(FOLDERS).map(([title, folder]) => [titleKey(title), folder]));

/** The Windows folder of a game by its title; undefined if it is not in the catalog. */
export function kaserGameFolder(title: string): string | undefined {
  return BY_KEY.get(titleKey(title));
}

/**
 * Folders of Kaser's KINT 5 games that do not run in JSKINT (KINT 6 games are recognised by
 * their MAIN.KE instead). Not imported; JSKINT stops a copy imported before (UnsupportedOpcode).
 */
const NOT_RUNNING = new Set(["HLB"]);

/** Whether the game in a folder (as Kaser's installers name it) does not run in JSKINT. */
export function doesNotRun(folder: string): boolean {
  return NOT_RUNNING.has(folder.toUpperCase());
}

const BY_FOLDER = new Map(
  Object.entries(FOLDERS).map(([title, folder]) => [folder.toUpperCase(), title]),
);

/** The title of a game by its Windows folder; undefined if it is not in the catalog. */
export function kaserGameTitle(folder: string): string | undefined {
  return BY_FOLDER.get(folder.toUpperCase());
}

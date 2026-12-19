# JSKINT

Play Everett Kaser's logic puzzle games in your web browser: Sherlock, Baker Street,
Honeycomb Hotel, Dinner With Moriarty and many more, on Windows, Mac or Linux, with nothing
to install. JSKINT runs them on a port of KINT 5.0, the engine they were made for.

**Play: <https://lvogt.github.io/jskint/>**

![The JSKINT library with the demos of Baker Street, Dinner With Moriarty, Honeycomb Hotel and Sherlock](docs/library.png)

JSKINT is a work by Christian Landvogt, based on KINT by Everett Kaser. It is **not** from
Everett Kaser nor his work, and Everett Kaser Software does not support it. It contains no
games: players add the ones they have. Licensed Everett Kaser games are copyrighted material
and must not be redistributed.

## Which games work

- **Kaser's Windows and Mac games from 2002 on**, as long as they were made before his newest
  engine, KINT 6. Tested in Chrome, Firefox and Safari's engine with all 32 such demos on
  kaser.com (December 2026): Baker Street, Beckett's Books, Dinner With Moriarty, Falling Hero,
  Fermat's Fences, Flipitile, Floyd's Bumpershoot, Greek Squares, Hero Defiant, Hero's Hearts,
  Honeycomb Hotel, Inspector Lestrade, Jonah's Journey, Kinley's Krawl, Knarly Asteroids, Knarly
  Branches, Knarly Combs, Knarly Gridlock, Knarly Hexes, Knarly Jigs, Knarly Mazes, Knarly
  Works, Latin Squares, Lunatile, Mrs. Hudson, Mycroft's Map, Queen's Gambit, Reichenbach Falls,
  Scotland Yard, Solitile, Watson's Map and Willa's Walk. Older versions, such as Sherlock 5 and
  6, were also tried.
- **Games made for KINT 6 do not run:** Lair of Moriarty, and the versions kaser.com offers
  today of Sherlock, Crocotile, Descartes Enigma, Descartes Rainbow and Occam's Quilt.
  Older versions of those five were made for earlier KINT versions and run. JSKINT tells you
  when you add a game it cannot run.
- **His Last Bow does not run either:** it needs some unique implementation that is missing
  from JSKINT, so adding it is refused immediately.
- **Older games (2002)**, such as Sherlock 5, do not ship their own font, so JSKINT draws their
  text with your browser's fonts. It may look slightly different from the original.

## Playing

1. Get a game from [kaser.com](https://www.kaser.com/): a Windows installer (`.exe`, the
   free demo or the full version you bought) or a Mac download (`.zip`). A folder of a game
   installed on Windows works too.
2. Open JSKINT, choose **Add games…** and pick the file or folder.
3. Click on the game tile in the library.

The Help button in the top bar of JSKINT opens a dialog with more details.

The games and their saves stay in your browser: nothing is uploaded anywhere.

In the library each game has a menu (**⋯**):

- **Export saves…** lets you download your saves as a zip.
- **Import saves…** reads them back, for example in another browser.
- **Copy link** gives you a deep link that opens a game's splash screen directly
  instead of the library.

JSKINT can be installed as an app (PWA) and then works offline.

### Good to know

- **Browser support:** current Chrome, Edge and Firefox. Other browsers may work but are untested.
- **Mouse and keyboard:** the games are meant to be played with a mouse, and the right mouse button
  is used very frequently. On touch screens a long press is a right click, but playing is awkward.
- **No print support:** the games' print functions do not work.

Found a problem or have an idea? [Open an issue](https://github.com/lvogt/jskint/issues).

## Development

> Do not commit KINT sources, builds of them (e.g. the reference WebAssembly), or game files.

`.github/workflows/pages.yml` checks every push to `main`. A release is a tag `vX.Y.Z`: pushing
it checks and publishes that commit on GitHub Pages, and the About dialog shows its version.
Running the workflow by hand on an older tag publishes that one again. Tests that need the
reference WebAssembly or game files skip themselves there (see below).

### Setup

Requires Node 26 and pnpm.

```sh
pnpm install
pnpm dev          # Vite dev server
pnpm check        # typecheck + lint + format check + tests
```

`pnpm build` writes `dist/`, a static site that works from any folder of a web server. It
is a PWA: over HTTPS (or on localhost) its service worker (`src/sw/`) keeps the build for
offline use and browsers offer to install it as an app. A new build shows a "new version"
banner; reloading switches to it. The dev server registers no service worker.

`JSKINT_PWA=false pnpm build` (or `JSKINT_PWA=false` in `.env.production.local`) builds
without PWA support, e.g. for a local copy served by `python -m http.server`: no manifest,
no offline cache, no update banner. Its `sw.js` (`src/sw/remove.ts`) is never registered by
the page; it is there for browsers that still run the worker of an earlier PWA build at
the same address, which would otherwise keep serving that old build: it removes itself and
the old caches.

### Layout

- `src/core/` – platform-free interpreter (CPU, memory, .KE loader, …). Type-checked
  without DOM/Node types (`tsconfig.core.json`).
- `src/core/vfs/` – virtual file system: install + AppData volumes, KINT file functions,
  zip and 7z, import (see its README).
- `src/core/gfx/` – software framebuffer and the KINT graphics functions (see its README).
- `src/platform/browser/` – canvas, input, audio, main loop, library page.
- `src/sw/` – the service worker (offline use; the build fills in its file list) and its
  replacement for builds without PWA support.
- `e2e/` – browser tests with Kaser's demos (not included).
- `reference/` – harnesses for building the original C CPU and graphics functions as WebAssembly (sources not included).
- `games/` – local game files (gitignored).
- `vendor/kint50/` – the extracted KINT 5.0 archive: C sources, docs, samples (gitignored).
- `docs/kint-versions.md` – what changed between the KINT versions (1.04 to 6.3) and what
  that means for older games and KINT 6.

### Reference CPU (differential tests)

The CPU, the graphics functions and the SysFuncs are tested against the original C compiled to WebAssembly. Build it
locally from the original KINT 5.0 source archive (needs `clang` and `wasm-ld`):

```sh
mkdir -p vendor/kint50 && unzip ~/mskint50.zip -d vendor/kint50   # once
pnpm build:reference          # or: pnpm build:reference <mskint50.zip | archive dir>
```

The output (`kcpu-ref.wasm`, `gfx-ref.wasm`, `sys-ref.wasm`) lands in `reference/build/` (gitignored). Tests that need it are skipped when
it is missing, so a green run may have compared nothing: `REQUIRE_REFERENCE=1 pnpm test` fails instead (use it whenever the
reference is built, e.g. before merging CPU, graphics or SysFunc work).

### Game files (optional tests)

`test/vfs/game-zips.test.ts` imports every `*.zip` in `games/` (or the folder named by
`JSKINT_GAMES`) and loads each game's MAIN.KE through the file layer; it is skipped when
there are none. Use archives of your own installation (e.g. a zip of the `EKS` folder).

### Browser tests (optional)

`e2e/` plays Kaser's demos in Chromium, Firefox and WebKit (Safari's engine) with Playwright:
add the installer, start the game, play with fixed clicks, quit, reload the page and check that
the saves are still there. It runs against a production build and is not part of `pnpm check`.

```sh
pnpm exec playwright install   # once: the browsers (Linux: also `playwright install-deps`)
pnpm test:e2e                  # or: pnpm test:e2e --project webkit -g "Baker Street"
```

The installers from kaser.com go to `vendor/demos/` (or the folder named by `JSKINT_DEMOS`);
tests without their installer are skipped. `e2e/report/` (gitignored) shows the screenshots of
every step. Most tests notice crashes, warnings and blank or stuck screens, not whether a game
plays by its rules. `e2e/puzzles.spec.ts` also solves puzzles: the first ones of Flipitile and
Baker Street. Their moves fit one version of each demo; with another installer a test is skipped.

## License

JSKINT is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE.md): it may be
used, changed and shared for any noncommercial purpose, as long as the license and its
`Required Notice:` lines go with every copy. Large parts are translated from the KINT 5.0
source code, which stays © Everett Kaser and may not be used commercially without his
license; [NOTICE.md](NOTICE.md) has the details and the credits (webaudio-tinysynth, Apache
License 2.0). JSKINT is published with Everett Kaser's permission.

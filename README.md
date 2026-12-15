# JSKINT

Play Everett Kaser's puzzle games in the browser: a port of **KINT 5.0**, the interpreter
that runs games such as Sherlock (if you have a version before Sherlock 7), Baker Street,
Honeycomb Hotel and Dinner With Moriarty.

**Play: <https://lvogt.github.io/jskint/>**

JSKINT is a work by Christian Landvogt, based on KINT by Everett Kaser. It is **not** from
Everett Kaser nor his work, and Everett Kaser Software does not support it. It contains no
games: players add the ones they have. Licensed Everett Kaser games are copyrighted material
and must not be redistributed.

## Playing

1. Get a game from [kaser.com](https://www.kaser.com/): a Windows installer (`.exe`, the
   free demo or the full version you bought) or a Mac download (`.zip`). A folder of a game
   installed on Windows works too.
2. Open JSKINT, choose **Add games…** and pick the file or folder.
3. Click the game.

The games and their saves stay in your browser: nothing is uploaded anywhere. **Export
saves…** in a game's menu (**⋯**) downloads them as a zip, **Import saves…** brings them
back, e.g. into another browser. JSKINT can be installed as an app and then works offline.
**Copy link** in a game's menu gives an address that opens the game directly in this
browser. The Help in JSKINT has the details.

- **Browsers:** current Chrome, Edge and Firefox. Other browsers may work but are untested.
- **Mouse and keyboard:** the games are made for them (many use the right mouse button). On
  touch screens a long press is a right click, but playing there is awkward.
- **Older games:** games from 2002 made for KINT 1, such as Sherlock 5.0, run too. They
  came without the bitmap fonts of later games, so their text uses the browser's fonts.
- **Not supported:** games made for KINT 6 (Sherlock 7, which kaser.com offers today,
  Crocotile, Descartes Enigma, Descartes Rainbow, Lair of Moriarty, Occam's Quilt), printing,
  and installers packed with 7-Zip, such as Sherlock 6's: Sherlock 6 itself runs, added as
  the folder a Windows installation made.

## Development

> Do not commit KINT sources, builds of them (e.g. the reference WebAssembly), or game files.

Every push to `main` is checked and published on GitHub Pages by
`.github/workflows/pages.yml`. Tests that need the reference WebAssembly or game files skip
themselves there (see below).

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
  zip, import (see its README).
- `src/core/gfx/` – software framebuffer and the KINT graphics functions (see its README).
- `src/platform/browser/` – canvas, input, audio, main loop, library page.
- `src/sw/` – the service worker (offline use; the build fills in its file list) and its
  replacement for builds without PWA support.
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

## License

JSKINT is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE.md): it may be
used, changed and shared for any noncommercial purpose, as long as the license and its
`Required Notice:` lines go with every copy. Large parts are translated from the KINT 5.0
source code, which stays © Everett Kaser and may not be used commercially without his
license; [NOTICE.md](NOTICE.md) has the details and the credits (webaudio-tinysynth, Apache
License 2.0). JSKINT is published with Everett Kaser's permission.

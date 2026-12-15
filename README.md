# JSKINT

A browser port of Everett Kaser's **KINT** interpreter (the virtual machine running his
puzzle games), targeting KINT **5.0** behaviour.

JSKINT is a work by Christian Landvogt, based on KINT by Everett Kaser. It is **not** from
Everett Kaser nor his work, and Everett Kaser Software does not support it. It contains no
games: players add the ones they have. Licensed Everett Kaser games are copyrighted material
and must not be redistributed.

> Do not commit KINT sources, builds of them (e.g. the reference WebAssembly), or game files.

## Setup

Requires Node 26 (`nvm use`) and pnpm.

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

## Layout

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

## Reference CPU (differential tests)

The CPU, the graphics functions and the SysFuncs are tested against the original C compiled to WebAssembly. Build it
locally from the original KINT 5.0 source archive (needs `clang` and `wasm-ld`):

```sh
mkdir -p vendor/kint50 && unzip ~/mskint50.zip -d vendor/kint50   # once
pnpm build:reference          # or: pnpm build:reference <mskint50.zip | archive dir>
```

The output (`kcpu-ref.wasm`, `gfx-ref.wasm`, `sys-ref.wasm`) lands in `reference/build/` (gitignored). Tests that need it are skipped when
it is missing, so a green run may have compared nothing: `REQUIRE_REFERENCE=1 pnpm test` fails instead (use it whenever the
reference is built, e.g. before merging CPU, graphics or SysFunc work).

## Game files (optional tests)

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

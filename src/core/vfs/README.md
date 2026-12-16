# Virtual file system

Platform-free, synchronous file layer for KINT games (KINT 5.0 `main.c` file functions).

## Volumes

Two `MemFS` volumes, both rooted at an **EKS folder**:

| Volume     | Windows original               | Contents                                             | Written by        |
| ---------- | ------------------------------ | ---------------------------------------------------- | ----------------- |
| `install`  | `C:\…\EKS\` (PgmPath's parent) | `MUSIC\`, `COMMONUI\`, one folder per game (MAIN.KE) | importer only     |
| `userData` | `My Documents\EKS\` (AppData)  | per-game saves, settings, copies of modified files   | running games, UI |

`KFiles` (one per running game) ports `BuildPath`, `Kopen`, `Kstat`, `Kseek`, `Kread`,
`Kwrite`, `Kfindfirst`/`next`/`close`, `Kdelete`, `KMakeFolder`, `KDelFolder`: reads try
`userData` first, then `install`; writes always go to `userData` (copy-on-write, including
KINT's quirk of copying from the DIR_GAME path). Paths are the Windows ones, relative to
the game folder (`..\MUSIC\THEME.MID`), resolved case-insensitively. Deliberate deviations
are listed on the `KFiles` class.

## For the platform layer (step 8)

Implemented in `src/platform/browser/`: `volume.ts` (a MemFS mirrored to OPFS, loaded per
top-level folder), `library.ts` (both volumes, Web Locks per game, BroadcastChannel between
tabs, imports, save zips) and `file-browser.ts`. The notes below are the contract it uses.

- **Import**: `importInstall(install, entries)` takes `ImportEntry`s laid out like an EKS
  folder: from Kaser's Windows installers (`installerContents`, kaser-installer.ts; a zip
  or, read by seven-zip.ts and lzma.ts, a 7z archive behind a self-extractor), Mac
  apps (`macAppContents`, mac-app.ts, folder names from kaser-games.ts), a dropped/picked
  folder (entries built in platform code) or a zip (`zipImportEntries`; the page reads only
  installers, Mac apps and save zips). It finds the EKS folder via MAIN.KE / MUSIC /
  COMMONUI and merges newer-wins. Entries that cannot be read (encrypted, unsupported method, corrupt)
  or written are listed in `report.failed`; the rest is imported. Zip entries inflate only
  up to their declared size (`entries[].size`, for an overall budget before importing).
  `listGames(install)` feeds a game library.
- **Persistence**: load stored files with `writeFile(path, data, { mtime })`, then
  `subscribe()` to each volume and write changes back (debounced: game writes report
  every `Kwrite`).
- **File browser**: `listOverlay(install, userData, path)` gives a folder as the game sees
  it, with the program and AppData copies of each entry; `stat`, `list`, `walk`,
  `readFile`, `writeFile`, `mkdir`, `remove`, `rename` work on either volume. Reverting a
  file to its installed version is removing the AppData copy.
- **Export**: `writeZip(...)` over `userData.walk(game)` (it yields stats: read each file
  with `readFile`) for save export/download.

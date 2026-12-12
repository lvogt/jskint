import type { MemFS } from "./memfs.ts";
import { isValidName, joinPath, nameKey } from "./path.ts";
import type { ZipArchive } from "./zip.ts";

/**
 * Importing a user's EKS installation into the install volume, and finding its games.
 *
 * Sources are generic `ImportEntry` lists so that a zip (`zipImportEntries`) and a
 * dropped or picked folder (platform code) go through the same import.
 */

export interface ImportEntry {
  /** Path inside the source, `/` or `\` separated (e.g. "EKS/BAKER/MAIN.KE"). */
  readonly path: string;
  readonly kind: "file" | "dir";
  /** Last modification, Unix seconds. */
  readonly mtime: number;
  /** Loads a file's contents (not called for folders). */
  read(): Promise<Uint8Array>;
}

export interface ImportReport {
  /** Game folders (containing a MAIN.KE file) found in the source, as stored; each once. */
  readonly games: string[];
  /** Files written (new, or newer than the existing copy). */
  readonly written: string[];
  /** Files skipped because the existing copy is at least as new. */
  readonly keptExisting: string[];
  /** Source paths outside the detected EKS folder or with unusable names. */
  readonly ignored: string[];
  /**
   * Entries that could not be imported (unreadable: encrypted, unsupported compression,
   * corrupt; or blocked by a file where a folder is needed). The rest is still imported.
   */
  readonly failed: { path: string; error: string }[];
}

export class ImportError extends Error {
  override name = "ImportError";
}

const MAIN_KE = "MAIN.KE";
/** Shared folders that sit next to the game folders in the EKS folder (main.c BuildPath). */
const SHARED_FOLDERS = new Set(["MUSIC", "COMMONUI"]);
/** Archive clutter never imported. */
const JUNK_SEGMENTS = new Set(["__MACOSX", ".DS_STORE", "THUMBS.DB"]);

/** The entries of a zip archive as an import source. */
export function zipImportEntries(zip: ZipArchive): ImportEntry[] {
  return zip.entries.map((entry) => ({
    path: entry.name,
    kind: entry.isDirectory ? "dir" : "file",
    mtime: entry.mtime,
    read: () => zip.read(entry),
  }));
}

/**
 * Finds the EKS folder in a list of source paths: the parent of the shallowest game
 * folder (a folder containing MAIN.KE), else the parent of a shared MUSIC/COMMONUI
 * folder. Returns the root's segments, or "game" if MAIN.KE is at the top level (the
 * source is the content of a single game folder). Null if nothing was recognized.
 */
export function findEksRoot(paths: readonly string[]): string[] | "game" | null {
  let best: string[] | null = null;
  let bestShared: string[] | null = null;
  for (const path of paths) {
    const segments = split(path);
    const last = segments.at(-1);
    if (last !== undefined && nameKey(last) === MAIN_KE) {
      if (segments.length === 1) {
        return "game";
      }
      const root = segments.slice(0, -2);
      if (!best || root.length < best.length) {
        best = root;
      }
    }
    const shared = segments.findIndex((segment) => SHARED_FOLDERS.has(nameKey(segment)));
    if (
      shared >= 0 &&
      segments.length > shared + 1 &&
      (!bestShared || shared < bestShared.length)
    ) {
      bestShared = segments.slice(0, shared);
    }
  }
  return best ?? bestShared;
}

/**
 * Copies an EKS installation (or, with `gameName`, the content of a single game folder)
 * into `install`, merging with what is there: a file is only replaced by a strictly newer
 * one, so separately imported games can share MUSIC and COMMONUI.
 */
export async function importInstall(
  install: MemFS,
  entries: readonly ImportEntry[],
  options: { gameName?: string } = {},
): Promise<ImportReport> {
  const usable = entries.filter(
    (entry) => !split(entry.path).some((s) => JUNK_SEGMENTS.has(nameKey(s))),
  );
  const root = findEksRoot(usable.map((entry) => entry.path));
  let strip: number;
  let prefix: string[];
  if (root === "game") {
    if (options.gameName === undefined || !isValidName(options.gameName)) {
      throw new ImportError("The source is a single game folder: a game name is needed");
    }
    strip = 0;
    prefix = [options.gameName];
  } else if (root) {
    strip = root.length;
    prefix = [];
  } else {
    throw new ImportError("No KINT game (MAIN.KE) or shared EKS folder found");
  }
  const rootKey = root === "game" ? [] : root.map(nameKey);

  const report: ImportReport = {
    games: [],
    written: [],
    keptExisting: [],
    ignored: [],
    failed: [],
  };
  const gameKeys = new Set<string>();
  for (const entry of usable) {
    const segments = split(entry.path);
    const inside = rootKey.every(
      (key, i) => segments[i] !== undefined && nameKey(segments[i]) === key,
    );
    const target = [...prefix, ...segments.slice(strip)];
    if (!inside || target.length === 0 || !target.every(isValidName)) {
      report.ignored.push(entry.path);
      continue;
    }
    const [gameFolder, fileName] = target;
    if (
      entry.kind === "file" &&
      target.length === 2 &&
      gameFolder &&
      fileName &&
      nameKey(fileName) === MAIN_KE &&
      !gameKeys.has(nameKey(gameFolder))
    ) {
      gameKeys.add(nameKey(gameFolder));
      report.games.push(gameFolder);
    }
    if (entry.kind === "dir") {
      install.mkdir(target, { recursive: true });
      continue;
    }
    const existing = install.stat(target);
    if (existing?.kind === "dir" || install.stat(target.slice(0, -1))?.kind === "file") {
      report.ignored.push(entry.path);
      continue;
    }
    if (existing && existing.mtime >= entry.mtime) {
      report.keptExisting.push(existing.path);
      continue;
    }
    try {
      install.writeFile(target, await entry.read(), { mtime: entry.mtime });
    } catch (e) {
      report.failed.push({ path: entry.path, error: e instanceof Error ? e.message : String(e) });
      continue;
    }
    report.written.push(install.stat(target)?.path ?? joinPath(target));
  }
  // Report game folders by their stored names.
  report.games.splice(
    0,
    report.games.length,
    ...report.games.map((game) => install.stat([game])?.name ?? game),
  );
  return report;
}

export interface GameInfo {
  /** Game folder name as stored (e.g. "BAKER"). */
  readonly name: string;
  /** Modification time of its MAIN.KE, Unix seconds. */
  readonly mtime: number;
}

/** The game folders of an EKS volume: top-level folders containing a MAIN.KE file. */
export function listGames(install: MemFS): GameInfo[] {
  const games: GameInfo[] = [];
  for (const entry of install.list() ?? []) {
    const main = entry.kind === "dir" ? install.stat([entry.name, MAIN_KE]) : null;
    if (main?.kind === "file") {
      games.push({ name: entry.name, mtime: main.mtime });
    }
  }
  return games;
}

function split(path: string): string[] {
  return path.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
}

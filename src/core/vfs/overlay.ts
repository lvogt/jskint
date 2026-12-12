import type { FsPath, FsStat, MemFS } from "./memfs.ts";
import { compareNames, nameKey, splitPath } from "./path.ts";

/** One name in a merged folder listing of the install and user-data volumes. */
export interface OverlayEntry {
  readonly name: string;
  readonly path: string;
  /** The entry the game sees: the AppData one if it exists (KINT reads AppData first). */
  readonly effective: FsStat;
  /** The installed (program folder) entry, if any. */
  readonly program?: FsStat;
  /** The user's AppData entry, if any (saves, settings, modified copies). */
  readonly appData?: FsStat;
}

/**
 * Lists a folder as a running game sees it: the union of the folder in the user-data
 * volume and in the install volume, AppData entries taking precedence. Null if the folder
 * exists in neither. Paths are relative to the EKS root ("BAKER", "BAKER/IMAGES", "MUSIC").
 *
 * Meant for file browser UIs: `program`/`appData` tell which copies exist, e.g. to offer
 * "revert to installed version" (remove the AppData copy) or to export only user data.
 */
export function listOverlay(install: MemFS, userData: MemFS, path: FsPath): OverlayEntry[] | null {
  const segments = splitPath(path);
  if (!segments) {
    return null;
  }
  const program = install.list(segments);
  const appData = userData.list(segments);
  if (!program && !appData) {
    return null;
  }
  const merged = new Map<string, { program?: FsStat; appData?: FsStat }>();
  for (const entry of program ?? []) {
    merged.set(nameKey(entry.name), { program: entry });
  }
  for (const entry of appData ?? []) {
    const key = nameKey(entry.name);
    merged.set(key, { ...merged.get(key), appData: entry });
  }
  return [...merged.values()]
    .map(({ program: p, appData: a }) => {
      const effective = a ?? p;
      if (!effective) {
        throw new Error("unreachable: merged entry without a stat");
      }
      return {
        name: effective.name,
        path: effective.path,
        effective,
        ...(p && { program: p }),
        ...(a && { appData: a }),
      };
    })
    .sort((x, y) => compareNames(x.name, y.name));
}

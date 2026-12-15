import { icnsIcon } from "../icns.ts";
import { requiresNewerInterpreter } from "../ke.ts";
import type { IconImage } from "../pe-icon.ts";
import { type ImportEntry, ImportError } from "./install.ts";
import { kaserGameFolder } from "./kaser-games.ts";
import { isValidName, nameKey } from "./path.ts";
import { decodeUtf8 } from "./utf8.ts";

/**
 * Kaser's Mac apps as zipped on kaser.com (e.g. "WatsonsMapDEMO.zip", or unzipped: the
 * app folder itself): "Watson's Map SHAR.app", whose Contents/Resources folder holds what a Windows install
 * puts in the game folder, plus the shared MUSIC and CommonUI folders. Info.plist names
 * the game (EKSGameName), AppIcon.icns is its icon. The Windows folder name, which the
 * saves are stored under, is not in the zip: it comes from Kaser's catalog.
 */

/** An app's resources; the app may be in a folder (an unzipping tool's, the user's). */
const RESOURCES = /^((?:[^/]+\/)*?[^/]+\.app)\/Contents\/Resources\/(.*)$/i;
/** Mac-only resources (interface files, the compiled asset catalog, the icon). */
const MAC_ONLY = /^([^/]+\.lproj(\/|$)|Assets\.car$|AppIcon\.icns$)/i;
const SHARED: Record<string, string> = { MUSIC: "Music", COMMONUI: "CommonUI" };

export interface MacGame {
  readonly title: string;
  /** Its folder in the EKS folder (as a Windows install names it). */
  readonly folder: string;
  readonly icon: IconImage | null;
}

/**
 * The app bundle among `entries` whose Contents/Resources holds a MAIN.KE (its path, with
 * the folders it is in); null if none.
 */
export function macAppName(entries: readonly ImportEntry[]): string | null {
  for (const e of entries) {
    const m = RESOURCES.exec(e.path.replace(/\\/g, "/"));
    if (m?.[1] && nameKey(m[2] ?? "") === "MAIN.KE") return m[1];
  }
  return null;
}

/**
 * The game of a Mac app (the entries of its zip or folder), as import entries under
 * "EKS/". Throws an ImportError if it is no KINT app or needs a newer KINT (KINT 6 games).
 */
export async function macAppContents(
  source: readonly ImportEntry[],
): Promise<{ game: MacGame; entries: ImportEntry[] }> {
  const app = macAppName(source);
  if (app === null) throw new ImportError("No Mac app with a MAIN.KE");
  const files = new Map<string, ImportEntry>();
  for (const e of source) if (e.kind === "file") files.set(nameKey(e.path.replace(/\\/g, "/")), e);
  const read = async (path: string): Promise<Uint8Array | null> => {
    const entry = files.get(nameKey(`${app}/Contents/${path}`));
    return entry ? entry.read() : null;
  };

  const name = app.slice(app.lastIndexOf("/") + 1);
  const ke = (await read("Resources/MAIN.KE")) ?? new Uint8Array(0);
  if (ke.length < 20) throw new ImportError(`${name}: its MAIN.KE is damaged`);
  if (requiresNewerInterpreter(ke[6] ?? 0, ke[7] ?? 0)) {
    throw new ImportError(
      `${name} needs a newer KINT than JSKINT has: KINT 6 games (e.g. Sherlock 7) do not run yet`,
    );
  }
  const plist = await read("Info.plist");
  const title =
    (plist && plistString(decodeUtf8(plist), "EKSGameName")) ??
    name.replace(/\.app$/i, "").replace(/\s+(SHAR|DEMO|LIC)$/i, "");
  const folder = kaserGameFolder(title) ?? fallbackFolder(title);
  const icns = await read("Resources/AppIcon.icns");
  const icon = icns ? icnsIcon(icns) : null;

  const entries: ImportEntry[] = [
    {
      path: `EKS/${folder}`,
      kind: "dir",
      mtime: 0,
      read: () => Promise.resolve(new Uint8Array(0)),
    },
  ];
  for (const e of source) {
    const m = RESOURCES.exec(e.path.replace(/\\/g, "/"));
    const rest = m?.[2]?.replace(/\/+$/, "");
    if (m?.[1] !== app || !rest || MAC_ONLY.test(rest)) continue;
    const [top = "", ...below] = rest.split("/");
    const shared = below.length > 0 || e.kind === "dir" ? SHARED[nameKey(top)] : undefined;
    const path = shared ? [shared, ...below] : [folder, ...rest.split("/")];
    entries.push({ ...e, path: `EKS/${path.join("/")}` });
  }
  return { game: { title, folder, icon }, entries };
}

/** A string value of an XML property list; null if missing, blank (or the list is binary). */
function plistString(xml: string, key: string): string | null {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`<key>\\s*${escaped}\\s*</key>\\s*<string>([^<]*)</string>`).exec(xml);
  if (!m?.[1]?.trim()) return null;
  return m[1]
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

/** A folder name for a game not in the catalog: its title's letters and digits. */
function fallbackFolder(title: string): string {
  const name = title.replace(/[^A-Za-z0-9]+/g, "").slice(0, 32);
  return isValidName(name) ? name.toUpperCase() : "GAME";
}

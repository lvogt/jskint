// Links that open one game of the library: the page's address with `?play=<game folder>`.
// They work only where that game is installed (the library lives in the browser), so they
// are bookmarks and shortcuts, not links to share.
import { nameKey } from "../../core/vfs/path.ts";

const PLAY = "play";

/** The address of `page` that opens the game in `folder`. */
export function gameLink(page: string, folder: string): string {
  const url = new URL(page);
  url.searchParams.set(PLAY, folder);
  url.hash = "";
  return url.href;
}

/** The address of `page` that shows the library (no game). */
export function libraryLink(page: string): string {
  const url = new URL(page);
  url.searchParams.delete(PLAY);
  url.hash = "";
  return url.href;
}

/** The game folder an address asks to open; null if none (or an empty one). */
export function linkedGame(page: string): string | null {
  const folder = new URL(page).searchParams.get(PLAY)?.trim();
  return folder === undefined || folder === "" ? null : folder;
}

/** The game of `folders` that `folder` names: game folders compare case-insensitively. */
export function findGame<T extends { readonly folder: string }>(
  games: readonly T[],
  folder: string,
): T | undefined {
  const key = nameKey(folder);
  return games.find((g) => nameKey(g.folder) === key);
}

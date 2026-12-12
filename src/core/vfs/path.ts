/**
 * Windows-style path handling for the virtual file system.
 *
 * KINT builds DOS paths ("UI\\BOARD.BMP", "..\\MUSIC\\THEME.MID") relative to the game
 * folder. The VFS stores names case-preserving and looks them up case-insensitively, like
 * NTFS. Paths are kept as arrays of name segments; `\` and `/` both separate segments.
 */

/** Characters Windows does not allow in a file or folder name. */
// eslint-disable-next-line no-control-regex
const INVALID_NAME_CHARS = /[\u0000-\u001f<>:"|?*]/;
const WILDCARD_CHARS = /[*?]/;

/** Case-insensitive lookup key of a name (per-character upper case, like the NTFS upcase table). */
export function nameKey(name: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\u0000-\u007f]*$/.test(name)) {
    return name.toUpperCase();
  }
  let key = "";
  for (const c of name) {
    const upper = c.toUpperCase();
    // Keep characters whose upper case changes length (e.g. "ß" -> "SS"), as NTFS does.
    key += upper.length === c.length ? upper : c;
  }
  return key;
}

/** Orders names like an NTFS directory listing (ordinal on the upper-cased names). */
export function compareNames(a: string, b: string): number {
  const ka = nameKey(a);
  const kb = nameKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/** True if `name` can be used as a file or folder name on Windows. */
export function isValidName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !INVALID_NAME_CHARS.test(name);
}

export function hasWildcards(name: string): boolean {
  return WILDCARD_CHARS.test(name);
}

/**
 * Resolves a relative DOS/Unix path against `base` (segments below the volume root),
 * the way Win32 normalizes paths: empty and "." segments are dropped, ".." removes the
 * previous segment, trailing dots and spaces of a name are stripped.
 *
 * Returns null if the path climbs above the volume root.
 */
export function resolvePath(base: readonly string[], path: string): string[] | null {
  const out = [...base];
  for (const raw of path.split(/[\\/]/)) {
    if (raw === "..") {
      if (out.length === 0) {
        return null;
      }
      out.pop();
      continue;
    }
    const name = raw === "." ? "" : raw.replace(/[. ]+$/, "");
    if (name !== "") {
      out.push(name);
    }
  }
  return out;
}

/** Splits a VFS path ("BAKER/SAVES/x.sav" or with backslashes) into segments; null if it contains "..". */
export function splitPath(path: string | readonly string[]): string[] | null {
  if (typeof path !== "string") {
    return path.includes("..") ? null : [...path];
  }
  return path.split(/[\\/]/).includes("..") ? null : resolvePath([], path);
}

/** Joins segments into the canonical display form of a VFS path ("BAKER/SAVES/x.sav"). */
export function joinPath(segments: readonly string[]): string {
  return segments.join("/");
}

/**
 * Matches a file name against a `_findfirst` pattern, case-insensitively: `*` matches any
 * run of characters, `?` one character. Like Windows, a trailing ".*" also matches names
 * without an extension ("*.*" matches everything) and a trailing "." matches only names
 * without one ("*." lists extensionless files).
 *
 * Not emulated: matching against generated 8.3 short names.
 */
export function matchPattern(pattern: string, name: string): boolean {
  const p = nameKey(pattern);
  const n = nameKey(name);
  if (p.endsWith(".*") && !n.includes(".") && globMatch(p.slice(0, -2), n)) {
    return true;
  }
  if (p.endsWith(".") && p !== "." && p !== "..") {
    // "." and ".." count as names without an extension ("dir *." lists them).
    const extensionless = n === "." || n === ".." || !n.includes(".");
    return extensionless && (globMatch(p.slice(0, -1), n) || globMatch(p, n));
  }
  return globMatch(p, n);
}

function globMatch(p: string, n: string): boolean {
  let pi = 0;
  let ni = 0;
  let starP = -1;
  let starN = 0;
  while (ni < n.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === n[ni])) {
      pi++;
      ni++;
    } else if (pi < p.length && p[pi] === "*") {
      starP = pi++;
      starN = ni;
    } else if (starP >= 0) {
      pi = starP + 1;
      ni = ++starN;
    } else {
      return false;
    }
  }
  while (p[pi] === "*") {
    pi++;
  }
  return pi === p.length;
}

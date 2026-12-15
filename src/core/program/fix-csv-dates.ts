// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * FixCSVdates() (main.c), run once at start-up: an older KINT wrote the dates in the game's
 * .csv log files as month-day-year; this rewrites them as year-month-day.
 */
import { DIR_GAME, O_WRBIN, SEEK_SET } from "../constants.ts";
import type { KFiles } from "../vfs/kfiles.ts";

const CR = 0x0d;
const LF = 0x0a;
const MINUS = 0x2d;

const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
/** msvcrt isspace in the "C" locale. */
const isSpace = (c: number): boolean => c === 0x20 || (c >= 0x09 && c <= 0x0d);

/** msvcrt atol: whitespace, an optional sign, digits (wrapping like 32-bit arithmetic). */
function atol(b: Uint8Array, p: number): number {
  while (isSpace(b[p] ?? 0)) p++;
  const neg = b[p] === MINUS;
  if (neg || b[p] === 0x2b) p++;
  let v = 0;
  while (isDigit(b[p] ?? 0)) v = (Math.imul(v, 10) + (b[p++] ?? 0) - 0x30) | 0;
  return neg ? -v | 0 : v;
}

/** sprintf "%4.4d" / "%2.2d": at least `digits` digits after the sign. */
function pad(v: number, digits: number): string {
  const s = Math.abs(v).toString().padStart(digits, "0");
  return v < 0 ? `-${s}` : s;
}

/**
 * The text part of FixCSVdates for one file: returns the rewritten bytes, or null if no date
 * was reversed (C then leaves the file alone). The text ends at the first NUL, as C's
 * string loops do.
 *
 * Deviation: C writes into a buffer of twice the file size, which degenerate lines (a "--"
 * line becomes a 10-character date) can overflow; here the output just grows.
 */
export function fixCsvText(file: Uint8Array): Uint8Array | null {
  const end = file.indexOf(0);
  const b = end < 0 ? file : file.subarray(0, end);
  const at = (p: number): number => b[p] ?? 0;
  const out: number[] = [];
  let corrected = false;
  let p = 0;
  // skip first line (header)
  while (at(p) && at(p) !== CR && at(p) !== LF) out.push(at(p++));
  while (at(p) === CR || at(p) === LF) out.push(at(p++));
  // process each line of file
  while (at(p)) {
    let y = atol(b, p);
    while (at(p) && at(p) !== MINUS) p++;
    if (at(p)) p++;
    let m = atol(b, p);
    while (at(p) && at(p) !== MINUS) p++;
    if (at(p)) p++;
    let d = atol(b, p);
    while (at(p) && isDigit(at(p))) p++;
    // swap month and year if month > year (reversed date)
    if (d > y) {
      [y, m, d] = [d, y, m];
      corrected = true;
    }
    for (const c of `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`) out.push(c.charCodeAt(0));
    while (at(p) && at(p) !== CR && at(p) !== LF) out.push(at(p++));
    while (at(p) === CR || at(p) === LF) out.push(at(p++));
  }
  return corrected ? Uint8Array.from(out) : null;
}

/**
 * Port of FixCSVdates: every *.csv of the game folder that exists in AppData is read and,
 * if a date was reversed, rewritten from its start (C does not truncate the file).
 */
export function fixCsvDates(files: KFiles): void {
  for (let found = files.findFirst("*.csv", DIR_GAME); found; found = files.findNext()) {
    // BuildPath(fname, DIR_GAME, TRUE) + _stat: only files in AppData
    if (!files.userData.stat([files.game, found.name])) continue;
    const st = files.stat(found.name, DIR_GAME);
    if (!st) continue;
    const fd = files.open(found.name, O_WRBIN, DIR_GAME);
    if (fd === -1) continue;
    const data = new Uint8Array(st.size);
    if (files.read(fd, data) === st.size) {
      const fixed = fixCsvText(data);
      if (fixed) {
        files.seek(fd, 0, SEEK_SET);
        files.write(fd, fixed);
      }
    }
    files.close(fd);
  }
  files.findClose();
}

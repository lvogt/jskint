// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * The INI file functions of SYS_GETSYSTEMDATA (sub-functions 100-117): the globals INIbuf,
 * INIsize, INIused, pINIsec and pINIvar and the helpers GetChksum, FindSec, FindVar,
 * INIopenHole, INIcloseHole and GetOctDecHex of pmach.c, and the work of the `case 100` ...
 * `case 117` labels. The C code edits a malloc'd text buffer with raw pointers; here the
 * buffer is a `Uint8Array` and the pointers are indices into it (`null` for NULL).
 *
 * The buffer holds the file with a changed section header: `[LLLLfxxxxx=Name]`, where LLLL
 * is the section's length (a DWORD), f a flags byte (bit 0: bad checksum) and the rest
 * unused. Everything is ported as it is, quirks included (see the cases of `addVarStr` and
 * `readFile`).
 *
 * Deliberate differences (C undefined behaviour):
 * - A read or write outside the buffer throws `IniFault` (a `MemoryFault`; C touches whatever
 *   follows the malloc block). Inside the allocated size the buffer starts out zeroed.
 * - A section length <= 0 where C would walk the sections would loop forever or move
 *   backwards: `IniFault`.
 * - Output text (iniGetStr and the like) is collected first and written to K memory in one
 *   piece, so a fault leaves K memory unchanged.
 */
import { MemoryFault } from "../address-space.ts";
import { DIR_GAME, O_RDBIN, O_WRBINNEW, SEEK_END, SEEK_SET } from "../constants.ts";
import { sx8 } from "../cpu/bits.ts";
import type { KFiles } from "../vfs/kfiles.ts";

/** The INI buffer was accessed outside its allocated size (or a loop could not end). */
export class IniFault extends MemoryFault {
  override name = "IniFault";
}

/** INIchunkslop: extra bytes allocated when the buffer grows. */
const SLOP = 2048;

const NUL = 0;
const TAB = 9;
const LF = 10;
const CR = 13;
const SPACE = 32;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const LBRACKET = 0x5b;
const RBRACKET = 0x5d;
const EQUALS = 0x3d;
const MINUS = 0x2d;

const isWhite = (c: number): boolean => c === SPACE || c === TAB;
const isEol = (c: number): boolean => c === CR || c === LF;

/** GetSystemEOL on the Windows build. */
const EOL: readonly number[] = [CR, LF];

const ascii = (text: string): number[] => Array.from(text, (ch) => ch.charCodeAt(0));

/** `tolower` in the "C" locale. */
const lower = (c: number): number => (c >= 0x41 && c <= 0x5a ? c + 0x20 : c);

/** A string (or other output) for the K program: the bytes, ending with NUL, and R16. */
export interface IniText {
  r16: number;
  /** What C stores at pMem: the characters and the NUL after them. */
  out: Uint8Array;
}

export class IniBuffer {
  /** INIbuf (`null` = NULL). Its length is INIsize. */
  #buf: Uint8Array | null = null;
  /** INIused. */
  #used = 0;
  /** pINIsec and pINIvar, as indices into the buffer. */
  #sec: number | null = null;
  #var: number | null = null;

  get #b(): Uint8Array {
    if (!this.#buf) throw new IniFault(0);
    return this.#buf;
  }

  #rd(i: number): number {
    const b = this.#b;
    if (i < 0 || i >= b.length) throw new IniFault(i);
    return b[i] ?? 0;
  }

  #wr(i: number, v: number): void {
    const b = this.#b;
    if (i < 0 || i >= b.length) throw new IniFault(i);
    b[i] = v;
  }

  get #s(): number {
    if (this.#sec === null) throw new IniFault(0);
    return this.#sec;
  }

  get #v(): number {
    if (this.#var === null) throw new IniFault(0);
    return this.#var;
  }

  #range(i: number, n: number): void {
    if (n < 0 || i < 0 || i + n > this.#b.length) throw new IniFault(i);
  }

  /** `*((DWORD*)(buf + i))` */
  #rdU32(i: number): number {
    this.#range(i, 4);
    const b = this.#b;
    return u32(b, i);
  }

  #wrU32(i: number, v: number): void {
    this.#range(i, 4);
    const b = this.#b;
    b[i] = v & 0xff;
    b[i + 1] = (v >>> 8) & 0xff;
    b[i + 2] = (v >>> 16) & 0xff;
    b[i + 3] = (v >>> 24) & 0xff;
  }

  /** `*((long*)(pINIsec+1)) += delta` */
  #addSecLen(delta: number): void {
    const s = this.#s;
    this.#wrU32(s + 1, (this.#rdU32(s + 1) + delta) >>> 0);
  }

  // ---- the macros and helpers before SysFunc() ----------------------------------------------

  /** INIskipwhite */
  #skipWhite(p: number): number {
    while (isWhite(this.#rd(p))) p++;
    return p;
  }

  /** INIskipline */
  #skipLine(p: number): number {
    while (this.#rd(p) !== NUL && !isEol(this.#rd(p))) p++;
    while (this.#rd(p) !== NUL && isEol(this.#rd(p))) p++;
    return p;
  }

  /** INIskipwhiteALL */
  #skipWhiteAll(p: number): number {
    do {
      p = this.#skipWhite(p);
      if (isEol(this.#rd(p))) p = this.#skipLine(p);
    } while (isWhite(this.#rd(p)) || isEol(this.#rd(p)));
    return p;
  }

  /** strnicmp(buf + p, name, name.length) == 0 (msvcrt `_strnicmp`, "C" locale). */
  #nameMatches(p: number, name: Uint8Array): boolean {
    for (let i = 0; i < name.length; i++) {
      const a = lower(this.#rd(p + i));
      if (a !== lower(name[i] ?? 0)) return false;
      if (a === NUL) return true;
    }
    return true;
  }

  /** GetChksum over `len` bytes at `p`. */
  #chksum(p: number, len: number): number {
    this.#range(p, len);
    const b = this.#b;
    let sum = 0;
    let dw = len >>> 2;
    while (dw--) {
      sum = (sum + u32(b, p)) >>> 0;
      p += 4;
    }
    len &= 3;
    dw = 0;
    // C: `*p++` of a `char *`, signed in TDM-GCC: a byte >= 0x80 sets the upper bits
    while (len--) dw = (dw << 8) | sx8(b[p++] ?? 0);
    return (sum + dw) >>> 0;
  }

  /** GetOctDecHex: the number at `p`; `ok` is the C return value, `p` the new position. */
  #octDecHex(p: number): { ok: boolean; val: number; p: number } {
    let ok = false;
    let val = 0;
    let c = this.#rd(p);
    if (c >= 0x30 && c <= 0x39) {
      if (c === 0x30) {
        // OCT or HEX
        p++;
        c = this.#rd(p);
        if (c === 0x58 || c === 0x78) {
          // HEX
          p++;
          c = upper(this.#rd(p));
          while ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46)) {
            p++;
            c -= 0x30;
            if (c > 9) c -= 7;
            val = (val * 16 + c) >>> 0;
            c = upper(this.#rd(p));
          }
        } else {
          // OCT
          p--;
          c = 0x30;
          do {
            p++;
            val = (val * 8 + (c - 0x30)) >>> 0;
            c = this.#rd(p);
          } while (c >= 0x30 && c <= 0x37);
        }
      } else {
        // DEC
        do {
          p++;
          val = (val * 10 + (c - 0x30)) >>> 0;
          c = this.#rd(p);
        } while (c >= 0x30 && c <= 0x39);
      }
      ok = true;
    }
    return { ok, val, p };
  }

  /**
   * FindSec / the search of `case 103`: pINIsec = the section (true) or the NUL at the end
   * (false); pINIvar = NULL.
   */
  #findSec(name: Uint8Array): boolean {
    this.#var = null;
    let s = 0;
    this.#sec = s;
    while (this.#rd(s) !== NUL) {
      if (this.#rd(s) === LBRACKET) {
        const secName = s + 12; // skip [0xCHECKSUM=
        if (this.#nameMatches(secName, name) && this.#rd(secName + name.length) === RBRACKET) {
          return true;
        }
      }
      const step = this.#rdU32(s + 1) | 0;
      if (step <= 0) throw new IniFault(s);
      s += step;
      this.#sec = s;
    }
    return false;
  }

  /**
   * FindVar: pINIvar = the start of the variable's line (returns its length including the
   * end-of-line sequence), or the next section's '[' / the NUL at the end (returns 0).
   */
  #findVar(name: Uint8Array): number {
    if (this.#buf === null || this.#sec === null) return 0;
    let v = this.#sec + 13;
    this.#var = v;
    v = this.#skipLine(v); // skip the section line
    this.#var = v;
    while (this.#rd(v) !== NUL) {
      v = this.#skipWhiteAll(v);
      this.#var = v;
      if (this.#rd(v) === LBRACKET) return 0; // all new variable, didn't exist before
      if (this.#nameMatches(v, name)) {
        let t = v + name.length;
        if (this.#rd(t) === EQUALS) {
          t = this.#skipLine(t);
          return t - v; // pINIvar is at the beginning of the VAR line
        }
        // start of found variable matched, but is longer than what we're looking for
      }
      v = this.#skipLine(v);
      this.#var = v;
    }
    return 0;
  }

  /** INIopenHole: opens `len` bytes at `s`. */
  #openHole(s: number, len: number): void {
    const b = this.#b;
    if (len < 0 || s < 0 || s > this.#used) throw new IniFault(s);
    if (this.#used + len > b.length) {
      // need to increase size of buffer
      const m = new Uint8Array(b.length + len + SLOP);
      m.set(b.subarray(0, s)); // stuff above the hole
      m.set(b.subarray(s, this.#used), s + len); // stuff below the hole
      if (this.#sec !== null) this.#sec += this.#sec > s ? len : 0;
      if (this.#var !== null) this.#var += this.#var > s ? len : 0;
      this.#buf = m;
      this.#used += len;
    } else {
      b.copyWithin(s + len, s, this.#used);
      if (this.#sec !== null && this.#sec > s) this.#sec += len;
      if (this.#var !== null && this.#var > s) this.#var += len;
      this.#used += len;
    }
  }

  /** INIcloseHole: removes `len` bytes at `s`. */
  #closeHole(s: number, len: number): void {
    const b = this.#b;
    if (this.#used - s < len) len = this.#used - s;
    if (len < 0 || s < 0 || s + len > this.#used) throw new IniFault(s);
    b.copyWithin(s, s + len, this.#used);
    if (this.#sec !== null && this.#sec >= s + len) this.#sec -= len;
    if (this.#var !== null && this.#var >= s + len) this.#var -= len;
    this.#used -= len;
  }

  // ---- the cases ----------------------------------------------------------------------------

  /** case 100, iniRead: returns R16 (as a DWORD). */
  read(name: string, files: KFiles): number {
    this.#buf = null;
    this.#var = this.#sec = null;
    const hFile = files.open(name, O_RDBIN, DIR_GAME);
    if (hFile !== -1) {
      const s = files.seek(hFile, 0, SEEK_END);
      if (s >= 10) {
        // one extra for NUL on last line in case no CR/LF on last line
        this.#buf = new Uint8Array(s + 1);
        files.seek(hFile, 0, SEEK_SET);
        const r = files.read(hFile, this.#buf.subarray(0, s));
        this.#wr(r, 0); // place NUL at end of buffer
        this.#used = r + 1;
        let r16 = 0; // success (C presets R16 to 1, FAIL)

        this.#sec = this.#skipWhiteAll(0);
        let wsec = this.#sec;
        while (this.#rd(wsec) !== NUL && this.#rd(wsec) === LBRACKET) {
          // find len of each section, checksum it, and compare it to the stored checksum.
          // if checksums don't match, set flag bit0.
          const got = this.#octDecHex(wsec + 1); // the checksum from the file
          let next = wsec + 1; // the start of the checksum area
          for (let i = 0; i < 10; i++) this.#wr(next++, 0); // zero it out
          let sum = wsec;
          // find the end of this SECTION
          while (sum < next || (this.#rd(sum) !== NUL && this.#rd(sum) !== LBRACKET)) sum++;
          const seclen = sum - wsec;
          const chksum = this.#chksum(wsec, seclen);
          this.#wrU32(wsec + 1, seclen); // set the length of this SECTION
          if (!got.ok || chksum !== got.val) {
            this.#wr(wsec + 5, 1); // set the BAD CHECKSUM flag
            r16 = 2;
          }
          wsec += seclen;
        }
        if (r !== s && r16 === 0) r16 = 1;
        files.close(hFile);
        return r16;
      }
      // C closes the file only in the branch above: one shorter than 10 bytes stays open.
    }
    this.#buf = new Uint8Array(SLOP);
    this.#used = 1;
    return 0xffffffff; // didn't exist, buffer created
  }

  /** case 101 / iniWrite: returns R16. */
  write(name: string, files: KFiles): number {
    let r16 = 1;
    if (this.#buf !== null) {
      const hFile = files.open(name, O_WRBINNEW, DIR_GAME);
      if (hFile !== -1) {
        let wsec = 0;
        // for each section
        while (this.#rd(wsec) === LBRACKET) {
          // save the checksum "internal variables" area and zero it out
          const sum = wsec + 1;
          this.#range(sum, 10);
          const saved = this.#b.slice(sum, sum + 10);
          this.#b.fill(0, sum, sum + 10);
          // the section LENGTH
          const len = u32(saved, 0);
          if (len === 0) throw new IniFault(wsec);
          const chksum = this.#chksum(wsec, len);
          // write its ASCII value into the checksum area for this section
          const chk = ascii(`0x${chksum.toString(16).toUpperCase().padStart(8, "0")}`);
          this.#b.set(chk, sum);
          this.#range(wsec, len);
          // and write this section to the file
          if (len !== files.write(hFile, this.#b.subarray(wsec, wsec + len)) >>> 0) r16 = 0;
          // now restore "internal variables" area
          this.#b.set(saved, sum);
          wsec += len;
        }
        files.close(hFile);
      } else r16 = 0;
    } else r16 = 0;
    return r16;
  }

  /** case 102, iniClose. */
  close(): void {
    this.#buf = null;
  }

  /** case 103, iniFindSec: R16. */
  findSec(name: Uint8Array): number {
    this.#var = null; // need a iniFindVar before iniGetNum or iniGetStr
    if (this.#buf !== null) return this.#findSec(name) ? 1 : 0;
    return 0;
  }

  /** case 104, iniFindVar: R16. */
  findVar(name: Uint8Array): number {
    if (this.#buf !== null && this.#sec !== null) {
      if (this.#findVar(name)) {
        // skip to variable values, now ready for iniGetNum and/or iniGetStr
        let v = this.#v;
        while (this.#rd(v) !== NUL) {
          const c = this.#rd(v++);
          if (c === EQUALS) break;
        }
        this.#var = v;
        return 1;
      }
    }
    return 0;
  }

  /** case 105, iniGetNum: R16 and the DWORD to store (null: nothing is stored). */
  getNum(): { r16: number; value: number | null } {
    let r16 = 0;
    if (this.#buf !== null && this.#var !== null) {
      let v = this.#skipWhite(this.#var);
      let sign = false;
      if (this.#rd(v) === MINUS) {
        sign = true;
        v++;
      }
      const n = this.#octDecHex(v);
      v = n.p;
      this.#var = v;
      if (n.ok) r16 = 1;
      let val = n.val;
      if (sign) val = (0 - val) >>> 0;
      return { r16, value: val };
    }
    return { r16, value: null };
  }

  /** case 106, iniGetStr. */
  getStr(maxlen: number): IniText {
    const out: number[] = [];
    let r16 = 0;
    if (this.#buf !== null && this.#var !== null) {
      let v = this.#skipWhite(this.#var);
      this.#var = v;
      let c = sx8(this.#rd(v));
      if (c === QUOTE) {
        v++;
        while (
          out.length + 1 < maxlen &&
          (c = sx8(this.#rd(v))) !== 0 &&
          c !== QUOTE &&
          c >= SPACE &&
          (c !== BACKSLASH || this.#rd(v + 1) !== 0)
        ) {
          if (c === BACKSLASH) c = sx8(this.#rd(++v));
          out.push(c & 0xff);
          v++;
        }
        if (this.#rd(v) === QUOTE) {
          v++;
          r16 = out.length; // the length of the found string
        } else r16 = 0xffffffff; // string longer than buffer
        this.#var = v;
      }
    }
    out.push(0);
    return { r16, out: Uint8Array.from(out) };
  }

  /** case 107, iniSetSec: R16. */
  setSec(name: Uint8Array): number {
    let r16 = 0;
    if (this.#buf !== null) {
      if (!this.#findSec(name)) {
        // add it (pINIsec is pointing to the end of file)
        const len = name.length;
        const seclen = len + EOL.length + 13; // +2 for []'s, +1 for '=', +10 for 0xCHECKSUM
        this.#openHole(this.#s, seclen);
        let p = this.#s;
        this.#range(p, seclen);
        const b = this.#b;
        b[p++] = LBRACKET;
        for (let i = 0; i < 10; i++) b[p++] = 0; // clear checksum area for LENGTH and FLAGS
        b[p++] = EQUALS;
        b.set(name, p);
        p += len;
        b[p++] = RBRACKET;
        for (const e of EOL) b[p++] = e;
        this.#wrU32(this.#s + 1, seclen);
        this.#var = null;
        r16 = 1;
      } else r16 = 1;
    }
    return r16;
  }

  /** case 108, iniSetVariable: R16. */
  setVar(name: Uint8Array, value: Uint8Array): number {
    const namlen = name.length;
    const varlen = value.length;
    const newlen = namlen + 1 + varlen + EOL.length; // +1 for '='
    if (this.#buf === null || this.#sec === null) return 0;
    const oldlen = this.#findVar(name);
    const at = this.#v;
    if (oldlen > newlen) this.#closeHole(at, oldlen - newlen);
    else if (newlen !== oldlen) this.#openHole(at, newlen - oldlen);
    this.#addSecLen(newlen - oldlen); // adjust SECTION LENGTH
    this.#putVar(name, value);
    return 1;
  }

  /** The tail of case 108: name, '=', value, EOL at pINIvar (which moves past them). */
  #putVar(name: Uint8Array, value: Uint8Array): void {
    let v = this.#v;
    this.#range(v, name.length + 1 + value.length + EOL.length);
    const b = this.#b;
    b.set(name, v);
    v += name.length;
    b[v++] = EQUALS;
    b.set(value, v);
    v += value.length;
    for (const e of EOL) b[v++] = e;
    this.#var = v;
  }

  /** case 109, iniDelSection. */
  delSec(): void {
    if (this.#buf !== null && this.#sec !== null) {
      const len = this.#rdU32(this.#sec + 1) | 0;
      this.#closeHole(this.#sec, len);
      this.#sec = 0;
      this.#var = null;
    }
  }

  /** case 110, iniDelVariable: R16. */
  delVar(name: Uint8Array): number {
    if (this.#buf !== null && this.#sec !== null) {
      const oldlen = this.#findVar(name);
      if (oldlen) {
        this.#closeHole(this.#v, oldlen);
        this.#addSecLen(-oldlen);
        return 1;
      }
    }
    return 0;
  }

  /** case 111, iniNextSection. */
  nextSec(maxlen: number): IniText {
    const out: number[] = [];
    let r16 = 0;
    if (this.#buf !== null && this.#sec !== null) {
      this.#sec += this.#rdU32(this.#sec + 1) | 0;
      if (this.#rd(this.#sec) !== NUL) {
        let p = this.#sec + 12; // skip [0xCHECKSUM=
        while (out.length + 1 < maxlen && this.#rd(p) !== RBRACKET) out.push(this.#rd(p++));
        r16 = out.length + 1 < maxlen || this.#rd(p) === RBRACKET ? out.length : 0xffffffff;
      } else this.#sec = null;
      this.#var = null;
    }
    out.push(0);
    return { r16, out: Uint8Array.from(out) };
  }

  /** case 112, iniDelAll. */
  delAll(): void {
    if (this.#buf !== null) {
      this.#used = 1;
      this.#wr(0, 0);
      this.#sec = this.#var = null;
    }
  }

  /** case 113, iniEndVar: R16. */
  endVar(): number {
    let r16 = 1; // preset to TRUE, is end of cur var data
    if (this.#buf !== null && this.#var !== null) {
      this.#var = this.#skipWhite(this.#var);
      r16 = this.#rd(this.#var) === NUL || isEol(this.#rd(this.#var)) ? 1 : 0;
    }
    return r16;
  }

  /** case 114, iniBadSum: R16. */
  badSum(): number {
    if (this.#buf !== null && this.#sec !== null) return this.#rd(this.#sec + 5) & 1;
    return 0;
  }

  /** case 115, iniAddVarNum: R16. `val` and `form` are R14 and R13 (DWORDs). */
  addVarNum(name: Uint8Array, val: number, form: number): number {
    val |= 0;
    form |= 0;
    const u = val >>> 0;
    let text: string;
    if (form === 2) text = ` 0x${u.toString(16).toUpperCase().padStart(8, "0")}`;
    else if (form === 1) text = ` 0${u.toString(8)}`;
    else text = ` ${String(val)}`;
    const num = ascii(text);
    const namlen = name.length;
    const varlen = num.length;
    const newlen = namlen + 1 + varlen + EOL.length; // +1 for '='
    if (this.#buf === null || this.#sec === null) return 0;
    const oldlen = this.#findVar(name);
    let v = this.#v;
    if (oldlen) {
      // var existed before
      this.#openHole(v + oldlen, varlen);
      this.#addSecLen(varlen); // adjust SECTION LENGTH
      v = this.#v;
      v += oldlen - EOL.length; // overwrite previous EOL and new hole with the formatted string
    } else {
      // else variable didn't exist before, create it
      this.#openHole(v, newlen);
      this.#addSecLen(newlen);
      v = this.#v;
      this.#range(v, namlen + 1);
      this.#b.set(name, v);
      v += namlen;
      this.#b[v++] = EQUALS;
    }
    this.#range(v, varlen + EOL.length);
    for (const c of num) this.#b[v++] = c;
    for (const e of EOL) this.#b[v++] = e; // output eol sequence
    this.#var = null; // not in a good place to do further work
    return 1;
  }

  /**
   * case 116, iniAddVarStr: R16. For a variable that did not exist before, C opens a hole of
   * only `namlen + (formvlen - varlen)` bytes but then writes `namlen + 1 + formvlen + eollen`
   * (and counts the longer length in the section): the text runs over what follows the hole
   * (the next section, or the NUL at the end of the buffer). Kept as in C.
   */
  addVarStr(name: Uint8Array, str: Uint8Array): number {
    const namlen = name.length;
    const varlen = str.length;
    const newlen = namlen + 1 + varlen + EOL.length; // +1 for '='
    if (this.#buf === null || this.#sec === null) return 0;
    // add 3 to target length, 1 for leading space, 2 for surrounding quotes, and one more
    // for every '\' or '"' in the string, which needs to be escaped by a '\'
    let formvlen = varlen + 3;
    for (const c of str) if (c === BACKSLASH || c === QUOTE) formvlen++;
    const oldlen = this.#findVar(name);
    let v = this.#v;
    if (oldlen) {
      this.#openHole(v + oldlen, formvlen);
      this.#addSecLen(formvlen);
      v = this.#v;
      v += oldlen - EOL.length;
    } else {
      this.#openHole(v, namlen + (formvlen - varlen));
      this.#addSecLen(newlen + (formvlen - varlen));
      v = this.#v;
      this.#range(v, namlen + 1);
      this.#b.set(name, v);
      v += namlen;
      this.#b[v++] = EQUALS;
    }
    const text: number[] = [SPACE, QUOTE]; // leading space and quote
    for (const c of str) {
      if (c === BACKSLASH || c === QUOTE) text.push(BACKSLASH);
      text.push(c);
    }
    text.push(QUOTE, ...EOL);
    this.#range(v, text.length);
    this.#b.set(text, v);
    this.#var = null;
    return 1;
  }

  /** case 117, iniNextVar. `out` is null where C leaves pMem alone. */
  nextVar(maxlen: number): { r16: number; out: Uint8Array | null } {
    const out: number[] = [];
    let r16 = 0;
    if (this.#buf !== null && this.#sec !== null) {
      if (this.#var === null) {
        // first time after iniFindSec
        const v = this.#skipLine(this.#sec + 12);
        this.#var = v;
        if (this.#rd(v) === NUL || this.#rd(v) === LBRACKET) {
          this.#var = this.#sec = null;
          return { r16, out: null };
        }
      }
      let v = this.#var;
      let c: number;
      while (out.length + 1 < maxlen && (c = this.#rd(v)) !== NUL && !isEol(c)) {
        if (c === BACKSLASH) c = this.#rd(++v);
        out.push(c);
        v++;
      }
      r16 = this.#rd(v) !== NUL && isEol(this.#rd(v)) ? out.length : 0xffffffff;
      v = this.#skipLine(v);
      this.#var = v;
      if (this.#rd(v) === NUL || this.#rd(v) === LBRACKET) this.#var = this.#sec = null;
    }
    out.push(0);
    return { r16, out: Uint8Array.from(out) };
  }
}

/** `*(DWORD*)(b + i)` (the caller has checked the range). */
function u32(b: Uint8Array, i: number): number {
  return new DataView(b.buffer, b.byteOffset, b.length).getUint32(i, true);
}

/** `toupper` in the "C" locale. */
function upper(c: number): number {
  return c >= 0x61 && c <= 0x7a ? c - 0x20 : c;
}

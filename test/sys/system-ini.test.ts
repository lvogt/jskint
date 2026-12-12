// SYS_GETSYSTEMDATA 100-117 (the INI file functions), SYS_GETEOL and sub-functions 0, 1 and
// 3 against the original SysFunc() case compiled to wasm (reference/sys-harness.c). The INI
// buffer is state in both implementations: the cases run as a random sequence of operations
// on a small vocabulary of sections and variables, over one shared file that both sides
// read and write (compared after every case).
import { describe, expect, it } from "vitest";

import {
  REG_13,
  REG_14,
  REG_15,
  REG_39,
  REG_95,
  SYS_GETEOL,
  SYS_GETSYSTEMDATA,
} from "../../src/core/constants.ts";
import { createRefSys, type RefSys } from "../reference/ref-sys.ts";
import { fuzzSysFunc, type Rng, type SysCase } from "./differential.ts";
import type { TestEnv } from "./env.ts";

const ref = createRefSys();
const FILE = ["GAME", "KASM.INI"];

const text = (s: string): Uint8Array => Uint8Array.from(s, (ch) => ch.charCodeAt(0));
const pick = <T>(r: Rng, items: readonly T[]): T => items[r.int(items.length)] as T;

// Names differing only in case or being prefixes of each other exercise the case-insensitive
// search and its "matched, but longer" path.
const SECTIONS = ["Alpha", "beta", "Alp", "ALPHA"];
const VARIABLES = ["x", "Y", "co", "col", "X"];
// " caf\xe9" ends lines (and sections) in a byte >= 0x80: GetChksum's signed-char tail
const VALUES = [
  " 12",
  " -5",
  " 0x1F",
  " 017",
  ' 7 "a b" 0x10',
  ' "text"',
  ' "q\\"uote\\\\"',
  "",
  " caf\xe9",
];
// the long string grows the buffer past its first INIchunkslop
const STRINGS = [
  "",
  "abc",
  'say "hi"',
  "back\\slash",
  "café",
  "a b c d e f g h i j",
  "L".repeat(2500),
];
/** Lines that are not variables: blank, white space, a comment, an indented variable. */
const OTHER_LINES = ["", "   ", "\t; a comment", "  x= 3"];

/** A section of a file: the header with its checksum (right, or wrong if `bad`) and lines. */
function section(name: string, lines: string[], eol: string, bad: boolean): number[] {
  const body = text(`=${name}]${eol}${lines.map((l) => l + eol).join("")}`);
  const bytes = [0x5b, ...new Array<number>(10).fill(0), ...body];
  const at = (j: number): number => bytes[j] ?? 0;
  let sum = 0;
  let i = 0;
  for (; i + 4 <= bytes.length; i += 4) {
    sum = (sum + (at(i) | (at(i + 1) << 8) | (at(i + 2) << 16) | (at(i + 3) << 24))) >>> 0;
  }
  let tail = 0;
  for (; i < bytes.length; i++) tail = (tail << 8) | ((at(i) << 24) >> 24); // signed char
  sum = (sum + tail) >>> 0;
  if (bad) sum ^= 0x1234;
  const chk = text(`0x${sum.toString(16).toUpperCase().padStart(8, "0")}`);
  bytes.splice(1, 10, ...chk);
  return bytes;
}

/** A random INI file as the original would read it (mostly well-formed). */
function randomFile(r: Rng): Uint8Array | null {
  const k = r.int(20);
  if (k < 3) return null;
  if (k === 3) return text("tiny");
  if (k === 4) return text("\r\n  garbage that is not an ini file at all\r\n");
  const eol = r.chance(0.8) ? "\r\n" : "\n";
  const out: number[] = [];
  const count = 1 + r.int(4);
  for (let s = 0; s < count; s++) {
    const lines: string[] = [];
    for (let v = 1 + r.int(4); v > 0; v--) {
      if (r.chance(0.15)) lines.push(pick(r, OTHER_LINES));
      lines.push(`${pick(r, VARIABLES)}=${pick(r, VALUES)}`);
    }
    out.push(...section(pick(r, SECTIONS), lines, eol, r.chance(0.15)));
  }
  if (r.chance(0.2) && out[out.length - 1] === 0x0a) out.pop(); // no EOL on the last line
  return Uint8Array.from(out);
}

function put(c: SysCase, offset: number, s: string): void {
  c.blocks[0]?.set(text(s), offset);
  if (c.blocks[0]) c.blocks[0][offset + s.length] = 0;
}

type Op = [op: number, weight: number];
const OPS: Op[] = [
  [100, 9],
  [101, 6],
  [102, 1],
  [103, 12],
  [104, 12],
  [105, 8],
  [106, 8],
  [107, 8],
  [108, 10],
  [109, 3],
  [110, 4],
  [111, 6],
  [112, 1],
  [113, 3],
  [114, 2],
  [115, 8],
  [116, 8],
  [117, 8],
];
const TOTAL = OPS.reduce((n, [, w]) => n + w, 0);

/** Likely next operations after one, so that random sequences get past the first lookup. */
const FOLLOW: Record<number, number[]> = {
  100: [103, 107, 111, 117, 114],
  103: [104, 104, 108, 115, 116, 117, 110, 114, 111, 109],
  104: [105, 106, 113, 105, 106],
  105: [105, 106, 113, 104],
  106: [106, 105, 113, 104, 106],
  107: [108, 115, 116, 104],
  108: [104, 103, 108, 115, 116, 101],
  115: [104, 103, 115, 116, 101],
  116: [104, 103, 115, 116, 101],
  111: [104, 111, 117, 114, 109],
  117: [117, 111, 104],
};
let lastOp = 100;

function chooseOp(r: Rng): number {
  const follow = FOLLOW[lastOp];
  if (follow && r.chance(0.65)) return (lastOp = pick(r, follow));
  lastOp = chooseRandomOp(r);
  return lastOp;
}

function chooseRandomOp(r: Rng): number {
  let n = r.int(TOTAL);
  for (const [op, w] of OPS) {
    if (n < w) return op;
    n -= w;
  }
  return 100;
}

/** Sets R95 (the sub-function) and the arguments of a random INI operation. */
function prepareIni(c: SysCase, r: Rng): void {
  const op = chooseOp(r);
  const a = 0x100 + r.int(0x4000);
  const b = a + 0x200 + r.int(0x4000);
  c.regs[REG_95] = op;
  c.view.setUint32(REG_15, a, true);
  c.view.setUint32(REG_14, b, true);
  c.view.setUint16(
    REG_39,
    pick(r, [0, 1, 2, 5, 8, 20, 64, 64, 64, 64, 1000, r.int(0x10000)]),
    true,
  );
  switch (op) {
    case 100:
    case 101:
      put(c, a, "KASM.INI");
      break;
    case 103:
    case 107:
      put(c, a, r.chance(0.05) ? "" : pick(r, SECTIONS));
      break;
    case 104:
    case 110:
      put(c, a, pick(r, VARIABLES));
      break;
    case 108:
      put(c, a, pick(r, VARIABLES));
      put(c, b, pick(r, VALUES).trim() ? pick(r, VALUES) : "");
      break;
    case 115:
      put(c, a, pick(r, VARIABLES));
      c.view.setUint32(REG_14, r.chance(0.5) ? r.int(100) - 30 : r.u32(), true);
      c.view.setUint32(REG_13, r.chance(0.9) ? r.int(3) : r.u32(), true);
      break;
    case 116:
      put(c, a, pick(r, VARIABLES));
      put(c, b, pick(r, STRINGS));
      break;
    default:
      break;
  }
}

function setBothFiles(env: TestEnv, refSys: RefSys, content: Uint8Array | null): void {
  refSys.file.set(content);
  if (content) env.files.userData.writeFile(FILE, content);
  else env.files.userData.remove(FILE);
}

describe.skipIf(!ref)("SYS_GETSYSTEMDATA INI functions against the original", () => {
  it("random sequences of operations", () => {
    if (!ref) return;
    let current: Uint8Array | null = null;
    const compared = fuzzSysFunc(ref, SYS_GETSYSTEMDATA, {
      runs: Number(process.env["INI_RUNS"] ?? 20000),
      prepare: prepareIni,
      beforeCase: (env, refSys, r) => {
        // a new file for iniRead (otherwise both keep the one the last case left)
        if (r.chance(0.08)) {
          current = randomFile(r);
          setBothFiles(env, refSys, current);
        }
      },
      afterCase: (env, refSys) => {
        const ts = env.files.userData.readFile(FILE);
        const c = refSys.file.get();
        if (ts?.length !== c?.length || (ts && c && Buffer.compare(ts, c) !== 0)) {
          return [
            `file: ts ${JSON.stringify(ts && Buffer.from(ts).toString("latin1"))} c ${JSON.stringify(c && Buffer.from(c).toString("latin1"))}`,
          ];
        }
        current = ts;
        return [];
      },
      onDiscard: (env, refSys) => {
        for (const side of [env.cpu.regBytes, refSys.regs]) side[REG_95] = 102;
        env.call(SYS_GETSYSTEMDATA);
        refSys.call(SYS_GETSYSTEMDATA);
        refSys.heapReset();
        setBothFiles(env, refSys, current);
      },
    });
    expect(compared).toBeGreaterThan(1000);
  });
});

describe.skipIf(!ref)("SYS_GETEOL and the fixed strings against the original", () => {
  it("SYS_GETEOL", () => {
    if (!ref) return;
    fuzzSysFunc(ref, SYS_GETEOL);
  });

  it("SYS_GETSYSTEMDATA 0, 1 and 3", () => {
    if (!ref) return;
    fuzzSysFunc(ref, SYS_GETSYSTEMDATA, {
      prepare: (c, r) => {
        c.regs[REG_95] = pick(r, [0, 1, 3]);
        c.view.setUint32(REG_15, r.int(0x8000), true);
      },
    });
  });
});

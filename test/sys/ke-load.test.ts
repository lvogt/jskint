// SYS_LOADKE / SYS_UNLOADKE / SYS_MSGKE (no differential tests: the reference harness has a
// single .KE). The loaded .KEs are hand-built images (ke-image.ts) in the game folder.
import { describe, expect, it } from "vitest";

import {
  KHDR_BEGIN_STARTUP,
  KHDR_KEY_DOWN,
  KHDR_SHUT_DOWN,
  REG_0,
  REG_3,
  REG_4,
  REG_5,
  REG_6,
  REG_7,
  REG_8,
  REG_11,
  REG_12,
  REG_13,
  REG_14,
  REG_15,
  REG_20,
  REG_32,
  REG_39,
  REG_95,
  SYS_LOADKE,
  SYS_MSGKE,
  SYS_SLEEP,
  SYS_UNLOADKE,
} from "../../src/core/constants.ts";
import { KELoadError, loadKE } from "../../src/core/ke.ts";
import { keMsg, ProgramExit } from "../../src/core/ke-msg.ts";
import { HandleFault } from "../../src/core/sys/args.ts";
import { createTestEnv, type TestEnv } from "./env.ts";
import { HALT, keImage, ldiB, ldiD, ldiW, NOP, SM, sysFunc, TERM } from "./ke-image.ts";

/** SUB.KE: BEGIN_STARTUP sets R20, KEY_DOWN sets R39 = R15's arg, SHUT_DOWN sets R20 again. */
const SUB = keImage({
  handlers: {
    [KHDR_BEGIN_STARTUP]: [...ldiD(REG_20, 0x5717), ...ldiD(REG_6, 0x66), HALT],
    [KHDR_KEY_DOWN]: [SM, ...ldiW(REG_39, 0x1234), ...ldiD(REG_3, 0x99), HALT],
    [KHDR_SHUT_DOWN]: [...ldiD(REG_20, 0xdead), HALT],
  },
});

function setup(files: Record<string, Uint8Array> = { "SUB.KE": SUB.file }): TestEnv {
  const env = createTestEnv();
  for (const [name, data] of Object.entries(files)) {
    env.files.install.writeFile(["GAME", name], data);
  }
  env.mems[0]?.bytes.set(new TextEncoder().encode("SUB\0..\\X\0"), 0x100);
  env.cpu.setRegU8(REG_95, 0);
  env.cpu.setRegU32(REG_15, 0x100);
  return env;
}

/** Records the base of every block mapped from now on. */
function trackMaps(env: TestEnv): number[] {
  const space = env.cpu.space;
  const map = space.map.bind(space);
  const bases: number[] = [];
  space.map = (mem, base) => {
    const mapped = map(mem, base);
    bases.push(mapped);
    return mapped;
  };
  return bases;
}

const isMapped = (env: TestEnv, address: number): boolean =>
  env.cpu.space.locate(address, 1) !== -1;

/** Sets the registers SendMsgKE restores to recognizable values. */
function callerRegs(env: TestEnv): number[] {
  const values = [0x103, 0x104, 0x105, 0x106, 0x107, 0x108];
  [REG_3, REG_4, REG_5, REG_6, REG_7, REG_8].forEach((r, i) =>
    env.cpu.setRegU32(r, values[i] ?? 0),
  );
  return values;
}

function regs(env: TestEnv): number[] {
  return [REG_3, REG_4, REG_5, REG_6, REG_7, REG_8].map((r) => env.cpu.getRegU32(r));
}

function load(env: TestEnv): number {
  env.call(SYS_LOADKE);
  return env.cpu.getRegU32(REG_12);
}

describe("SYS_LOADKE", () => {
  it("loads <name>.ke from the game folder and sends it BEGIN_STARTUP", () => {
    const env = setup();
    const saved = callerRegs(env);
    const handle = load(env);
    expect(handle).not.toBe(0);
    // the handler ran with arg1 = the main .KE's handle, which is also R11 (the caller)
    expect(env.cpu.getRegU32(REG_20)).toBe(0x5717);
    const main = env.cpu.getRegU32(REG_11);
    expect(main).not.toBe(0);
    expect(main).not.toBe(handle);
    expect(env.cpu.getRegU32(REG_15)).toBe(main);
    expect(env.cpu.getRegU32(REG_32)).toBe(KHDR_BEGIN_STARTUP);
    // the caller's R0 and R3-R8 are restored
    expect(env.cpu.getRegU32(REG_0)).toBe(env.ke.base);
    expect(regs(env)).toEqual(saved);
    expect(env.host.messages).toEqual([]);
  });

  it("returns 0 with C's messages when the file is missing or not a .KE", () => {
    const env = setup({ "SUB.KE": new TextEncoder().encode("not a .KE file at all") });
    expect(load(env)).toBe(0);
    env.cpu.setRegU32(REG_15, 0x110); // "X" (no such file)
    env.mems[0]?.bytes.set(new TextEncoder().encode("X\0"), 0x110);
    expect(load(env)).toBe(0);
    expect(env.host.messages).toEqual(["Not a .KE file", ".KE file not found"]);
  });

  it("is silent about a file shorter than its header says, as C", () => {
    const env = setup({ "SUB.KE": SUB.file.subarray(0, SUB.file.length - 2) });
    expect(load(env)).toBe(0);
    expect(env.host.messages).toEqual([]);
  });

  it("rejects a newer .KE and file names GetFileName refuses", () => {
    const env = setup({ "SUB.KE": keImage({ handlers: {}, major: 6 }).file });
    expect(load(env)).toBe(0);
    expect(env.host.messages).toEqual(["This .KE file requires a newer KINT.EXE"]);
    env.cpu.setRegU32(REG_15, 0x104); // "..\X"
    expect(() => {
      env.call(SYS_LOADKE);
    }).toThrow(KELoadError);
  });
});

describe("SYS_MSGKE", () => {
  it("runs the target's handler and keeps its registers except R0 and R3-R8", () => {
    const env = setup();
    const handle = load(env);
    const main = env.cpu.getRegU32(REG_11);
    const saved = callerRegs(env);
    env.cpu.signedMath = 0;
    env.cpu.setRegU32(REG_12, handle);
    env.cpu.setRegU16(REG_32, KHDR_KEY_DOWN);
    env.cpu.setRegU32(REG_15, 1);
    env.cpu.setRegU32(REG_14, 2);
    env.cpu.setRegU32(REG_13, 3);
    env.call(SYS_MSGKE);
    expect(env.cpu.getRegU16(REG_39)).toBe(0x1234);
    expect(env.cpu.getRegU32(REG_11)).toBe(main);
    expect([REG_15, REG_14, REG_13].map((r) => env.cpu.getRegU32(r))).toEqual([1, 2, 3]);
    expect(regs(env)).toEqual(saved);
    expect(env.cpu.signedMath).toBe(0); // the target's SM is undone
  });

  it("can send to the main .KE through its handle", () => {
    const env = setup();
    const view = env.mems[0]?.view;
    view?.setUint32(KHDR_KEY_DOWN, 0x200, true);
    [...ldiW(REG_39, 0x4321), HALT].forEach((w, i) => view?.setUint16(0x200 + 2 * i, w, true));
    load(env);
    env.cpu.setRegU32(REG_12, env.cpu.getRegU32(REG_11));
    env.cpu.setRegU16(REG_32, KHDR_KEY_DOWN);
    env.call(SYS_MSGKE);
    expect(env.cpu.getRegU16(REG_39)).toBe(0x4321);
    expect(env.cpu.getRegU32(REG_0)).toBe(env.ke.base);
  });

  it("throws HandleFault for handles that were never handed out", () => {
    const env = setup();
    env.cpu.setRegU32(REG_12, 0x1234);
    expect(() => {
      env.call(SYS_MSGKE);
    }).toThrow(HandleFault);
    env.cpu.setRegU32(REG_12, 0);
    expect(() => {
      env.call(SYS_MSGKE);
    }).toThrow(HandleFault);
  });
});

describe("SYS_UNLOADKE", () => {
  it("sends SHUT_DOWN and invalidates the handle", () => {
    const env = setup();
    const handle = load(env);
    env.cpu.setRegU32(REG_12, handle);
    const saved = callerRegs(env);
    env.call(SYS_UNLOADKE);
    expect(env.cpu.getRegU32(REG_20)).toBe(0xdead);
    expect(env.cpu.getRegU32(REG_15)).toBe(env.cpu.getRegU32(REG_11)); // arg1: main handle
    expect(regs(env)).toEqual(saved);
    expect(() => {
      env.call(SYS_MSGKE);
    }).toThrow(HandleFault);
    expect(() => {
      env.call(SYS_UNLOADKE);
    }).toThrow(HandleFault);
  });

  it("refuses to unload the .KE that is handling the message", () => {
    const self = keImage({ handlers: { [KHDR_KEY_DOWN]: [...sysFunc(SYS_UNLOADKE), HALT] } });
    const env = setup({ "SUB.KE": self.file });
    env.cpu.setRegU32(REG_12, load(env)); // SUB gets its own handle in R12
    env.cpu.setRegU16(REG_32, KHDR_KEY_DOWN);
    expect(() => {
      env.call(SYS_MSGKE);
    }).toThrow(HandleFault);
  });

  it("refuses to unload the main .KE", () => {
    const env = setup();
    load(env);
    env.cpu.setRegU32(REG_12, env.cpu.getRegU32(REG_11));
    expect(() => {
      env.call(SYS_UNLOADKE);
    }).toThrow(HandleFault);
  });
});

describe(".KE messages run nested (C: global PC)", () => {
  /** MAIN.KE: BEGIN_STARTUP loads SUB, KEY_DOWN unloads the .KE in R12. */
  function program(sub: Uint8Array = SUB.file) {
    const build = (nameOffset: number) =>
      keImage({
        handlers: {
          [KHDR_BEGIN_STARTUP]: [
            ...ldiD(REG_15, nameOffset),
            ...ldiB(REG_95, 0),
            ...sysFunc(SYS_LOADKE),
            ...ldiD(REG_20, 1),
            HALT,
          ],
          [KHDR_KEY_DOWN]: [...sysFunc(SYS_UNLOADKE), ...ldiD(REG_20, 2), HALT],
          [KHDR_SHUT_DOWN]: [NOP, HALT],
        },
        data: new TextEncoder().encode("SUB\0"),
      });
    const image = build(build(0).dataOffset);
    const env = setup({ "SUB.KE": sub });
    const bases = trackMaps(env);
    const main = loadKE(image.file, "MAIN.KE");
    main.base = env.cpu.space.map(main.mem);
    env.cpu.mainKE = main;
    return { env, main, bases };
  }

  it("ends the sender's handler right after SYS_LOADKE (it executes the target's HALT)", () => {
    const { env, main } = program();
    env.cpu.setRegU32(REG_20, 0);
    keMsg(env.cpu, main, KHDR_BEGIN_STARTUP, 0, 0, 0);
    // SUB's BEGIN_STARTUP set R20; MAIN's "LDI R20,=1" after the SysFunc never ran
    expect(env.cpu.getRegU32(REG_20)).toBe(0x5717);
    expect(env.cpu.getRegU32(REG_12)).not.toBe(0);
    expect(env.host.messages).toEqual([]);
  });

  it("executes the unloaded .KE's final HALT from its block, then unmaps it", () => {
    const { env, main, bases } = program();
    keMsg(env.cpu, main, KHDR_BEGIN_STARTUP, 0, 0, 0);
    const sub = bases.at(-1) ?? 0;
    keMsg(env.cpu, main, KHDR_KEY_DOWN, 0, 0, 0);
    // SUB's SHUT_DOWN ran and MAIN went on with SUB's final HALT, still mapped
    expect(env.cpu.getRegU32(REG_20)).toBe(0xdead);
    expect((env.cpu.pc - sub) >>> 0).toBeLessThan(0x1000);
    expect(isMapped(env, sub)).toBe(true);
    // the next event runs MAIN's code again; the group's next SysFunc unmaps SUB
    env.cpu.pc = main.base;
    expect(() => {
      env.call(SYS_MSGKE);
    }).toThrow(HandleFault);
    expect(isMapped(env, sub)).toBe(false);
  });

  it("does not suspend in a nested run: SLEEP goes on at once, as after C's blocking wait", () => {
    const sleeper = keImage({
      handlers: { [KHDR_BEGIN_STARTUP]: [...sysFunc(SYS_SLEEP), ...ldiD(REG_20, 0x51ee), HALT] },
    });
    const { env, main } = program(sleeper.file);
    const calls: boolean[] = [];
    env.host.sleep = (_ms, canSuspend) => {
      calls.push(canSuspend);
      return canSuspend;
    };
    expect(keMsg(env.cpu, main, KHDR_BEGIN_STARTUP, 0, 0, 0)).not.toBeNull();
    expect(calls).toEqual([false]);
    expect(env.cpu.getRegU32(REG_20)).toBe(0x51ee); // SUB finished its handler
    expect(env.cpu.suspended).toBe(false);
  });

  it("kills the program when MAIN executes the TERM that ends SUB's SHUT_DOWN", () => {
    const terminator = keImage({ handlers: { [KHDR_SHUT_DOWN]: [TERM] } });
    const { env, main } = program(terminator.file);
    keMsg(env.cpu, main, KHDR_BEGIN_STARTUP, 0, 0, 0);
    // C: SUB's TERM alone halts (not the main .KE); MAIN then executes it again and kills
    expect(() => keMsg(env.cpu, main, KHDR_KEY_DOWN, 0, 0, 0)).toThrow(ProgramExit);
    expect(env.cpu.killPgm).toBe(3);
  });
});

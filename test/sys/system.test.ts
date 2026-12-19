// The system SysFuncs that talk to the host or to the formats of msvcrt: unit tests with the
// NullHost (the pure parts are compared against the original in system-ini.test.ts).
import { describe, expect, it, vi } from "vitest";

import { MemoryFault } from "../../src/core/address-space.ts";
import {
  KHDR_CHAR,
  KHDR_IDLE,
  KHDR_KEY_DOWN,
  KHDR_KEY_UP,
  KHDR_POINTER_MOVE,
  KHDR_TIMER,
  REG_1,
  REG_13,
  REG_14,
  REG_15,
  REG_16,
  REG_17,
  REG_18,
  REG_32,
  REG_33,
  REG_34,
  REG_35,
  REG_36,
  REG_37,
  REG_38,
  REG_39,
  REG_52,
  REG_95,
  REG_96,
  SYS_CAPTUREMOUSE,
  SYS_GETEOL,
  SYS_GETSYSTEMDATA,
  SYS_ISMUSIC,
  SYS_PLAYMUSIC,
  SYS_PLAYSOUND,
  SYS_SETCURSOR,
  SYS_SETPGMTITLE,
  SYS_SLEEP,
  SYS_STARTTIMER,
  SYS_STOPMUSIC,
  SYS_STOPTIMER,
  SYS_SYSTEMMSG,
  SYS_TIMEMILLI,
  SYS_TIMEREG,
  SYS_TIMERSTR,
} from "../../src/core/constants.ts";
import { f64ToU64 } from "../../src/core/cpu/bits.ts";
import { drawSysFontText, initSysFonts, ST_CENTER } from "../../src/core/gfx/sysfont.ts";
import { HandleFault } from "../../src/core/sys/args.ts";
import { formatFixed16, mathBits } from "../../src/core/sys/msvcrt.ts";
import { createTestEnv, type TestEnv } from "./env.ts";

/** Copies `s` (Latin-1 or bytes) with a NUL to K memory of block 0 (R0) at `offset`. */
function putString(env: TestEnv, offset: number, s: string | Uint8Array): void {
  const bytes = typeof s === "string" ? Uint8Array.from(s, (ch) => ch.charCodeAt(0)) : s;
  env.cpu.space.setBytes(env.ke.base + offset, Uint8Array.from([...bytes, 0]));
}

/** The NUL terminated string at `offset` of block 0 (Latin-1). */
function getString(env: TestEnv, offset: number): string {
  return env.cpu.space.getCString(env.ke.base + offset);
}

/** A SysFunc call of GETSYSTEMDATA with R15 = `offset` (block 0) and R95 = `sub`. */
function sysData(env: TestEnv, sub: number, offset = 0x100): void {
  env.cpu.setRegU32(REG_15, offset);
  env.cpu.setRegU8(REG_95, sub);
  env.call(SYS_GETSYSTEMDATA);
}

describe("time", () => {
  it("SYS_TIMEREG stores the year, the month 1-12 (as KGetTime), day, hour, minute, second", () => {
    const env = createTestEnv();
    env.host.now = { year: 2024, month: 12, day: 31, hour: 23, minute: 59, second: 58 };
    env.call(SYS_TIMEREG);
    const r = [REG_39, REG_38, REG_37, REG_36, REG_35, REG_34].map((o) => env.cpu.getRegU16(o));
    expect(r).toEqual([2024, 12, 31, 23, 59, 58]);
  });

  it("SYS_TIMERSTR formats like KTimeToString", () => {
    const env = createTestEnv();
    env.host.now = { year: 987, month: 3, day: 5, hour: 7, minute: 8, second: 9 };
    env.cpu.setRegU8(REG_95, 1);
    env.cpu.setRegU32(REG_15, 0x40);
    env.call(SYS_TIMERSTR);
    expect(env.cpu.space.getCString(env.cpu.getRegU32(REG_1) + 0x40)).toBe("0987-03-05 07:08:09");
  });

  it("SYS_TIMEMILLI returns the tick count (a DWORD)", () => {
    const env = createTestEnv();
    env.host.time = 0x1_0000_0005;
    env.call(SYS_TIMEMILLI);
    expect(env.cpu.getRegU32(REG_15)).toBe(5);
  });

  it("SYS_SLEEP asks the host and suspends the CPU only if it says so", () => {
    const env = createTestEnv();
    env.cpu.setRegU32(REG_15, 250);
    env.call(SYS_SLEEP);
    expect(env.host.time).toBe(250);
    expect(env.cpu.suspended).toBe(false);
    const sleep = vi.spyOn(env.host, "sleep").mockReturnValue(true);
    env.call(SYS_SLEEP);
    expect(sleep).toHaveBeenCalledWith(250, true);
    expect(env.cpu.suspended).toBe(true);
  });
});

describe("cursor, title, mouse, messages, EOL", () => {
  it("SYS_SETCURSOR passes the WORD in R39", () => {
    const env = createTestEnv();
    env.cpu.setRegU32(REG_39 - 2, 0xabcd0000);
    env.cpu.setRegU16(REG_39, 2);
    env.call(SYS_SETCURSOR);
    expect(env.host.cursor).toBe(2);
  });

  it("SYS_SETPGMTITLE reads Latin-1 from memblk[R95]", () => {
    const env = createTestEnv();
    env.cpu.setRegU8(REG_95, 0);
    env.cpu.setRegU32(REG_15, 0x20);
    putString(env, 0x20, "T\xe9st \xff");
    env.call(SYS_SETPGMTITLE);
    expect(env.host.title).toBe("T\u00e9st \u00ff");
  });

  it("SYS_CAPTUREMOUSE captures for any non-zero R15", () => {
    const env = createTestEnv();
    env.cpu.setRegU32(REG_15, 2);
    env.call(SYS_CAPTUREMOUSE);
    expect(env.host.captured).toBe(true);
    env.cpu.setRegU32(REG_15, 0);
    env.call(SYS_CAPTUREMOUSE);
    expect(env.host.captured).toBe(false);
  });

  it("SYS_SYSTEMMSG decodes UTF-8", () => {
    const env = createTestEnv();
    env.cpu.setRegU32(REG_15, 0x30);
    putString(env, 0x30, Uint8Array.of(0x68, 0xc3, 0xa4, 0xe2, 0x82, 0xac));
    env.call(SYS_SYSTEMMSG);
    expect(env.host.messages).toEqual(["h\u00e4\u20ac"]);
  });

  it("SYS_GETEOL writes CR LF without a NUL and advances R15", () => {
    const env = createTestEnv();
    putString(env, 0x50, "xxxx");
    env.cpu.setRegU32(REG_15, 0x50);
    env.call(SYS_GETEOL);
    expect(env.cpu.getRegU32(REG_15)).toBe(0x52);
    expect([...env.cpu.space.getBytes(env.ke.base + 0x50, 4)]).toEqual([13, 10, 0x78, 0x78]);
  });
});

describe("sound and music", () => {
  const wav = Uint8Array.of(0x52, 0x49, 0x46, 0x46, 1, 2, 3);

  it("SYS_PLAYSOUND plays a file of the game folder (.WAV added)", () => {
    const env = createTestEnv();
    env.files.install.writeFile(["GAME", "BOOM.WAV"], wav);
    const play = vi.spyOn(env.host, "playSound");
    env.cpu.setRegU8(REG_95, 0);
    env.cpu.setRegU32(REG_15, 0x10);
    putString(env, 0x10, "BOOM");
    env.call(SYS_PLAYSOUND);
    expect(play).toHaveBeenCalledWith(wav, false);
    putString(env, 0x10, "MISSING"); // sndPlaySound fails silently
    env.call(SYS_PLAYSOUND);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("SYS_PLAYSOUND with R95 >= 3 plays the RIFF chunk at memblk[R95-3] (R14 ignored)", () => {
    const env = createTestEnv();
    const play = vi.spyOn(env.host, "playSound");
    // "RIFF", chunk size 4, "WAVE", then bytes that are not part of the sound
    const riff = Uint8Array.of(0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x41, 0x56, 0x45);
    env.cpu.space.setBytes(env.ke.base + 0x60, Uint8Array.of(...riff, 9, 9));
    env.cpu.setRegU8(REG_95, 3);
    env.cpu.setRegU8(REG_96, 1);
    env.cpu.setRegU32(REG_15, 0x60);
    env.cpu.setRegU32(REG_14, 0xffffffff); // C passes it on, sndPlaySound never uses it
    env.call(SYS_PLAYSOUND);
    expect(play).toHaveBeenCalledWith(riff, true);
    env.cpu.space.setU8(env.ke.base + 0x60, 0); // the host's copy does not change with K memory
    expect((play.mock.calls[0] as unknown as [Uint8Array])[0]).toEqual(riff);
    env.call(SYS_PLAYSOUND); // no longer "RIFF": nothing plays
    expect(play).toHaveBeenCalledTimes(1);
    env.cpu.space.setU8(env.ke.base + 0x60, 0x52);
    env.cpu.space.setU32(env.ke.base + 0x64, 0x10000); // chunk beyond the block
    expect(() => {
      env.call(SYS_PLAYSOUND);
    }).toThrow(MemoryFault);
  });

  it("SYS_PLAYMUSIC stops, then plays a file of the shared MUSIC folder", () => {
    const env = createTestEnv();
    const midi = Uint8Array.of(0x4d, 0x54, 0x68, 0x64);
    env.files.install.mkdir(["MUSIC"]);
    env.files.install.writeFile(["MUSIC", "SONG.MID"], midi);
    const order: string[] = [];
    vi.spyOn(env.host, "stopMusic").mockImplementation(() => void order.push("stop"));
    vi.spyOn(env.host, "playMusic").mockImplementation(() => {
      order.push("play");
      return true;
    });
    env.cpu.setRegU8(REG_95, 0);
    env.cpu.setRegU32(REG_15, 0x10);
    putString(env, 0x10, "SONG");
    env.call(SYS_PLAYMUSIC);
    expect(order).toEqual(["stop", "play"]);
    putString(env, 0x10, "NOPE"); // StopMusic still happens, nothing plays
    env.call(SYS_PLAYMUSIC);
    expect(order).toEqual(["stop", "play", "stop"]);
  });

  it("SYS_PLAYMUSIC with R15 = 0 pauses (R95 = 0) or resumes", () => {
    const env = createTestEnv();
    const pause = vi.spyOn(env.host, "pauseMusic");
    const resume = vi.spyOn(env.host, "resumeMusic");
    env.cpu.setRegU32(REG_15, 0);
    env.cpu.setRegU8(REG_95, 0);
    env.call(SYS_PLAYMUSIC);
    env.cpu.setRegU8(REG_95, 7);
    env.call(SYS_PLAYMUSIC);
    expect([pause.mock.calls.length, resume.mock.calls.length]).toEqual([1, 1]);
  });

  it("SYS_STOPMUSIC and SYS_ISMUSIC", () => {
    const env = createTestEnv();
    env.host.music = true;
    env.cpu.setRegU32(REG_39 - 2, 0x11110000);
    env.call(SYS_ISMUSIC);
    expect(env.cpu.getRegU16(REG_39)).toBe(1);
    env.call(SYS_STOPMUSIC);
    env.call(SYS_ISMUSIC);
    expect(env.cpu.getRegU16(REG_39)).toBe(0);
  });
});

describe("timer", () => {
  it("SYS_STARTTIMER ignores a start while a timer runs", () => {
    const env = createTestEnv();
    const start = vi.spyOn(env.host, "startTimer");
    const stop = vi.spyOn(env.host, "stopTimer");
    env.cpu.setRegU32(REG_15, 40);
    env.call(SYS_STARTTIMER);
    env.cpu.setRegU32(REG_15, 99);
    env.call(SYS_STARTTIMER);
    expect(start.mock.calls).toEqual([[40]]);
    env.call(SYS_STOPTIMER);
    env.call(SYS_STOPTIMER);
    expect(stop).toHaveBeenCalledTimes(1);
    env.call(SYS_STARTTIMER);
    expect(start.mock.calls).toEqual([[40], [99]]);
  });
});

describe("SYS_GETSYSTEMDATA", () => {
  it("0 / 1 / 3: virtual Windows paths and the Ctrl key name", () => {
    const env = createTestEnv();
    sysData(env, 0);
    expect(getString(env, 0x100)).toBe("C:\\Users\\Player\\Documents\\EKS\\GAME\\");
    sysData(env, 1);
    expect(getString(env, 0x100)).toBe("C:\\EKS\\GAME\\");
    putString(env, 0x100, "xxxxxxxxxx");
    sysData(env, 3);
    expect([...env.cpu.space.getBytes(env.ke.base + 0x100, 7)]).toEqual([
      0x43, 0x74, 0x72, 0x6c, 0, 0, 0x78,
    ]);
  });

  it("2: an OS text naming KINT 5.0 and JSKINT with its version, OS type Windows", () => {
    const env = createTestEnv({ version: "1.0.0" });
    env.cpu.setRegU32(REG_16, 0xffffffff);
    sysData(env, 2);
    expect(getString(env, 0x100)).toBe(
      "KINT 5.0 - JSKINT 1.0.0 (browser port of the MS Windows version)",
    );
    expect(env.cpu.getRegU32(REG_16)).toBe(0);
    const unknown = createTestEnv();
    sysData(unknown, 2);
    expect(getString(unknown, 0x100)).toBe(
      "KINT 5.0 - JSKINT (browser port of the MS Windows version)",
    );
  });

  it("8: writes the Latin-1 text to the clipboard hook", () => {
    const env = createTestEnv();
    const write = vi.spyOn(env.host, "writeClipboard");
    putString(env, 0x100, "caf\xe9");
    sysData(env, 8);
    expect(write).toHaveBeenCalledWith("caf\u00e9");
  });

  it("9: reads the clipboard if text and NUL fit in R39 bytes", () => {
    const env = createTestEnv();
    vi.spyOn(env.host, "readClipboard").mockReturnValue("hello");
    for (const [max, expected] of [
      [10, "hello"],
      [7, "hello"],
      [6, ""],
      [5, ""],
    ] as const) {
      putString(env, 0x100, "old");
      env.cpu.setRegU16(REG_39, max);
      sysData(env, 9);
      expect(getString(env, 0x100)).toBe(expected);
    }
  });

  it("9: without clipboard text (NullHost) the buffer is left alone, as in C", () => {
    const env = createTestEnv();
    putString(env, 0x100, "old");
    env.cpu.setRegU16(REG_39, 20);
    sysData(env, 9);
    expect(getString(env, 0x100)).toBe("old");
  });

  it("9: empty clipboard text gives an empty string", () => {
    const env = createTestEnv();
    vi.spyOn(env.host, "readClipboard").mockReturnValue("");
    putString(env, 0x100, "old");
    env.cpu.setRegU16(REG_39, 20);
    sysData(env, 9);
    expect(getString(env, 0x100)).toBe("");
  });

  it("10: %.16f the msvcrt way (unverified)", () => {
    const env = createTestEnv();
    const fixed = (value: number): string => {
      env.cpu.setRegU64(REG_52, f64ToU64(value));
      sysData(env, 10);
      return getString(env, 0x100);
    };
    expect(fixed(0)).toBe("0.0000000000000000");
    expect(fixed(-0)).toBe("-0.0000000000000000");
    expect(fixed(1)).toBe("1.0000000000000000");
    expect(fixed(-2.5)).toBe("-2.5000000000000000");
    expect(fixed(0.1)).toBe("0.1000000000000000");
    expect(fixed(1 / 3)).toBe("0.3333333333333333");
    expect(fixed(123456789.12345679)).toBe("123456789.1234567900000000");
    expect(fixed(1e22)).toBe("10000000000000000000000.0000000000000000");
    expect(fixed(2 ** 70)).toBe("1180591620717411300000.0000000000000000");
    expect(fixed(1e-20)).toBe("0.0000000000000000");
    expect(fixed(6e-17)).toBe("0.0000000000000001");
    expect(fixed(1.5e-16)).toBe("0.0000000000000002");
    expect(fixed(-1e-5)).toBe("-0.0000100000000000");
    const big = fixed(Number.MAX_VALUE);
    expect(big).toBe(`17976931348623157${"0".repeat(292)}.0000000000000000`);
  });

  it("10: Inf and NaN print as msvcrt does (unverified)", () => {
    const f = formatFixed16;
    expect(f(f64ToU64(Infinity))).toBe("1.#INF000000000000");
    expect(f(f64ToU64(-Infinity))).toBe("-1.#INF000000000000");
    expect(f(0xfff8000000000000n)).toBe("-1.#IND000000000000");
    expect(f(0x7ff8000000000000n)).toBe("1.#QNAN00000000000");
    expect(f(0xfff8000000000001n)).toBe("-1.#QNAN00000000000");
    expect(f(0x7ff0000000000001n)).toBe("1.#SNAN00000000000");
    expect(f(0x7ff8000000000000n)).toHaveLength(18);
  });

  it("20-23: sin, cos, asin, acos of the double in R52", () => {
    const env = createTestEnv();
    const run = (sub: number, x: number): bigint => {
      env.cpu.setRegU64(REG_52, f64ToU64(x));
      sysData(env, sub);
      return env.cpu.getRegU64(REG_52);
    };
    expect(run(20, 0)).toBe(f64ToU64(0));
    expect(run(21, 0)).toBe(f64ToU64(1));
    expect(run(22, 1)).toBe(f64ToU64(Math.PI / 2));
    expect(run(23, 1)).toBe(f64ToU64(0));
    expect(run(20, 0.5)).toBe(f64ToU64(Math.sin(0.5)));
    expect(run(21, 0.5)).toBe(f64ToU64(Math.cos(0.5)));
    expect(run(22, 0.5)).toBe(f64ToU64(Math.asin(0.5)));
    expect(run(23, 0.5)).toBe(f64ToU64(Math.acos(0.5)));
    // invalid operations give the x87 default NaN (negative), a NaN argument comes back quieted
    expect(run(22, 2)).toBe(0xfff8000000000000n);
    expect(run(20, Infinity)).toBe(0xfff8000000000000n);
    expect(mathBits(Math.sin, 0x7ff0000000000001n)).toBe(0x7ff8000000000001n);
  });

  it("30-32: the system font functions call sysfont.ts", () => {
    const a = createTestEnv();
    const b = createTestEnv();
    sysDataRegs(a, 30);
    initSysFonts(b.gfx, b.sysFontRenderer, 100, 20);
    expect(a.gfx.sysFonts).not.toBeNull();
    const bitmaps = [a, b].map((env) => {
      const bm = env.gfx.bitmaps.create(80, 24, false);
      if (!bm) throw new Error("bitmap");
      return bm;
    });
    const handle = a.gfx.bitmaps.handle(bitmaps[0] ?? null);
    const text = "Hello";
    putString(a, 0x100, text);
    a.cpu.setRegU32(REG_14, handle);
    a.cpu.setRegU16(REG_32, 0xfffe); // x = -2
    a.cpu.setRegU16(REG_33, 1);
    a.cpu.setRegU16(REG_34, 70);
    a.cpu.setRegU16(REG_35, 16);
    a.cpu.setRegU16(REG_36, ST_CENTER);
    a.cpu.setRegU32(REG_17, 0x00ff0000);
    a.cpu.setRegU32(REG_18, 0x000000ff);
    sysData(a, 32);
    const expected = drawSysFontText(
      b.gfx,
      bitmaps[1] ?? null,
      Uint8Array.from(Array.from(text, (ch) => ch.charCodeAt(0)).concat(0)),
      -2,
      1,
      70,
      16,
      ST_CENTER,
      0x00ff0000,
      0x000000ff,
    );
    expect(a.cpu.getRegU32(REG_16)).toBe(expected);
    expect(expected).not.toBe(0);
    expect(bitmaps[0]?.bits).toEqual(bitmaps[1]?.bits);
    a.cpu.setRegU32(REG_14, 0x1234); // not a handle
    expect(() => {
      sysData(a, 32);
    }).toThrow(HandleFault);
    sysData(a, 31);
    expect(a.gfx.sysFonts).toBeNull();
  });

  it("90: the first key message in the four DWORDs at R0:R15, as KeyMsg finds it", () => {
    const env = createTestEnv();
    const msg = (cmd: number, arg1 = 0) => ({ cmd, arg1, arg2: 9, arg3: 0xffffffff });
    for (const m of [
      msg(KHDR_TIMER),
      msg(KHDR_CHAR, 1),
      msg(KHDR_POINTER_MOVE),
      msg(KHDR_KEY_UP, 2),
      msg(KHDR_IDLE),
      msg(KHDR_KEY_DOWN, 3),
    ]) {
      env.messages.push(m.cmd, m.arg1, m.arg2, m.arg3);
    }
    const space = env.cpu.space;
    const at = env.ke.base + 0x200;
    const dwordsAt = (): number[] => [0, 4, 8, 12].map((o) => space.getU32(at + o));
    sysData(env, 90, 0x200);
    expect(env.cpu.getRegU32(REG_16)).toBe(1);
    expect(dwordsAt()).toEqual([KHDR_KEY_UP, 2, 9, 0xffffffff]);
    // POINTER_MOVE, TIMER and IDLE are dropped, other messages stay queued
    expect(env.messages.toArray()).toEqual([msg(KHDR_CHAR, 1), msg(KHDR_KEY_DOWN, 3)]);
    sysData(env, 90, 0x200);
    expect(dwordsAt()).toEqual([KHDR_KEY_DOWN, 3, 9, 0xffffffff]);
    // no key message left: R16 = 0 and the last message looked at
    sysData(env, 90, 0x200);
    expect(env.cpu.getRegU32(REG_16)).toBe(0);
    expect(dwordsAt()).toEqual([KHDR_CHAR, 1, 9, 0xffffffff]);
    expect(env.messages.toArray()).toEqual([msg(KHDR_CHAR, 1)]);
    // an empty queue (C: uninitialized values): zeros
    env.messages.shift();
    sysData(env, 90, 0x200);
    expect(dwordsAt()).toEqual([0, 0, 0, 0]);
  });

  it("90: a buffer beyond the block faults before a message is taken", () => {
    const env = createTestEnv();
    env.messages.push(KHDR_KEY_DOWN, 0, 0, 0);
    expect(() => {
      sysData(env, 90, env.mems[0]?.size ?? 0);
    }).toThrow(MemoryFault);
    expect(env.messages).toHaveLength(1);
  });

  it("an unknown sub-function does nothing; REG_13 / REG_14 stay untouched", () => {
    const env = createTestEnv();
    env.cpu.setRegU32(REG_13, 5);
    env.cpu.setRegU32(REG_14, 6);
    sysData(env, 77);
    expect([env.cpu.getRegU32(REG_13), env.cpu.getRegU32(REG_14)]).toEqual([5, 6]);
  });
});

function sysDataRegs(env: TestEnv, sub: number): void {
  env.cpu.setRegU16(REG_32, 100);
  env.cpu.setRegU16(REG_33, 20);
  sysData(env, sub);
}

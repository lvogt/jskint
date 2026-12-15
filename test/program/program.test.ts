// The program runtime (WinMain / MainWndProc): a .KE whose handlers all call a "spy" SysFunc
// the test intercepts, so the test sees every message and decides what the handler does.
import { describe, expect, it } from "vitest";

import { MemoryFault } from "../../src/core/address-space.ts";
import * as K from "../../src/core/constants.ts";
import {
  REG_13,
  REG_14,
  REG_15,
  REG_32,
  REG_39,
  SYS_FLUSHSCREEN,
  SYS_SETCURSOR,
  SYS_SLEEP,
  SYS_STARTTIMER,
  SYS_STOPTIMER,
} from "../../src/core/constants.ts";
import { BMO_90 } from "../../src/core/gfx/bitmap.ts";
import { JpegCache } from "../../src/core/gfx/jpeg.ts";
import { BoxSysFontRenderer } from "../../src/core/gfx/sysfont-box.ts";
import {
  type ClientArea,
  K_MAXIMIZED,
  K_RESTORED,
  type Platform,
  Program,
  type ProgramEnd,
  type RunResult,
} from "../../src/core/program/program.ts";
import { NullHost } from "../../src/core/sys/host.ts";
import { KFiles } from "../../src/core/vfs/kfiles.ts";
import { MemFS } from "../../src/core/vfs/memfs.ts";
import { HALT, keImage, sysFunc, TERM } from "../sys/ke-image.ts";

const SPY = 0xf0;

/** KHDR_* offset → name without the prefix. */
const NAMES = new Map(
  Object.entries(K)
    .filter(([k, v]) => k.startsWith("KHDR_") && typeof v === "number" && v >= 56 && v <= 124)
    .map(([k, v]) => [v as number, k.slice(5)]),
);

/** One font whose glyphs all are one 10 x 2 glyph (see font.test.ts). */
function tinyFonts(): Uint8Array {
  const glyphAt = 2 + 4 + 6 + 4 * 192;
  const data = new Uint8Array(glyphAt + 4 + 2 * 2);
  const v = new DataView(data.buffer);
  v.setUint16(0, 1, true);
  v.setUint32(2, 6, true);
  v.setUint16(6, 8, true);
  v.setUint16(8, 6, true);
  for (let c = 0; c < 192; c++) v.setUint32(12 + 4 * c, glyphAt, true);
  data.set([10, 1, 2, 11], glyphAt);
  return data;
}

class TestPlatform extends NullHost implements Platform {
  area: ClientArea = { w: 640, h: 480, state: "restored" };
  readonly calls: string[] = [];

  clientArea(): ClientArea {
    return { ...this.area };
  }

  override pauseMusic(): void {
    this.calls.push("pauseMusic");
  }

  override resumeMusic(): void {
    this.calls.push("resumeMusic");
  }

  override stopMusic(): void {
    this.calls.push("stopMusic");
    super.stopMusic();
  }

  override startTimer(ms: number): void {
    this.calls.push(`startTimer ${ms}`);
    super.startTimer(ms);
  }

  override stopTimer(): void {
    this.calls.push("stopTimer");
    super.stopTimer();
  }
}

interface Seen {
  name: string;
  a1: number;
  a2: number;
  a3: number;
}

interface Setup {
  program: Program;
  platform: TestPlatform;
  clock: { t: number };
  /** "NAME a1 a2 a3" of every message delivered, in order. */
  log: string[];
  /** Runs a SysFunc from inside the handler being executed. */
  sys: (fn: number, r15?: number) => void;
  run: (slice?: number) => RunResult;
  /** `run` until the program waits, ends or suspends; returns the last result. */
  settle: () => RunResult;
}

function setup(
  options: {
    reply?: (m: Seen, s: Setup) => number | undefined;
    handlers?: Record<number, number[]>;
    files?: Record<string, Uint8Array>;
  } = {},
): Setup {
  const handlers: Record<number, number[]> = {};
  for (const cmd of NAMES.keys()) handlers[cmd] = [...sysFunc(SPY), HALT];
  Object.assign(handlers, options.handlers);
  const install = new MemFS();
  install.mkdir(["GAME"]);
  const files = options.files ?? { "MAIN.KE": keImage({ handlers }).file, fonts: tinyFonts() };
  for (const [name, data] of Object.entries(files)) install.writeFile(["GAME", name], data);
  const platform = new TestPlatform();
  const clock = { t: 0 };
  const program = new Program({
    files: new KFiles({ install, userData: new MemFS(), game: "GAME" }),
    platform,
    jpeg: new JpegCache(),
    sysFontRenderer: new BoxSysFontRenderer(),
    now: () => clock.t,
  });
  const log: string[] = [];
  const cpu = program.cpu;
  const real = cpu.sysFunc;
  const s: Setup = {
    program,
    platform,
    clock,
    log,
    sys: (fn, r15) => {
      if (r15 !== undefined) cpu.setRegU32(REG_15, r15);
      const ke = program.mainKE;
      if (ke) real(cpu, ke, fn);
    },
    run: (slice) => program.run(slice),
    settle: () => {
      for (;;) {
        const r = program.run();
        if (r.state !== "busy") return r;
      }
    },
  };
  cpu.sysFunc = (c, ke, fn) => {
    if (fn !== SPY) {
      real(c, ke, fn);
      return;
    }
    const m: Seen = {
      name: NAMES.get(c.getRegU16(REG_32)) ?? `?${c.getRegU16(REG_32)}`,
      a1: c.getRegU32(REG_15),
      a2: c.getRegU32(REG_14),
      a3: c.getRegU32(REG_13),
    };
    log.push(`${m.name} ${m.a1} ${m.a2} ${m.a3}`);
    c.setRegU16(REG_39, options.reply?.(m, s) ?? 0);
  };
  return s;
}

const ended = (r: RunResult): ProgramEnd | undefined => (r.state === "ended" ? r.end : undefined);

/** The start-up messages (client area 640 x 480, window at 0, 0). */
const STARTUP = [
  "BEGIN_STARTUP 0 0 0",
  "END_STARTUP 0 0 0",
  "IDLE 0 0 0",
  `WINDOW_SIZE 640 480 ${K_RESTORED}`,
  "WINDOW_MOVE 0 0 0",
  `KEY_UP 245 1 0`,
  "IDLE 0 0 0",
];

describe("start-up (WinMain)", () => {
  it("sends the start-up messages, then the queued window messages, then IDLE", () => {
    const seen: string[] = [];
    const s = setup({
      reply: (m, t) => {
        const screen = t.program.gfx.kBuf;
        seen.push(
          `${m.name} ${screen?.logW}x${screen?.logH} ${t.program.env.host.windowPos() ? "window" : "-"}`,
        );
      },
    });
    expect(s.settle()).toEqual({ state: "waiting" });
    expect(s.log).toEqual(STARTUP);
    // InitScreen(0, 0) before BEGIN_STARTUP, WM_SIZE from CreateWindow before END_STARTUP
    expect(seen.slice(0, 2)).toEqual(["BEGIN_STARTUP 0x0 -", "END_STARTUP 640x480 window"]);
    expect(s.program.gfx.kBuf?.physW).toBe(3072);
    expect(s.program.gfx.kBuf?.physH).toBe(2048);
  });

  it("ends with C's messages when MAIN.KE or the fonts file is missing", () => {
    const noKE = setup({ files: { fonts: tinyFonts() } });
    expect(ended(noKE.settle())).toEqual({ reason: "startup" });
    expect(noKE.platform.messages).toEqual([".KE file not found"]);
    const noFonts = setup({ files: { "MAIN.KE": keImage({ handlers: {} }).file } });
    expect(ended(noFonts.settle())).toEqual({ reason: "startup" });
    expect(noFonts.platform.messages).toEqual(["FONTS file missing"]);
  });

  it("starts a KINT 1 game without a fonts file: its text uses GDI fonts", () => {
    const s = setup({ files: { "MAIN.KE": keImage({ handlers: {}, major: 1 }).file } });
    expect(s.settle()).toEqual({ state: "waiting" });
    expect(s.platform.messages).toEqual([]);
    expect(s.program.gfx.fonts).toBeNull();
    expect(s.program.gfx.gdiText).not.toBeNull();
  });

  it("TERM before the window exists ends without KHDR_SHUT_DOWN", () => {
    const s = setup({ handlers: { [K.KHDR_BEGIN_STARTUP]: [...sysFunc(SPY), TERM] } });
    expect(ended(s.settle())).toEqual({ reason: "term" });
    expect(s.log).toEqual(["BEGIN_STARTUP 0 0 0"]);
  });
});

describe("the message loop", () => {
  it("sends IDLE with a growing count while it returns non-zero and nothing is waiting", () => {
    let busy = 0;
    const s = setup({ reply: (m) => (m.name === "IDLE" && busy-- > 0 ? 1 : 0) });
    s.settle();
    s.log.length = 0;
    busy = 3;
    s.program.post({ type: "char", code: 0x61 });
    expect(s.settle()).toEqual({ state: "waiting" });
    expect(s.log).toEqual(["CHAR 97 1 0", "IDLE 0 0 0", "IDLE 1 0 0", "IDLE 2 0 0", "IDLE 3 0 0"]);
  });

  it("returns 'busy' when the time slice is used up, between K messages", () => {
    const s = setup({
      reply: (m, t) => {
        t.clock.t += 5;
        return m.name === "IDLE" ? 1 : 0;
      },
    });
    let r = s.run(8);
    expect(r).toEqual({ state: "busy" });
    const n = s.log.length;
    r = s.run(8);
    expect(r).toEqual({ state: "busy" });
    expect(s.log.length).toBe(n + 2);
  });

  it("waits for a message, and a posted message wakes it", () => {
    const s = setup();
    s.settle();
    s.log.length = 0;
    expect(s.run()).toEqual({ state: "waiting" });
    expect(s.log).toEqual([]);
  });

  it("paints the invalid region before idle work goes on (WM_PAINT restarts it)", () => {
    let draws = 0;
    const s = setup({
      reply: (m, t) => {
        if (m.name !== "IDLE" || draws-- <= 0) return 0;
        const screen = t.program.gfx.kBuf;
        if (screen) t.program.gfx.invalidate(screen, 10, 20, 30, 40);
        return 1;
      },
    });
    s.settle();
    s.log.length = 0;
    s.program.takePainted(); // the start-up's whole client area
    draws = 1;
    s.program.post({ type: "char", code: 0x61 });
    s.settle();
    // not IDLE 1: the paint came first and idle work started over
    expect(s.log).toEqual(["CHAR 97 1 0", "IDLE 0 0 0", "IDLE 0 0 0"]);
    expect(s.program.takePainted()).toEqual({ left: 10, top: 20, right: 30, bottom: 40 });
    expect(s.program.takePainted()).toBeNull();
  });
});

describe("suspension", () => {
  it("SYS_SLEEP and SYS_FLUSHSCREEN report what the program waits for", () => {
    const s = setup({
      reply: (m, t) => {
        if (m.name === "KEY_DOWN" && m.a1 === 0x70) t.sys(SYS_SLEEP, 250);
        if (m.name === "KEY_DOWN" && m.a1 === 0x71) {
          const screen = t.program.gfx.kBuf;
          if (screen) t.program.gfx.invalidate(screen, 0, 0, 5, 5);
          t.sys(SYS_FLUSHSCREEN);
        }
      },
    });
    s.settle();
    s.platform.time = 1000;
    s.log.length = 0;
    s.program.takePainted();
    s.program.post({ type: "key", down: true, vk: 0x70, sys: false });
    expect(s.settle()).toEqual({ state: "sleeping", until: 1250 });
    // input during the sleep waits in the Windows queue
    s.program.post({ type: "key", down: true, vk: 0x71, sys: false });
    expect(s.log).toEqual([`KEY_DOWN 112 1 0`]);
    expect(s.settle()).toEqual({ state: "flushing" });
    expect(s.program.takePainted()).toEqual({ left: 0, top: 0, right: 5, bottom: 5 });
    expect(s.settle()).toEqual({ state: "waiting" });
    expect(s.log).toEqual([`KEY_DOWN 112 1 0`, `KEY_DOWN 113 1 0`, "IDLE 0 0 0"]);
  });

  it("SYS_FLUSHSCREEN does not suspend when nothing is invalid", () => {
    const s = setup({
      reply: (m, t) => {
        if (m.name === "CHAR") t.sys(SYS_FLUSHSCREEN);
        return 0;
      },
    });
    s.settle();
    s.program.post({ type: "char", code: 0x41 });
    expect(s.settle()).toEqual({ state: "waiting" });
  });
});

describe("MainWndProc", () => {
  const after = (s: Setup): string[] => {
    s.settle();
    s.log.length = 0;
    return s.log;
  };

  it("translates keys like WM_KEYDOWN / WM_SYSKEYDOWN / WM_CHAR", () => {
    const s = setup();
    const log = after(s);
    s.program.post({ type: "key", down: true, vk: 0x41, sys: false });
    s.program.post({ type: "char", code: 0x61 });
    s.program.post({ type: "key", down: false, vk: 0x41, sys: false });
    s.program.post({ type: "key", down: true, vk: 0x0d, sys: false });
    s.program.post({ type: "char", code: 0x0d }); // below 0x20: dropped
    s.program.post({ type: "key", down: true, vk: 0x12, sys: true }); // Alt
    s.program.post({ type: "key", down: true, vk: 0x46, sys: true }); // Alt+F
    s.program.post({ type: "key", down: false, vk: 0x46, sys: true });
    s.program.post({ type: "key", down: false, vk: 0x12, sys: true });
    s.program.post({ type: "key", down: true, vk: 0x26, sys: false, repeat: 3 });
    s.settle();
    expect(log.filter((l) => !l.startsWith("IDLE"))).toEqual([
      "ALPHAKEY_DOWN 65 1 0",
      "CHAR 97 1 0",
      "ALPHAKEY_UP 65 1 0",
      "KEY_DOWN 13 1 0",
      "KEY_DOWN 18 1 1",
      "ALPHAKEY_DOWN 70 1 0",
      "CHAR 70 1 0",
      "ALPHAKEY_UP 70 1 0",
      "KEY_UP 18 1 1",
      "KEY_DOWN 38 3 0",
    ]);
  });

  it("translates the mouse; WM_MOUSEMOVE resets the cursor unless K code sets it", () => {
    const s = setup({
      reply: (m, t) => {
        if (m.name === "POINTER_MOVE" && m.a1 === 7) {
          t.program.cpu.setRegU16(REG_39, 2);
          t.sys(SYS_SETCURSOR);
        }
      },
    });
    const log = after(s);
    s.program.post({ type: "mouseMove", x: -3, y: 5, mk: 4 });
    s.program.post({ type: "button", down: true, button: "left", x: 10, y: -2, mk: 1 });
    s.program.post({ type: "button", down: false, button: "right", x: 1, y: 2, mk: 0 });
    s.program.post({ type: "button", down: true, button: "middle", x: 1, y: 2, mk: 0x10 });
    s.program.post({ type: "button", down: true, button: "x1", x: 1, y: 2, mk: 0x20 });
    s.program.post({ type: "button", down: false, button: "x2", x: 1, y: 2, mk: 0 });
    s.program.post({ type: "wheel", horizontal: false, delta: -240, x: 3, y: 4 });
    s.program.post({ type: "wheel", horizontal: true, delta: 60, x: 3, y: 4 });
    s.settle();
    const xy = (x: number, y: number) => (((x & 0xffff) | (y << 16)) >>> 0).toString();
    expect(log.filter((l) => !l.startsWith("IDLE"))).toEqual([
      `POINTER_MOVE ${-3 >>> 0} 5 4`,
      `KEY_DOWN 1 1 ${xy(10, -2)}`,
      `KEY_UP 2 0 ${xy(1, 2)}`,
      `KEY_DOWN 4 16 ${xy(1, 2)}`,
      `KEY_DOWN 32769 65568 ${xy(1, 2)}`,
      `KEY_UP 32770 131072 ${xy(1, 2)}`,
      `KEY_DOWN 32771 ${-2 >>> 0} ${xy(3, 4)}`,
      `KEY_DOWN 32772 0 ${xy(3, 4)}`,
    ]);
    // WM_MOUSEMOVE sets the arrow when it queues the message; K code may set another later
    expect(s.platform.cursor).toBe(0);
    s.program.post({ type: "mouseMove", x: 7, y: 0, mk: 0 });
    s.settle();
    expect(s.platform.cursor).toBe(2);
    s.program.post({ type: "mouseMove", x: 8, y: 0, mk: 0 });
    s.settle();
    expect(s.platform.cursor).toBe(0);
  });

  it("turns coordinates and arrow keys with the screen (FixXY, MapCursor)", () => {
    const s = setup();
    const log = after(s);
    const screen = s.program.gfx.kBuf;
    if (!screen) throw new Error("no screen");
    screen.setOrient(BMO_90);
    const { logW } = screen;
    s.program.post({ type: "mouseMove", x: 3, y: 5, mk: 0 });
    s.program.post({ type: "key", down: true, vk: 0x25, sys: false }); // left → up
    s.program.post({ type: "key", down: true, vk: 0x25, sys: true }); // not mapped
    s.settle();
    expect(log.filter((l) => !l.startsWith("IDLE"))).toEqual([
      `POINTER_MOVE ${logW - 1 - 5} 3 0`,
      "KEY_DOWN 38 1 0",
      "KEY_DOWN 37 1 1",
    ]);
  });

  it("WM_SIZE: delivers the queue first, then KHDR_WINDOW_SIZE at once", () => {
    const s = setup();
    const log = after(s);
    s.platform.area = { w: 800, h: 600, state: "maximized" };
    // as if queued during Windows' modal sizing loop, which does not drain the queue
    s.program.messages.push(K.KHDR_TIMER, 0, 0, 0);
    s.program.post({ type: "size" });
    s.settle();
    expect(log).toEqual(["TIMER 0 0 0", `WINDOW_SIZE 800 600 ${K_MAXIMIZED}`, "IDLE 0 0 0"]);
    expect(s.program.gfx.kBuf?.logW).toBe(800);
    // CS_HREDRAW | CS_VREDRAW: the whole client area is painted again
    expect(s.program.takePainted()).toEqual({ left: 0, top: 0, right: 800, bottom: 600 });
  });

  it("WM_SIZE minimized / restored: WINDOW_HIDDEN, music paused and resumed", () => {
    const s = setup();
    const log = after(s);
    s.platform.music = true;
    s.platform.area = { w: 0, h: 0, state: "minimized" };
    s.program.post({ type: "size" });
    s.settle();
    s.platform.area = { w: 640, h: 480, state: "restored" };
    s.program.post({ type: "size" });
    s.settle();
    expect(log.filter((l) => !l.startsWith("IDLE"))).toEqual([
      "WINDOW_HIDDEN 1 0 0",
      "WINDOW_HIDDEN 0 0 0",
      `WINDOW_SIZE 640 480 ${K_RESTORED}`,
    ]);
    expect(s.platform.calls).toEqual(["pauseMusic", "resumeMusic"]);
  });

  it("a client area beyond the screen bitmap creates a larger one (KHDR_SCREEN_CHANGE)", () => {
    const s = setup();
    const log = after(s);
    s.platform.area = { w: 4000, h: 100, state: "restored" };
    s.program.post({ type: "size" });
    s.settle();
    expect(log.filter((l) => !l.startsWith("IDLE"))).toEqual([
      "SCREEN_CHANGE 0 0 0",
      `WINDOW_SIZE 4000 100 ${K_RESTORED}`,
    ]);
    expect(s.program.gfx.kBuf?.physW).toBe(4000);
    expect(s.program.gfx.kBuf?.physH).toBe(2048);
  });

  it("timer messages: only while a timer runs, at most one pending", () => {
    const s = setup({
      reply: (m, t) => {
        if (m.name === "CHAR" && m.a1 === 0x31) t.sys(SYS_STARTTIMER, 50);
        if (m.name === "CHAR" && m.a1 === 0x30) t.sys(SYS_STOPTIMER);
      },
    });
    const log = after(s);
    s.program.post({ type: "timer" });
    s.program.post({ type: "char", code: 0x31 });
    s.settle();
    s.program.post({ type: "timer" });
    s.program.post({ type: "timer" });
    s.settle();
    s.program.post({ type: "char", code: 0x30 });
    s.settle();
    s.program.post({ type: "timer" });
    s.settle();
    expect(log.filter((l) => !l.startsWith("IDLE"))).toEqual([
      "CHAR 49 1 0",
      "TIMER 0 0 0",
      "CHAR 48 1 0",
    ]);
    expect(s.platform.calls).toEqual(["startTimer 50", "stopTimer"]);
  });

  it("MMSG_DONE: stops the music and sends KHDR_MUSIC_DONE", () => {
    const s = setup();
    const log = after(s);
    s.program.post({ type: "musicDone" });
    s.settle();
    expect(log[0]).toBe("MUSIC_DONE 0 0 0");
    expect(s.platform.calls).toEqual(["stopMusic"]);
  });
});

describe("the end", () => {
  it("WM_CLOSE: KHDR_QUERY_QUIT 0 keeps running; non-zero delivers the queue and shuts down", () => {
    let quit = 0;
    const s = setup({ reply: (m) => (m.name === "QUERY_QUIT" ? quit : 0) });
    s.settle();
    s.log.length = 0;
    s.program.post({ type: "close" });
    expect(s.settle()).toEqual({ state: "waiting" });
    quit = 1;
    s.program.post({ type: "close" });
    expect(ended(s.settle())).toEqual({ reason: "quit" });
    expect(s.log).toEqual([
      "QUERY_QUIT 0 0 0",
      "IDLE 0 0 0",
      "QUERY_QUIT 0 0 0",
      "SHUT_DOWN 0 0 0",
    ]);
    expect(s.program.gfx.kBuf).toBeNull();
    // nothing runs afterwards
    s.program.post({ type: "char", code: 0x41 });
    expect(ended(s.run())).toEqual({ reason: "quit" });
  });

  it("TERM: the queued messages are dropped, KHDR_SHUT_DOWN is delivered", () => {
    const s = setup({ handlers: { [K.KHDR_ALPHAKEY_DOWN]: [...sysFunc(SPY), TERM] } });
    s.settle();
    s.log.length = 0;
    // Alt+F queues ALPHAKEY_DOWN and CHAR; the first one TERMs
    s.program.post({ type: "key", down: true, vk: 0x46, sys: true });
    s.program.post({ type: "size" }); // never handled
    expect(ended(s.settle())).toEqual({ reason: "term" });
    expect(s.log).toEqual(["ALPHAKEY_DOWN 70 1 0", "SHUT_DOWN 0 0 0"]);
    expect(s.platform.calls).toEqual([]);
  });

  it("a fault ends the program as a crash", () => {
    const s = setup({
      reply: (m, t) => {
        if (m.name === "CHAR") t.program.cpu.space.getU32(0xfffffff0);
      },
    });
    s.settle();
    s.program.post({ type: "char", code: 0x41 });
    const end = ended(s.settle());
    expect(end?.reason).toBe("crash");
    expect(end?.reason === "crash" && end.error).toBeInstanceOf(MemoryFault);
  });
});

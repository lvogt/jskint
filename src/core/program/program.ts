// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * A running KINT program: WinMain's start-up and message loop and MainWndProc (main.c),
 * without Windows. The platform posts window messages (`post`), calls `run` to let the
 * program work, presents what it painted (`takePainted`) and implements the rest of the Host.
 *
 * The C main loop blocks (GetMessage, KSleep); here `run` returns instead and says what the
 * program waits for. The loop is a generator, so a K message that suspends (SYS_SLEEP,
 * SYS_FLUSHSCREEN) simply pauses it wherever it was, also inside a window message.
 *
 * Window messages are only handled between K messages, as in C, where MainWndProc runs only
 * from the message loop: input that arrives while a K message runs or sleeps waits (in
 * Windows, in the thread's message queue; KSleep peeks without removing). C's InSleep
 * therefore never matters here: AddMsg always queues.
 */
import { AddressSpace } from "../address-space.ts";
import {
  KHDR_ALPHAKEY_DOWN,
  KHDR_ALPHAKEY_UP,
  KHDR_BEGIN_STARTUP,
  KHDR_CHAR,
  KHDR_END_STARTUP,
  KHDR_IDLE,
  KHDR_KEY_DOWN,
  KHDR_KEY_UP,
  KHDR_MUSIC_DONE,
  KHDR_POINTER_MOVE,
  KHDR_QUERY_QUIT,
  KHDR_SCREEN_CHANGE,
  KHDR_SHUT_DOWN,
  KHDR_TIMER,
  KHDR_WINDOW_HIDDEN,
  KHDR_WINDOW_MOVE,
  KHDR_WINDOW_SIZE,
} from "../constants.ts";
import { KCPU } from "../cpu/cpu.ts";
import { UnsupportedOpcode } from "../cpu/fault.ts";
import {
  BMO_90,
  BMO_180,
  BMO_270,
  BMO_F90,
  BMO_F180,
  BMO_F270,
  BMO_FNORMAL,
  BMO_NORMAL,
} from "../gfx/bitmap.ts";
import { FontsError, loadFonts } from "../gfx/font.ts";
import { GdiText } from "../gfx/gdi-text.ts";
import { Gfx } from "../gfx/gfx.ts";
import type { JpegDecoder } from "../gfx/jpeg.ts";
import type { SysFontRenderer } from "../gfx/sysfont.ts";
import type { KE } from "../ke.ts";
import { keMsg, ProgramExit, resumeKeMsg } from "../ke-msg.ts";
import { MessageQueue } from "../msg-queue.ts";
import type { SysEnv } from "../sys/env.ts";
import type { Host, KTime, WindowPos } from "../sys/host.ts";
import { createSys } from "../sys/index.ts";
import { loadKEFile } from "../sys/ke-load.ts";
import type { KFiles } from "../vfs/kfiles.ts";
import { fixCsvDates } from "./fix-csv-dates.ts";

/** WM_SIZE states as KHDR_WINDOW_SIZE reports them (Main.h). */
export const K_SIZED = 0;
export const K_MINIMIZED = 1;
export const K_MAXIMIZED = 2;
export const K_RESTORED = 3;

/** Virtual-key codes MainWndProc uses (WinUser.h). */
export const VK_LBUTTON = 0x01;
export const VK_RBUTTON = 0x02;
export const VK_MBUTTON = 0x04;
export const VK_LEFT = 0x25;
export const VK_UP = 0x26;
export const VK_RIGHT = 0x27;
export const VK_DOWN = 0x28;
/** KINT's key codes for the extra mouse buttons and wheels. */
export const KEY_MOUSE_BACK = 0x8001;
export const KEY_MOUSE_FORWARD = 0x8002;
export const KEY_MOUSE_WHEEL = 0x8003;
export const KEY_MOUSE_HWHEEL = 0x8004;
/** WM_ACTIVATEAPP sends KEY_UP of this code (so Alt-Tab leaves no Alt key pressed). */
export const KEY_ACTIVATE_APP = 0xf5;

/** WHEEL_DELTA: one wheel notch. */
export const WHEEL_DELTA = 120;

/** The window's client area (GetClientRect) and how the window is shown. */
export interface ClientArea {
  /** Size in KINT pixels. */
  w: number;
  h: number;
  /** WM_SIZE wParam: SIZE_RESTORED, SIZE_MAXIMIZED or SIZE_MINIMIZED. */
  state: "restored" | "maximized" | "minimized";
}

/**
 * The window messages MainWndProc handles (the platform's events, translated). Coordinates
 * are client coordinates in KINT pixels; `mk` is the MK_* flags of WM_MOUSEMOVE etc.
 */
export type WinMsg =
  /** WM_KEYDOWN / WM_KEYUP, or WM_SYSKEYDOWN / WM_SYSKEYUP if `sys` (Alt held, F10). */
  | { type: "key"; down: boolean; vk: number; sys: boolean; repeat?: number }
  /** WM_CHAR: a typed character (UTF-16 code unit). */
  | { type: "char"; code: number; repeat?: number }
  | { type: "mouseMove"; x: number; y: number; mk: number }
  | {
      type: "button";
      down: boolean;
      button: "left" | "right" | "middle" | "x1" | "x2";
      x: number;
      y: number;
      mk: number;
    }
  /** WM_MOUSEWHEEL / WM_MOUSEHWHEEL; `delta` in WHEEL_DELTA units, positive = away / right. */
  | { type: "wheel"; horizontal: boolean; delta: number; x: number; y: number }
  /** WM_SIZE: the client area (`Platform.clientArea()`) changed or the window was minimized. */
  | { type: "size" }
  /** WM_ACTIVATEAPP */
  | { type: "activateApp" }
  /** A SetTimer period passed (WM_TIMER; coalesced: at most one is pending). */
  | { type: "timer" }
  /** MMSG_DONE: the music started by `playMusic` has ended. */
  | { type: "musicDone" }
  /** WM_CLOSE: the player wants to quit. */
  | { type: "close" }
  /** WM_QUERYENDSESSION + WM_ENDSESSION: the session ends, the program is killed after. */
  | { type: "endSession" }
  /** WM_DISPLAYCHANGE: the display resolution (`screenSize()`) changed. */
  | { type: "displayChange" };

/**
 * What the program needs from the platform: the Host of the SysFuncs except `sleep` and
 * `flushScreen` (the program implements them: see RunResult), plus the window's client area.
 */
export interface Platform extends Omit<Host, "sleep" | "flushScreen"> {
  clientArea(): ClientArea;
}

export interface ProgramOptions {
  /** The game's files; its game folder holds MAIN.KE. */
  files: KFiles;
  platform: Platform;
  jpeg: JpegDecoder;
  sysFontRenderer: SysFontRenderer;
  /** Developer diagnostics (unported SysFuncs ...). Default: none. */
  warn?: (message: string) => void;
  /** Milliseconds: measures the time slices of `run`. Default: Date.now. */
  now?: () => number;
  /** The .KE to run (C: "main.ke", or the command line). */
  keName?: string;
  /** JSKINT's version, which a game can ask for (SYS_GETSYSTEMDATA 2). Default: none. */
  version?: string;
}

/** Why the program ended. */
export type ProgramEnd =
  /** WM_CLOSE accepted (KHDR_QUERY_QUIT returned non-zero), after KHDR_SHUT_DOWN. */
  | { reason: "quit" }
  /** The main .KE executed TERM (KillProgram). */
  | { reason: "term" }
  /** The session ended (WM_ENDSESSION). */
  | { reason: "session" }
  /** Start-up failed (C: a SystemMessage, then exit). */
  | { reason: "startup" }
  /** An error the original would crash on (a fault) or a bug. */
  | { reason: "crash"; error: unknown }
  /** The program executed an instruction the published source does not define. */
  | { reason: "unsupported"; opcode: number };

export type RunResult =
  /** The time slice is used up: call `run` again soon. */
  | { state: "busy" }
  /** Nothing to do until a window message is posted (C: blocked in GetMessage). */
  | { state: "waiting" }
  /** SYS_SLEEP: call `run` again once `ticks()` has reached `until` (C busy-waits). */
  | { state: "sleeping"; until: number }
  /** SYS_FLUSHSCREEN: present `takePainted()` now, then call `run` again. */
  | { state: "flushing" }
  | { state: "ended"; end: ProgramEnd };

/** A rectangle of the screen bitmap in physical pixels; right and bottom exclusive. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type Pause = "busy" | "waiting" | "suspended";

/** C's exit(0) at start-up (after a SystemMessage), thrown out of the message loop. */
class Exit extends Error {
  readonly end: ProgramEnd;

  constructor(end: ProgramEnd) {
    super(`exit: ${end.reason}`);
    this.end = end;
  }
}

const sx16 = (v: number): number => (v << 16) >> 16;

function union(a: Rect | null, b: Rect): Rect {
  if (!a) return { ...b };
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

export class Program {
  readonly cpu: KCPU;
  readonly gfx = new Gfx();
  readonly files: KFiles;
  /** KINTmsgs */
  readonly messages: MessageQueue;
  readonly env: SysEnv;
  /** mainKE, once loaded. */
  mainKE: KE | null = null;
  /** Set when the program has ended. */
  end: ProgramEnd | null = null;

  private readonly platform: Platform;
  private readonly now: () => number;
  private readonly keName: string;
  private readonly loop: Generator<Pause, ProgramEnd, void>;
  /** Posted and input messages, oldest first. */
  private readonly posted: WinMsg[] = [];
  /** A WM_TIMER is due (timer messages are generated on demand, one at a time). */
  private timerDue = false;
  private timerOn = false;
  /** The invalid region (InvalidateRect): a WM_PAINT is due. */
  private invalid: Rect | null = null;
  /** What WM_PAINT has drawn since the platform last took it. */
  private painted: Rect | null = null;
  /** Why the program is suspended (C: blocked in KSleep or UpdateWindow). */
  private suspension: RunResult | null = null;
  private deadline = Number.POSITIVE_INFINITY;
  /** ProgramReady */
  private ready = false;
  /** MinFlag */
  private minimized = false;
  /** hWndMain != NULL */
  private windowCreated = false;
  /** KINTmsgs != NULL */
  private queueAlive = true;
  /** In WM_DESTROY: a TERM there ends the program at once (KillProgram's exit(0)). */
  private destroying = false;
  /** CurCur: the cursor K code set last (-1: none since the last WM_MOUSEMOVE). */
  private curCur = 0;

  constructor(options: ProgramOptions) {
    this.files = options.files;
    this.platform = options.platform;
    this.now = options.now ?? Date.now;
    this.keName = options.keName ?? "main.ke";
    this.messages = new MessageQueue(options.warn);
    this.cpu = new KCPU(new AddressSpace());
    this.gfx.onInvalidate = (left, top, right, bottom) => {
      if (left < right && top < bottom)
        this.invalid = union(this.invalid, { left, top, right, bottom });
    };
    this.gfx.onSystemMessage = (msg) => {
      this.platform.systemMessage(msg);
    };
    this.env = {
      cpu: this.cpu,
      gfx: this.gfx,
      files: this.files,
      jpeg: options.jpeg,
      sysFontRenderer: options.sysFontRenderer,
      host: this.createHost(),
      messages: this.messages,
      warn: options.warn ?? (() => undefined),
      ...(options.version !== undefined && { version: options.version }),
    };
    this.cpu.sysFunc = createSys(this.env);
    this.loop = this.main();
  }

  /** Posts a window message; it is handled during a later `run`. */
  post(msg: WinMsg): void {
    if (this.end) return;
    if (msg.type === "timer") {
      if (this.timerOn) this.timerDue = true;
    } else if (msg.type === "mouseMove" && this.posted.at(-1)?.type === "mouseMove") {
      this.posted[this.posted.length - 1] = msg; // Windows, too, keeps only the latest move
    } else {
      this.posted.push(msg);
    }
  }

  /**
   * Lets the program work until it has to wait, or until `slice` milliseconds have passed
   * (checked between K messages: a single K message is never interrupted).
   */
  run(slice = 8): RunResult {
    if (this.end) return { state: "ended", end: this.end };
    this.deadline = this.now() + slice;
    this.suspension = null;
    let step: IteratorResult<Pause, ProgramEnd>;
    try {
      step = this.loop.next();
    } catch (error) {
      if (error instanceof Exit) return this.finish(error.end);
      if (error instanceof UnsupportedOpcode) {
        return this.finish({ reason: "unsupported", opcode: error.opcode });
      }
      return this.finish({ reason: "crash", error });
    }
    if (step.done) return this.finish(step.value);
    if (step.value === "suspended") {
      return (
        this.suspendedFor() ??
        this.finish({ reason: "crash", error: new Error("suspended without a reason") })
      );
    }
    return { state: step.value };
  }

  /**
   * The parts of the screen bitmap WM_PAINT has drawn since the last call (physical pixels,
   * not clipped to the client area), or null. The platform copies them to the display.
   */
  takePainted(): Rect | null {
    const r = this.painted;
    this.painted = null;
    return r;
  }

  /** What the host's `sleep` / `flushScreen` recorded during the last step. */
  private suspendedFor(): RunResult | null {
    return this.suspension;
  }

  private finish(end: ProgramEnd): RunResult {
    this.end = end;
    this.timerOn = this.timerDue = false;
    return { state: "ended", end };
  }

  // ---- WinMain ------------------------------------------------------------------------------

  private *main(): Generator<Pause, ProgramEnd, void> {
    try {
      yield* this.startup();
      this.ready = true;
      // the main message pump
      for (;;) {
        while (this.messages.length > 0) {
          yield* this.sendNextMsg();
          yield* this.slice();
        }
        // idle work while no Windows message is waiting
        let idleCount = 0;
        while (!this.peekMessage()) {
          if (!(yield* this.keMsg(KHDR_IDLE, idleCount++, 0, 0))) break;
          yield* this.slice();
        }
        const end = yield* this.getMessage();
        if (end) return end;
        yield* this.slice();
      }
    } catch (error) {
      if (!(error instanceof ProgramExit)) throw error;
      // KillProgram: DestroyWindow (WM_DESTROY, if there is a window yet), exit(0)
      if (this.destroying || !this.windowCreated) return { reason: "term" };
      yield* this.destroy();
      return { reason: "term" };
    }
  }

  private *startup(): Generator<Pause, void, void> {
    const ke = loadKEFile(this.files, this.cpu.space, this.platform, this.keName);
    if (!ke) throw new Exit({ reason: "startup" });
    this.mainKE = ke;
    this.cpu.mainKE = ke;
    this.sysStartup(ke);
    // InitScreen(0, 0): no screen yet, so no KHDR_SCREEN_CHANGE
    this.initScreen(0, 0);
    yield* this.keMsg(KHDR_BEGIN_STARTUP, 0, 0, 0);
    // CreateWindow: sends WM_SIZE and WM_MOVE (ProgramReady is FALSE: they are only queued)
    this.windowCreated = true;
    yield* this.wmSize();
    const pos = this.platform.windowPos();
    if (pos) this.addMsg(KHDR_WINDOW_MOVE, pos.x & 0xffff, pos.y & 0xffff, 0);
    fixCsvDates(this.files);
    yield* this.keMsg(KHDR_END_STARTUP, 0, 0, 0);
    // ShowWindow: activates the window (WM_ACTIVATEAPP)
    this.addMsg(KHDR_KEY_UP, KEY_ACTIVATE_APP, 1, 0);
    yield* this.keMsg(KHDR_IDLE, 0, 0, 0);
  }

  /**
   * The font part of SysStartup. KINT 1 games come without a `fonts` file: they get the
   * GDI text of KINT 1 (gdi-text.ts) instead.
   */
  private sysStartup(ke: KE): void {
    if (ke.reqMajor < 2) {
      this.gfx.gdiText = new GdiText(this.env.sysFontRenderer, this.env.warn);
      return;
    }
    try {
      this.gfx.fonts = loadFonts(this.files);
    } catch (error) {
      if (!(error instanceof FontsError)) throw error;
      this.platform.systemMessage(error.message);
      throw new Exit({ reason: "startup" });
    }
    if (!this.gfx.fonts) {
      this.platform.systemMessage("FONTS file missing");
      throw new Exit({ reason: "startup" });
    }
  }

  /**
   * InitScreen(minW, minH) without its KHDR_SCREEN_CHANGE (see `screenChanged`). The display
   * size is GetDeviceCaps' HORZRES x VERTRES.
   */
  private initScreen(minW: number, minH: number): boolean {
    const display = this.platform.screenSize();
    const redraw = this.gfx.kBuf !== null;
    this.gfx.gdiText?.initScreen(display.w, display.h);
    if (!this.gfx.initScreen(display.w, display.h, minW, minH)) {
      this.platform.systemMessage("Failed creating screen BITMAP");
      throw new Exit({ reason: "crash", error: new Error("Failed creating screen BITMAP") });
    }
    return redraw;
  }

  /** InitScreen's end: "call the SCREEN_CHANGE code in the KE module". */
  private *screenChanged(): Generator<Pause, void, void> {
    this.addMsg(KHDR_SCREEN_CHANGE, 0, 0, 0);
    yield* this.sendNextMsg();
  }

  /** PeekMessage(PM_NOREMOVE): is a Windows message waiting? */
  private peekMessage(): boolean {
    return this.posted.length > 0 || this.invalid !== null || this.timerDue;
  }

  /**
   * GetMessage + DispatchMessage: waits for a message and handles it. Returns the end when
   * the window was destroyed (PostQuitMessage).
   */
  private *getMessage(): Generator<Pause, ProgramEnd | null, void> {
    for (;;) {
      // order of GetMessage: posted and input messages, then WM_PAINT, then WM_TIMER
      const msg = this.posted.shift();
      if (msg) return yield* this.wndProc(msg);
      if (this.invalid) {
        this.wmPaint();
        return null;
      }
      if (this.timerDue) {
        this.timerDue = false;
        if (this.ready) this.addMsg(KHDR_TIMER, 0, 0, 0);
        return null;
      }
      yield "waiting";
    }
  }

  /** Ends the time slice if it is used up. */
  private *slice(): Generator<Pause, void, void> {
    if (this.now() >= this.deadline) yield "busy";
  }

  // ---- Messages to the .KE ------------------------------------------------------------------

  /** KEmsg(&mainKE, ...): runs the handler, through any suspensions. */
  private *keMsg(cmd: number, a1: number, a2: number, a3: number): Generator<Pause, number, void> {
    const ke = this.mainKE;
    if (!ke) throw new Error("no main .KE");
    let r = keMsg(this.cpu, ke, cmd, a1 >>> 0, a2 >>> 0, a3 >>> 0);
    while (r === null) {
      yield "suspended";
      r = resumeKeMsg(this.cpu, ke);
    }
    return r;
  }

  /** AddMsg: queues the message (KINTmsgs is gone only after WM_DESTROY, see class comment). */
  private addMsg(cmd: number, a1: number, a2: number, a3: number): void {
    if (this.queueAlive) this.messages.push(cmd, a1 >>> 0, a2 >>> 0, a3 >>> 0);
  }

  /** SendNextMsg */
  private *sendNextMsg(): Generator<Pause, void, void> {
    if (!this.queueAlive) return;
    const m = this.messages.shift();
    if (m) yield* this.keMsg(m.cmd, m.arg1, m.arg2, m.arg3);
  }

  private *drainQueue(): Generator<Pause, void, void> {
    while (this.queueAlive && this.messages.length > 0) yield* this.sendNextMsg();
  }

  // ---- MainWndProc --------------------------------------------------------------------------

  private *wndProc(msg: WinMsg): Generator<Pause, ProgramEnd | null, void> {
    switch (msg.type) {
      case "key":
        this.wmKey(msg.down, msg.vk & 0xffff, msg.sys, msg.repeat ?? 1);
        return null;
      case "char":
        if (msg.code >= 0x20) this.addMsg(KHDR_CHAR, msg.code, (msg.repeat ?? 1) & 0xffff, 0);
        return null;
      case "mouseMove": {
        this.curCur = -1; // so we know if K code sets the cursor
        const xy = this.fixXY(msg.x, msg.y);
        this.addMsg(KHDR_POINTER_MOVE, sx16(xy & 0xffff), sx16(xy >>> 16), msg.mk);
        if (this.curCur === -1) this.setCursor(0); // force the normal cursor
        return null;
      }
      case "button":
        this.wmButton(msg);
        return null;
      case "wheel": {
        const code = msg.horizontal ? KEY_MOUSE_HWHEEL : KEY_MOUSE_WHEEL;
        const notches = Math.trunc(sx16(msg.delta) / WHEEL_DELTA);
        this.addMsg(KHDR_KEY_DOWN, code, notches, this.fixXY(msg.x, msg.y));
        return null;
      }
      case "size":
        yield* this.wmSize();
        return null;
      case "activateApp":
        this.addMsg(KHDR_KEY_UP, KEY_ACTIVATE_APP, 1, 0);
        return null;
      case "timer":
        return null; // never queued (see post)
      case "musicDone":
        this.platform.stopMusic(); // HaltMidi; MusicPlaying = 0
        this.addMsg(KHDR_MUSIC_DONE, 0, 0, 0);
        return null;
      case "close":
        // if KHDR_QUERY_QUIT returns 0, don't quit, else DestroyWindow
        if (!(yield* this.keMsg(KHDR_QUERY_QUIT, 0, 0, 0))) return null;
        yield* this.destroy();
        return { reason: "quit" };
      case "endSession":
        yield* this.keMsg(KHDR_QUERY_QUIT, 1, 0, 0); // WM_QUERYENDSESSION
        yield* this.keMsg(KHDR_QUERY_QUIT, 1, 0, 0); // WM_ENDSESSION
        yield* this.drainQueue();
        this.freeQueue();
        return { reason: "session" };
      case "displayChange":
        if (this.initScreen(-1, -1)) yield* this.screenChanged();
        return null;
    }
  }

  private wmKey(down: boolean, vk: number, sys: boolean, repeat: number): void {
    const alpha = (vk >= 0x30 && vk <= 0x39) || (vk >= 0x41 && vk <= 0x5a);
    const count = repeat & 0xffff;
    if (alpha) {
      this.addMsg(down ? KHDR_ALPHAKEY_DOWN : KHDR_ALPHAKEY_UP, vk, count, 0);
      // Windows sends no WM_CHAR for Alt+alpha keys: KINT sends it itself
      if (down && sys) this.addMsg(KHDR_CHAR, vk, count, 0);
    } else if (sys) {
      // "menu" keys set arg3 to 1; no cursor-key mapping here
      this.addMsg(down ? KHDR_KEY_DOWN : KHDR_KEY_UP, vk, count, 1);
    } else {
      this.addMsg(down ? KHDR_KEY_DOWN : KHDR_KEY_UP, this.mapCursor(vk), count, 0);
    }
  }

  private wmButton(msg: Extract<WinMsg, { type: "button" }>): void {
    const cmd = msg.down ? KHDR_KEY_DOWN : KHDR_KEY_UP;
    const xy = this.fixXY(msg.x, msg.y);
    switch (msg.button) {
      case "left":
        this.addMsg(cmd, VK_LBUTTON, msg.mk, xy);
        break;
      case "right":
        this.addMsg(cmd, VK_RBUTTON, msg.mk, xy);
        break;
      case "middle":
        this.addMsg(cmd, VK_MBUTTON, msg.mk, xy);
        break;
      case "x1":
      case "x2": {
        // wParam: the button (XBUTTON1 / XBUTTON2) in the high word, MK_* flags in the low word
        const wParam = ((msg.button === "x1" ? 1 : 2) << 16) | (msg.mk & 0xffff);
        this.addMsg(cmd, msg.button === "x1" ? KEY_MOUSE_BACK : KEY_MOUSE_FORWARD, wParam, xy);
        break;
      }
    }
  }

  /** WM_SIZE (also sent by CreateWindow): the client area from the platform. */
  private *wmSize(): Generator<Pause, void, void> {
    // flush the queue, else KHDR_TIMER messages could keep KHDR_WINDOW_SIZE from getting through
    if (this.ready) yield* this.drainQueue();
    const area = this.platform.clientArea();
    if (area.state === "minimized") {
      this.minimized = true;
      this.addMsg(KHDR_WINDOW_HIDDEN, 1, 0, 0);
      if (this.platform.musicPlaying()) this.platform.pauseMusic();
      return;
    }
    if (this.minimized) {
      this.addMsg(KHDR_WINDOW_HIDDEN, 0, 0, 0);
      this.platform.resumeMusic();
    }
    const screen = this.gfx.resolve(null);
    const rotated = (screen.orient & BMO_90) !== 0;
    screen.logW = (rotated ? area.h : area.w) & 0xffff;
    screen.logH = (rotated ? area.w : area.h) & 0xffff;
    const { logW, logH } = screen;
    if (logW > screen.physW || logH > screen.physH) {
      if (this.initScreen(logW, logH)) yield* this.screenChanged();
    }
    // CS_HREDRAW | CS_VREDRAW: Windows invalidates the whole client area
    if (area.w > 0 && area.h > 0) {
      this.invalid = union(this.invalid, { left: 0, top: 0, right: area.w, bottom: area.h });
    }
    const kstate = area.state === "maximized" ? K_MAXIMIZED : K_RESTORED;
    this.addMsg(KHDR_WINDOW_SIZE, logW, logH, kstate);
    if (this.ready) yield* this.sendNextMsg();
    this.minimized = false;
  }

  /** WM_PAINT: BitBlt the invalid region from the screen bitmap. */
  private wmPaint(): void {
    if (this.invalid) this.painted = union(this.painted, this.invalid);
    this.invalid = null;
  }

  /** WM_DESTROY */
  private *destroy(): Generator<Pause, void, void> {
    this.destroying = true;
    if (this.platform.musicPlaying()) this.platform.stopMusic();
    if (this.timerOn) this.stopTimer();
    yield* this.drainQueue();
    this.freeQueue();
    // the program is being killed, tell the K code so it can clean up
    yield* this.keMsg(KHDR_SHUT_DOWN, 0, 0, 0);
    // SysCleanup
    this.gfx.deleteAllBitmaps();
    this.gfx.fonts = null;
    this.gfx.gdiText?.free();
    this.gfx.gdiText = null;
  }

  private freeQueue(): void {
    this.messages.clear();
    this.queueAlive = false;
  }

  // ---- Screen orientation (FixXY, MapCursor) ------------------------------------------------

  /** FixXY: client coordinates to KINT's, packed as y << 16 | x (low WORDs). */
  private fixXY(cx: number, cy: number): number {
    const screen = this.gfx.resolve(null);
    const x = sx16(cx);
    const y = sx16(cy);
    const { logW: w, logH: h } = screen;
    const pack = (a: number, b: number): number => ((a & 0xffff) | (b << 16)) >>> 0;
    switch (screen.orient) {
      case BMO_NORMAL:
        return pack(x, y);
      case BMO_180:
        return pack(w - 1 - x, h - 1 - y);
      case BMO_90:
        return pack(w - 1 - y, x);
      case BMO_270:
        return pack(y, h - 1 - x);
      case BMO_FNORMAL:
        return pack(w - 1 - x, y);
      case BMO_F180:
        return pack(x, h - 1 - y);
      case BMO_F90:
        return pack(w - 1 - y, h - 1 - x);
      case BMO_F270:
        return pack(y, x);
      default:
        this.gfx.soErr(screen);
        return 0;
    }
  }

  /** MapCursor: arrow keys turned with the screen. */
  private mapCursor(vk: number): number {
    const screen = this.gfx.resolve(null);
    const map = (l: number, r: number, u: number, d: number): number =>
      vk === VK_LEFT ? l : vk === VK_RIGHT ? r : vk === VK_UP ? u : vk === VK_DOWN ? d : vk;
    switch (screen.orient) {
      case BMO_NORMAL:
        return vk;
      case BMO_180:
        return map(VK_RIGHT, VK_LEFT, VK_DOWN, VK_UP);
      case BMO_90:
        return map(VK_UP, VK_DOWN, VK_RIGHT, VK_LEFT);
      case BMO_270:
        return map(VK_DOWN, VK_UP, VK_LEFT, VK_RIGHT);
      case BMO_FNORMAL:
        return map(VK_RIGHT, VK_LEFT, VK_UP, VK_DOWN);
      case BMO_F180:
        return map(VK_LEFT, VK_RIGHT, VK_DOWN, VK_UP);
      case BMO_F90:
        return map(VK_DOWN, VK_UP, VK_RIGHT, VK_LEFT);
      case BMO_F270:
        return map(VK_UP, VK_DOWN, VK_LEFT, VK_RIGHT);
      default:
        this.gfx.soErr(screen);
        return 0;
    }
  }

  // ---- The Host the SysFuncs see ------------------------------------------------------------

  private setCursor(type: number): void {
    this.curCur = type;
    this.platform.setCursor(type);
  }

  private stopTimer(): void {
    this.timerOn = this.timerDue = false;
    this.platform.stopTimer();
  }

  private createHost(): Host {
    const p = this.platform;
    return {
      ticks: () => p.ticks(),
      localTime: (): KTime => p.localTime(),
      sleep: (ms, canSuspend) => {
        // KSleep busy-waits; a nested run cannot be suspended and does not wait
        if (!canSuspend || ms === 0) return false;
        this.suspension = { state: "sleeping", until: (p.ticks() + ms) >>> 0 };
        return true;
      },
      flushScreen: (canSuspend) => {
        // UpdateWindow: WM_PAINT now if anything is invalid
        if (!this.invalid) return false;
        this.wmPaint();
        if (!canSuspend) return false;
        this.suspension = { state: "flushing" };
        return true;
      },
      setCursor: (type) => {
        this.setCursor(type);
      },
      setTitle: (title) => {
        p.setTitle(title);
      },
      captureMouse: (capture) => {
        p.captureMouse(capture);
      },
      windowPos: (): WindowPos | null => (this.windowCreated ? p.windowPos() : null),
      screenSize: () => p.screenSize(),
      systemMessage: (text) => {
        p.systemMessage(text);
      },
      startTimer: (ms) => {
        // SetTimer only if no timer runs
        if (this.timerOn) return;
        this.timerOn = true;
        p.startTimer(ms);
      },
      stopTimer: () => {
        if (this.timerOn) this.stopTimer();
      },
      playSound: (wav, noStop) => {
        p.playSound(wav, noStop);
      },
      playMusic: (midi) => p.playMusic(midi),
      stopMusic: () => {
        p.stopMusic();
      },
      pauseMusic: () => {
        p.pauseMusic();
      },
      resumeMusic: () => {
        p.resumeMusic();
      },
      musicPlaying: () => p.musicPlaying(),
      writeClipboard: (text) => {
        p.writeClipboard(text);
      },
      readClipboard: () => p.readClipboard(),
    };
  }
}

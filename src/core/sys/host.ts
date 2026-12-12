/**
 * What the SysFuncs need from the platform: the parts of KINT's main.c / midi.c that talk to
 * Windows (clock, window, sound, timer, message queue). The browser platform implements it
 * (step 8); `NullHost` is a deterministic stand-in for tests and headless runs.
 *
 * All methods are synchronous; the K code waits for none of them. Texts are already decoded
 * (see each method for the encoding the C code used).
 */
import {
  KHDR_IDLE,
  KHDR_KEY_DOWN,
  KHDR_KEY_UP,
  KHDR_POINTER_MOVE,
  KHDR_TIMER,
} from "../constants.ts";

/** Local time as GetLocalTime gives it (KGetTime, SYS_TIMEREG, SYS_TIMERSTR). */
export interface KTime {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number;
  minute: number;
  second: number;
}

/** A queued message (C: one KINTmsgs entry): a KHDR_* vector offset and its three arguments. */
export interface KMessage {
  cmd: number;
  arg1: number;
  arg2: number;
  arg3: number;
}

/** KINT_GetWindowPos: the window's normal position and size and its show state (SW_*). */
export interface WindowPos {
  x: number;
  y: number;
  w: number;
  h: number;
  showCmd: number;
}

/** SW_SHOWNORMAL (WinUser.h), the show state of a normal window. */
export const SW_SHOWNORMAL = 1;

export interface Host {
  // ---- Time ---------------------------------------------------------------------------------

  /**
   * KGetTicks: milliseconds since the program started (a DWORD that may wrap). K code times
   * animations and the puzzle clock with it, so it should be accurate to a few ms.
   */
  ticks(): number;

  /** GetLocalTime. */
  localTime(): KTime;

  /**
   * KSleep: C busy-waits `ms` milliseconds; messages arriving meanwhile are dropped (InSleep
   * gates AddMsg). Returns true if the caller must suspend the CPU (`cpu.suspend()`) and the
   * host resumes the program after the time is up, false if the time has already passed
   * (e.g. a test clock was advanced). `canSuspend` false (`cpu.canSuspend`: a SysFunc of a
   * .KE run by a message from another .KE) forbids the suspension: the host must return
   * false and the program goes on at once.
   */
  sleep(ms: number, canSuspend: boolean): boolean;

  // ---- Window and display -------------------------------------------------------------------

  /**
   * FlushScreen (UpdateWindow): show the invalidated parts of the screen bitmap now. Returns
   * true if the caller must suspend the CPU so the platform can present; `canSuspend` as for
   * `sleep` (false: return false, present later).
   */
  flushScreen(canSuspend: boolean): boolean;

  /**
   * KSetCursor: 1 = wait, 2 = hotlink (C: IDC_UPARROW), any other value (normally 0) = arrow.
   */
  setCursor(type: number): void;

  /** KSetTitle: the window title (C: mbstowcs in the "C" locale, i.e. Latin-1). */
  setTitle(title: string): void;

  /** KCaptureMouse: SetCapture / ReleaseCapture (pointer events outside the window). */
  captureMouse(capture: boolean): void;

  /** KINT_GetWindowPos (SYS_SETWINDOWPOS is ignored: a page cannot move its window). */
  windowPos(): WindowPos;

  /** SYS_GETSCREENSIZE: the size of the physical screen (C: GetMonitorInfo). */
  screenSize(): { w: number; h: number };

  /** SystemMessage: a modal message box (C: MessageBoxW of the UTF-8 text, title "!"). */
  systemMessage(text: string): void;

  // ---- Main loop ----------------------------------------------------------------------------

  /** StartTimer: periodic KHDR_TIMER messages every `ms` milliseconds. */
  startTimer(ms: number): void;

  /** StopTimer. */
  stopTimer(): void;

  /**
   * KeyMsg (SYS_GETSYSTEMDATA 90): drops every queued KHDR_POINTER_MOVE, KHDR_TIMER and
   * KHDR_IDLE message, then removes and returns the first KHDR_KEY_DOWN / KHDR_KEY_UP message
   * (null if there is none).
   */
  keyMsg(): KMessage | null;

  // ---- Sound --------------------------------------------------------------------------------

  /**
   * sndPlaySound(SND_ASYNC | SND_NODEFAULT) of a WAV file image: stops the sound playing
   * now, unless `noStop` (SND_NOSTOP), in which case the new sound is not played while
   * another one plays.
   */
  playSound(wav: Uint8Array, noStop: boolean): void;

  /** PlayMidi of a MIDI file image (after StopMusic). Returns false if it cannot play. */
  playMusic(midi: Uint8Array): boolean;

  /** StopMusic (HaltMidi). */
  stopMusic(): void;

  /** PauseMidi / ResumeMidi (SYS_PLAYMUSIC with a NULL name). */
  pauseMusic(): void;
  resumeMusic(): void;

  /**
   * C's MusicPlaying: true from a successful `playMusic` until `stopMusic` or the end of the
   * piece (pausing does not clear it). At the end the main loop also posts KHDR_MUSIC_DONE.
   */
  musicPlaying(): boolean;

  // ---- Clipboard (hooks only for now: NullHost has no text and ignores writes) ---------------

  /** SYS_GETSYSTEMDATA 8: put text on the clipboard. */
  writeClipboard(text: string): void;

  /** SYS_GETSYSTEMDATA 9: the clipboard text, null if there is none (C: CF_TEXT unavailable). */
  readClipboard(): string | null;
}

/**
 * A host without a platform: a manual clock (`time`, advanced by `sleep`), no window, no
 * sound, an empty message queue. Records what it was asked to do, for tests.
 */
export class NullHost implements Host {
  /** Milliseconds since start (ticks()). */
  time = 0;
  now: KTime = { year: 2000, month: 1, day: 1, hour: 0, minute: 0, second: 0 };
  title = "";
  cursor = 0;
  captured = false;
  timer = 0;
  readonly messages: string[] = [];
  /** The queued messages (any kind) `keyMsg` looks at, oldest first. */
  readonly keyQueue: KMessage[] = [];
  music = false;
  screen = { w: 1024, h: 768 };
  window: WindowPos = { x: 0, y: 0, w: 800, h: 600, showCmd: SW_SHOWNORMAL };

  ticks(): number {
    return this.time >>> 0;
  }

  localTime(): KTime {
    return { ...this.now };
  }

  /** The time passes at once: never suspends. */
  sleep(ms: number, _canSuspend: boolean): boolean {
    this.time += ms;
    return false;
  }

  flushScreen(_canSuspend: boolean): boolean {
    return false;
  }

  setCursor(type: number): void {
    this.cursor = type;
  }

  setTitle(title: string): void {
    this.title = title;
  }

  captureMouse(capture: boolean): void {
    this.captured = capture;
  }

  windowPos(): WindowPos {
    return { ...this.window };
  }

  screenSize(): { w: number; h: number } {
    return { ...this.screen };
  }

  systemMessage(text: string): void {
    this.messages.push(text);
  }

  startTimer(ms: number): void {
    this.timer = ms;
  }

  stopTimer(): void {
    this.timer = 0;
  }

  keyMsg(): KMessage | null {
    const queue = this.keyQueue.filter(
      (m) => m.cmd !== KHDR_POINTER_MOVE && m.cmd !== KHDR_TIMER && m.cmd !== KHDR_IDLE,
    );
    const i = queue.findIndex((m) => m.cmd === KHDR_KEY_DOWN || m.cmd === KHDR_KEY_UP);
    const [found] = i < 0 ? [] : queue.splice(i, 1);
    this.keyQueue.splice(0, this.keyQueue.length, ...queue);
    return found ?? null;
  }

  playSound(): void {
    // no sound
  }

  playMusic(): boolean {
    this.music = true;
    return true;
  }

  stopMusic(): void {
    this.music = false;
  }

  pauseMusic(): void {
    // keeps MusicPlaying, like PauseMidi
  }

  resumeMusic(): void {
    // nothing to resume
  }

  musicPlaying(): boolean {
    return this.music;
  }

  writeClipboard(): void {
    // dummy clipboard (for now also in the browser)
  }

  readClipboard(): string | null {
    return null;
  }
}

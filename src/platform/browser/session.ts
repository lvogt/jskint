import { type DecodedImage, JpegCache } from "../../core/gfx/jpeg.ts";
import {
  type ClientArea,
  type Platform,
  Program,
  type ProgramEnd,
  type RunResult,
  type WinMsg,
} from "../../core/program/program.ts";
import { type KTime, SW_SHOWNORMAL, type WindowPos } from "../../core/sys/host.ts";
import { KFiles } from "../../core/vfs/kfiles.ts";
import type { MemFS } from "../../core/vfs/memfs.ts";
import type { BrowserAudio } from "./audio.ts";
import { Display, toKint } from "./display.ts";
import { Input } from "./input.ts";
import { primeJpegs } from "./jpeg-decode.ts";
import { CanvasSysFontRenderer } from "./sysfont-canvas.ts";

/** This build's version, e.g. "1.0.0" (vite.config.ts). */
declare const __JSKINT_VERSION__: string;

/** Milliseconds of K code per `run` before the browser gets control back. */
const SLICE_MS = 8;
/** SetTimer's USER_TIMER_MINIMUM. */
const MIN_TIMER_MS = 10;
const SW_SHOWMAXIMIZED = 3;

/** IDC_UPARROW, KINT's "hotlink" cursor. */
const UP_ARROW = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="22"><path d="M7.5 1 L14 9 H10 V21 H5 V9 H1 Z" fill="white" stroke="black"/></svg>',
)}") 7 1, default`;

export interface SessionOptions {
  /** The element the game's window (canvas) fills. */
  container: HTMLElement;
  install: MemFS;
  userData: MemFS;
  game: string;
  /** Unlocked from a user gesture before the session starts. */
  audio: BrowserAudio;
  /** SystemMessage (C: a message box). */
  systemMessage: (text: string) => void;
  /** The program ended; the session has cleaned up. */
  onEnd: (end: ProgramEnd) => void;
  warn?: (message: string) => void;
  /** JPEG decoding progress before the start. */
  onProgress?: (done: number, total: number) => void;
  /** The program set its window title. */
  onTitle?: (title: string) => void;
}

/** The pre-decoded JPEGs; asking for one that was not decoded is worth a warning. */
class SessionJpegs extends JpegCache {
  warn: (message: string) => void = () => undefined;

  override decode(bytes: Uint8Array): DecodedImage | null {
    if (!this.has(bytes))
      this.warn(`JPEG not pre-decoded (${bytes.length} bytes): it fails to load`);
    return super.decode(bytes);
  }
}

/** One running game: its window (canvas), input, sound and the scheduling of its program. */
export class GameSession implements Platform {
  readonly display: Display;
  readonly program: Program;
  private readonly options: SessionOptions;
  private readonly input: Input;
  private readonly jpeg = new SessionJpegs();
  private readonly start = performance.now();
  private readonly abort = new AbortController();
  private readonly channel = new MessageChannel();
  private scheduled = false;
  private waiting = false;
  private flushing = false;
  private sleepTimer = 0;
  private timer = 0;
  private frame = 0;
  private ended = false;
  private lastSize = "";
  private observer: ResizeObserver | null = null;

  constructor(options: SessionOptions) {
    this.options = options;
    if (options.warn) this.jpeg.warn = options.warn;
    this.display = new Display(options.container);
    this.input = new Input(this.display, (msg) => {
      this.post(msg);
    });
    this.program = new Program({
      files: new KFiles({
        install: options.install,
        userData: options.userData,
        game: options.game,
      }),
      platform: this,
      jpeg: this.jpeg,
      sysFontRenderer: new CanvasSysFontRenderer(),
      ...(options.warn && { warn: options.warn }),
      now: () => performance.now(),
      version: __JSKINT_VERSION__,
    });
    options.audio.onMusicDone = () => {
      this.post({ type: "musicDone" });
    };
    this.channel.port1.onmessage = () => {
      this.step();
    };
  }

  /** Decodes the game's JPEGs, then starts the program. */
  async run(): Promise<void> {
    const failed = await primeJpegs(
      this.options.install,
      [this.options.game, "COMMONUI"],
      this.jpeg,
      this.options.onProgress,
    );
    for (const f of failed) this.options.warn?.(`JPEG not decodable: ${f}`);
    this.display.fit();
    this.lastSize = this.sizeKey();
    const signal = this.abort.signal;
    this.observer = new ResizeObserver(() => {
      this.resized();
    });
    this.observer.observe(this.options.container);
    document.addEventListener(
      "visibilitychange",
      () => {
        this.resized();
      },
      { signal },
    );
    document.addEventListener(
      "fullscreenchange",
      () => {
        this.resized();
      },
      { signal },
    );
    window.addEventListener(
      "focus",
      () => {
        this.post({ type: "activateApp" });
      },
      { signal },
    );
    window.addEventListener(
      "blur",
      () => {
        this.input.releaseKeys();
        this.post({ type: "activateApp" });
      },
      { signal },
    );
    this.display.canvas.focus();
    this.frame = requestAnimationFrame(this.onFrame);
    this.step();
  }

  /** Touches are right clicks (the "Right click" toggle of touch devices). */
  set rightClicks(on: boolean) {
    this.input.rightClicks = on;
  }

  /** Brings up the on-screen keyboard, or puts it away. True if it is up now. */
  toggleKeyboard(): boolean {
    return this.input.toggleKeyboard();
  }

  /** WM_CLOSE: asks the program to quit (it may refuse). */
  close(): void {
    this.post({ type: "close" });
  }

  /** Ends the session at once (no KHDR_SHUT_DOWN): the page is going away. */
  dispose(): void {
    this.cleanUp();
  }

  post(msg: WinMsg): void {
    if (this.ended) return;
    this.program.post(msg);
    if (this.waiting) this.schedule();
  }

  // ---- scheduling ---------------------------------------------------------------------------

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    this.channel.port2.postMessage(null);
  }

  private step(): void {
    this.scheduled = false;
    if (this.ended) return;
    const r: RunResult = this.program.run(SLICE_MS);
    this.waiting = r.state === "waiting";
    switch (r.state) {
      case "busy":
        this.schedule();
        break;
      case "sleeping": {
        const delay = Math.max(0, (r.until - this.ticks()) | 0);
        this.sleepTimer = window.setTimeout(() => {
          this.sleepTimer = 0;
          this.step();
        }, delay);
        break;
      }
      case "flushing":
        // shown at the next frame; hidden pages get no frames
        if (document.hidden) {
          this.present();
          this.schedule();
        } else {
          this.flushing = true;
        }
        break;
      case "ended":
        this.present();
        this.cleanUp();
        this.options.onEnd(r.end);
        break;
      case "waiting":
        break;
    }
  }

  private readonly onFrame = (): void => {
    this.present();
    if (this.flushing) {
      this.flushing = false;
      this.step();
    }
    if (!this.ended) this.frame = requestAnimationFrame(this.onFrame);
  };

  private present(): void {
    const rect = this.program.takePainted();
    const screen = this.program.gfx.kBuf;
    if (rect && screen) {
      // a game that draws past its scaled-down window gets a larger one (and draws again)
      if (this.display.grow(rect)) this.resized();
      this.display.present(screen, rect);
    }
  }

  private sizeKey(): string {
    const a = this.clientArea();
    return `${a.w}x${a.h} ${a.state}`;
  }

  private resized(): void {
    // a flush waits for a frame, and a page hidden meanwhile gets none: show it now
    if (this.flushing && document.hidden) {
      this.flushing = false;
      this.present();
      this.schedule();
    }
    this.display.fit();
    const key = this.sizeKey();
    if (key === this.lastSize) return;
    this.lastSize = key;
    this.post({ type: "size" });
  }

  private cleanUp(): void {
    if (this.ended) return;
    this.ended = true;
    cancelAnimationFrame(this.frame);
    window.clearTimeout(this.sleepTimer);
    window.clearInterval(this.timer);
    this.abort.abort();
    this.observer?.disconnect();
    this.input.dispose();
    this.options.audio.close();
    this.channel.port1.close();
  }

  // ---- Platform ------------------------------------------------------------------------------

  clientArea(): ClientArea {
    const state = document.hidden
      ? "minimized"
      : document.fullscreenElement
        ? "maximized"
        : "restored";
    return { w: this.display.width, h: this.display.height, state };
  }

  ticks(): number {
    return Math.floor(performance.now() - this.start) >>> 0;
  }

  localTime(): KTime {
    const d = new Date();
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
    };
  }

  setCursor(type: number): void {
    this.display.canvas.style.cursor = type === 1 ? "wait" : type === 2 ? UP_ARROW : "default";
  }

  setTitle(title: string): void {
    document.title = title;
    this.options.onTitle?.(title);
  }

  captureMouse(capture: boolean): void {
    this.input.capture(capture);
  }

  windowPos(): WindowPos {
    const maximized = document.fullscreenElement !== null;
    return {
      x: 0,
      y: 0,
      w: this.display.width,
      h: this.display.height,
      showCmd: maximized ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL,
    };
  }

  screenSize(): { w: number; h: number } {
    // never smaller than the window: a phone's screen is, the client area at least 640 x 480
    return {
      w: Math.max(toKint(screen.width), this.display.width),
      h: Math.max(toKint(screen.height), this.display.height),
    };
  }

  systemMessage(text: string): void {
    this.options.systemMessage(text);
  }

  startTimer(ms: number): void {
    window.clearInterval(this.timer);
    this.timer = window.setInterval(
      () => {
        this.post({ type: "timer" });
      },
      Math.max(MIN_TIMER_MS, ms),
    );
  }

  stopTimer(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
  }

  // The browser may refuse a sound (e.g. a sample rate it does not support): the game
  // goes on without it, as it would without a sound card.
  playSound(wav: Uint8Array, noStop: boolean): void {
    try {
      this.options.audio.playSound(wav, noStop);
    } catch (e) {
      this.options.warn?.(`Sound not playable: ${String(e)}`);
    }
  }

  playMusic(midi: Uint8Array): boolean {
    try {
      return this.options.audio.playMusic(midi);
    } catch (e) {
      this.options.warn?.(`Music not playable: ${String(e)}`);
      this.options.audio.stopMusic();
      return false;
    }
  }

  stopMusic(): void {
    this.options.audio.stopMusic();
  }

  pauseMusic(): void {
    this.options.audio.pauseMusic();
  }

  resumeMusic(): void {
    this.options.audio.resumeMusic();
  }

  musicPlaying(): boolean {
    return this.options.audio.musicPlaying();
  }

  writeClipboard(): void {
    // dummy clipboard for now
  }

  readClipboard(): string | null {
    return null;
  }
}

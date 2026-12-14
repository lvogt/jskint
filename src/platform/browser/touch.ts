/**
 * Touch screens for games made for a mouse and a keyboard (no DOM here; input.ts feeds it):
 *
 * - `TouchClicks`: a touch is a left click when lifted, a left drag once it moves, and a
 *   right click when held still (long press). With `rightClicks` on, every touch is a
 *   right click.
 * - `textChange`: what an on-screen keyboard typed into a text field, as the difference
 *   between its old and new text (virtual keyboards often send no usable key events).
 */
import type { WinMsg } from "../../core/program/program.ts";
import { VK_BACK } from "./keys.ts";

/** How long a touch is held still to be a right click. */
export const LONG_PRESS_MS = 450;
/** How far (CSS pixels) a touch may move and still be a click. */
export const TOUCH_SLOP = 10;

const MK_LBUTTON = 0x01;
const MK_RBUTTON = 0x02;

/** A touch position: on the screen (CSS pixels, for distances) and in the game window. */
export interface TouchPoint {
  screenX: number;
  screenY: number;
  x: number;
  y: number;
}

export interface TouchClicksOptions {
  post: (msg: WinMsg) => void;
  setTimer: (callback: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  /** A touch became a right click by being held (e.g. to vibrate). */
  onLongPress?: () => void;
}

export class TouchClicks {
  /** Every touch is a right click (the "Right click" toggle). */
  rightClicks = false;
  private readonly options: TouchClicksOptions;
  /** "pending": touched, not yet known which click it is. */
  private phase: "idle" | "pending" | "left" | "right" = "idle";
  private start: TouchPoint = { screenX: 0, screenY: 0, x: 0, y: 0 };
  private last = { x: 0, y: 0 };
  private timer: number | null = null;

  constructor(options: TouchClicksOptions) {
    this.options = options;
  }

  down(p: TouchPoint): void {
    if (this.phase !== "idle") this.cancel();
    this.start = p;
    this.last = { x: p.x, y: p.y };
    this.options.post({ type: "mouseMove", x: p.x, y: p.y, mk: 0 });
    if (this.rightClicks) {
      this.press("right");
      return;
    }
    this.phase = "pending";
    this.timer = this.options.setTimer(() => {
      this.timer = null;
      if (this.phase !== "pending") return;
      this.press("right");
      this.options.onLongPress?.();
    }, LONG_PRESS_MS);
  }

  move(p: TouchPoint): void {
    if (this.phase === "idle") return;
    if (this.phase === "pending") {
      const dx = p.screenX - this.start.screenX;
      const dy = p.screenY - this.start.screenY;
      if (dx * dx + dy * dy <= TOUCH_SLOP * TOUCH_SLOP) return;
      this.press("left"); // a drag: pressed where the touch began
    }
    this.last = { x: p.x, y: p.y };
    this.options.post({ type: "mouseMove", x: p.x, y: p.y, mk: this.mk() });
  }

  up(p: TouchPoint): void {
    if (this.phase === "idle") return;
    if (this.phase === "pending") {
      this.press("left"); // a tap: a click where it began
    } else {
      this.last = { x: p.x, y: p.y };
    }
    this.release();
  }

  /** The browser took the touch over (or the game ended): release what is pressed. */
  cancel(): void {
    if (this.phase === "pending") this.stopTimer();
    else if (this.phase !== "idle") this.release();
    this.phase = "idle";
  }

  private press(button: "left" | "right"): void {
    this.stopTimer();
    this.phase = button;
    const { x, y } = this.start;
    this.options.post({ type: "button", down: true, button, x, y, mk: this.mk() });
  }

  private release(): void {
    const button = this.phase === "right" ? "right" : "left";
    this.phase = "idle";
    const { x, y } = this.last;
    this.options.post({ type: "button", down: false, button, x, y, mk: 0 });
  }

  private mk(): number {
    return this.phase === "left" ? MK_LBUTTON : this.phase === "right" ? MK_RBUTTON : 0;
  }

  private stopTimer(): void {
    if (this.timer !== null) this.options.clearTimer(this.timer);
    this.timer = null;
  }
}

/** How a text field's text changed: characters deleted from its end, then text added. */
export function textChange(before: string, after: string): { deleted: number; added: string } {
  let same = 0;
  while (same < before.length && same < after.length && before[same] === after[same]) same++;
  return { deleted: before.length - same, added: after.slice(same) };
}

/**
 * The messages of typing `added` after deleting `deleted` characters, as a physical keyboard
 * sends them (input.ts): Backspace is a key without a character; a letter, digit or space
 * is its key with its character; other characters come as characters only.
 */
export function typingMessages(deleted: number, added: string): WinMsg[] {
  const msgs: WinMsg[] = [];
  const key = (vk: number): void => {
    msgs.push({ type: "key", down: true, vk, sys: false });
    msgs.push({ type: "key", down: false, vk, sys: false });
  };
  for (let i = 0; i < deleted; i++) key(VK_BACK);
  for (let i = 0; i < added.length; i++) {
    const code = added.charCodeAt(i);
    const ch = added[i] ?? "";
    const vk = /[a-z]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : /[0-9 ]/.test(ch) ? code : 0;
    if (vk) msgs.push({ type: "key", down: true, vk, sys: false });
    msgs.push({ type: "char", code });
    if (vk) msgs.push({ type: "key", down: false, vk, sys: false });
  }
  return msgs;
}

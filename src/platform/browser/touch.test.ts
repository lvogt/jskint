import { describe, expect, it } from "vitest";

import type { WinMsg } from "../../core/program/program.ts";
import { VK_BACK } from "./keys.ts";
import {
  LONG_PRESS_MS,
  textChange,
  TouchClicks,
  type TouchPoint,
  typingMessages,
} from "./touch.ts";

/** Touch points whose game coordinates are half their screen coordinates. */
const at = (screenX: number, screenY: number): TouchPoint => ({
  screenX,
  screenY,
  x: screenX / 2,
  y: screenY / 2,
});

function setup() {
  const msgs: WinMsg[] = [];
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  let longPresses = 0;
  const touches = new TouchClicks({
    post: (m) => msgs.push(m),
    setTimer: (callback, ms) => {
      timers.set(next, { callback, ms });
      return next++;
    },
    clearTimer: (id) => timers.delete(id),
    onLongPress: () => longPresses++,
  });
  const fire = (): void => {
    const pending = [...timers.values()];
    timers.clear();
    for (const t of pending) t.callback();
  };
  const take = (): WinMsg[] => msgs.splice(0);
  return { touches, timers, fire, take, longPresses: () => longPresses };
}

const move = (x: number, y: number, mk: number): WinMsg => ({ type: "mouseMove", x, y, mk });
const button = (down: boolean, b: "left" | "right", x: number, y: number, mk: number): WinMsg => ({
  type: "button",
  down,
  button: b,
  x,
  y,
  mk,
});

describe("TouchClicks", () => {
  it("makes a tap a left click where it began, when lifted", () => {
    const t = setup();
    t.touches.down(at(100, 60));
    expect(t.take()).toEqual([move(50, 30, 0)]); // the pointer moves there; nothing pressed yet
    t.touches.move(at(105, 64)); // within the slop: still a tap
    expect(t.take()).toEqual([]);
    t.touches.up(at(105, 64));
    expect(t.take()).toEqual([button(true, "left", 50, 30, 1), button(false, "left", 50, 30, 0)]);
    expect(t.timers.size).toBe(0);
  });

  it("makes a moving touch a left drag that starts where the touch began", () => {
    const t = setup();
    t.touches.down(at(100, 60));
    t.take();
    t.touches.move(at(140, 60));
    expect(t.take()).toEqual([button(true, "left", 50, 30, 1), move(70, 30, 1)]);
    t.fire(); // the long press timer was stopped
    t.touches.up(at(160, 80));
    expect(t.take()).toEqual([button(false, "left", 80, 40, 0)]);
  });

  it("makes a touch held still a right click", () => {
    const t = setup();
    t.touches.down(at(100, 60));
    t.take();
    expect([...t.timers.values()].map((x) => x.ms)).toEqual([LONG_PRESS_MS]);
    t.fire();
    expect(t.take()).toEqual([button(true, "right", 50, 30, 2)]);
    expect(t.longPresses()).toBe(1);
    t.touches.move(at(140, 60)); // a right drag
    t.touches.up(at(140, 60));
    expect(t.take()).toEqual([move(70, 30, 2), button(false, "right", 70, 30, 0)]);
  });

  it("makes every touch a right click while rightClicks is on", () => {
    const t = setup();
    t.touches.rightClicks = true;
    t.touches.down(at(100, 60));
    t.touches.up(at(100, 60));
    expect(t.take()).toEqual([
      move(50, 30, 0),
      button(true, "right", 50, 30, 2),
      button(false, "right", 50, 30, 0),
    ]);
    expect(t.timers.size).toBe(0);
    expect(t.longPresses()).toBe(0);
  });

  it("drops a cancelled touch, or releases its button", () => {
    const t = setup();
    t.touches.down(at(100, 60));
    t.touches.cancel();
    t.fire();
    t.touches.up(at(100, 60));
    expect(t.take()).toEqual([move(50, 30, 0)]);
    t.touches.down(at(100, 60));
    t.touches.move(at(200, 60));
    t.take();
    t.touches.cancel();
    expect(t.take()).toEqual([button(false, "left", 100, 30, 0)]);
  });
});

describe("on-screen keyboard", () => {
  it("finds what was deleted and added", () => {
    expect(textChange(" ", " ab")).toEqual({ deleted: 0, added: "ab" });
    expect(textChange(" ab", " a")).toEqual({ deleted: 1, added: "" });
    expect(textChange(" helo", " hello")).toEqual({ deleted: 1, added: "lo" }); // autocorrect
    expect(textChange(" ", "")).toEqual({ deleted: 1, added: "" });
  });

  it("types as a physical keyboard does", () => {
    expect(typingMessages(1, "a1.")).toEqual([
      { type: "key", down: true, vk: VK_BACK, sys: false },
      { type: "key", down: false, vk: VK_BACK, sys: false },
      { type: "key", down: true, vk: 0x41, sys: false },
      { type: "char", code: 0x61 },
      { type: "key", down: false, vk: 0x41, sys: false },
      { type: "key", down: true, vk: 0x31, sys: false },
      { type: "char", code: 0x31 },
      { type: "key", down: false, vk: 0x31, sys: false },
      { type: "char", code: 0x2e },
    ]);
  });
});

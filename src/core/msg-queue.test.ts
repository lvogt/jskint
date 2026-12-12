import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  KHDR_CHAR,
  KHDR_IDLE,
  KHDR_KEY_DOWN,
  KHDR_KEY_UP,
  KHDR_POINTER_MOVE,
  KHDR_TIMER,
} from "./constants.ts";
import { type KMessage, MAXMSGS, MessageQueue } from "./msg-queue.ts";

const msg = (cmd: number, arg1 = 0): KMessage => ({ cmd, arg1, arg2: 0, arg3: 0 });
const push = (q: MessageQueue, m: KMessage): void => {
  q.push(m.cmd, m.arg1, m.arg2, m.arg3);
};
/** Moves the ring's indices to `n` by queueing and delivering n messages. */
const advance = (q: MessageQueue, n: number): void => {
  for (let i = 0; i < n; i++) {
    push(q, msg(KHDR_CHAR));
    q.shift();
  }
};

describe("MessageQueue (AddMsg / SendNextMsg)", () => {
  it("delivers in order and stores cmd as a WORD", () => {
    const q = new MessageQueue();
    q.push(0x1_0000 + KHDR_KEY_DOWN, 1, 2, 3);
    push(q, msg(KHDR_CHAR, 0xffffffff));
    expect(q).toHaveLength(2);
    expect(q.shift()).toEqual({ cmd: KHDR_KEY_DOWN, arg1: 1, arg2: 2, arg3: 3 });
    expect(q.shift()).toEqual(msg(KHDR_CHAR, 0xffffffff));
    expect(q.shift()).toBeNull();
  });

  it("holds MAXMSGS - 1 messages; more are lost", () => {
    const q = new MessageQueue();
    advance(q, 1000); // also across the end of the ring
    for (let i = 0; i < MAXMSGS + 5; i++) push(q, msg(KHDR_CHAR, i));
    expect(q).toHaveLength(MAXMSGS - 1);
    expect(q.toArray().map((m) => m.arg1)).toEqual([...Array(MAXMSGS - 1).keys()]);
  });

  it("clear() empties the queue", () => {
    const q = new MessageQueue();
    push(q, msg(KHDR_CHAR));
    q.clear();
    expect(q).toHaveLength(0);
  });
});

describe("MessageQueue.keyMsg (KeyMsg)", () => {
  it("drops pointer, timer and idle messages and takes the first key message", () => {
    const q = new MessageQueue();
    for (const m of [
      msg(KHDR_TIMER),
      msg(KHDR_CHAR, 1),
      msg(KHDR_POINTER_MOVE),
      msg(KHDR_KEY_UP, 2),
      msg(KHDR_IDLE),
      msg(KHDR_KEY_DOWN, 3),
    ]) {
      push(q, m);
    }
    expect(q.keyMsg()).toEqual({ found: true, message: msg(KHDR_KEY_UP, 2) });
    expect(q.toArray()).toEqual([msg(KHDR_CHAR, 1), msg(KHDR_KEY_DOWN, 3)]);
  });

  it("without a key message: the last message looked at, or null for an empty queue", () => {
    const q = new MessageQueue();
    expect(q.keyMsg()).toEqual({ found: false, message: null });
    push(q, msg(KHDR_TIMER, 7));
    // trashed in the first loop, the second has nothing left to look at
    expect(q.keyMsg()).toEqual({ found: false, message: msg(KHDR_TIMER, 7) });
    push(q, msg(KHDR_CHAR, 1));
    push(q, msg(KHDR_CHAR, 2));
    expect(q.keyMsg()).toEqual({ found: false, message: msg(KHDR_CHAR, 2) });
  });

  it("closes holes across the end of the ring", () => {
    const q = new MessageQueue();
    advance(q, MAXMSGS - 4);
    // indices 1020 ... 1023, 0, 1: the trashed messages straddle the end of the ring
    push(q, msg(KHDR_CHAR, 6));
    push(q, msg(KHDR_TIMER));
    push(q, msg(KHDR_POINTER_MOVE));
    push(q, msg(KHDR_IDLE));
    push(q, msg(KHDR_TIMER));
    push(q, msg(KHDR_KEY_DOWN, 5));
    expect(q.keyMsg()).toEqual({ found: true, message: msg(KHDR_KEY_DOWN, 5) });
    expect(q.toArray()).toEqual([msg(KHDR_CHAR, 6)]);
  });

  it("wraps (with a warning, once) where C's unwrapped index runs off the ring", () => {
    const warnings: string[] = [];
    const q = new MessageQueue((m) => warnings.push(m));
    advance(q, MAXMSGS - 1);
    push(q, msg(KHDR_CHAR)); // index 1023, kept
    push(q, msg(KHDR_KEY_DOWN, 1)); // index 0
    push(q, msg(KHDR_KEY_UP, 2)); // index 1
    expect(q.keyMsg()).toEqual({ found: true, message: msg(KHDR_KEY_DOWN, 1) });
    expect(q.keyMsg()).toEqual({ found: true, message: msg(KHDR_KEY_UP, 2) });
    expect(q.toArray()).toEqual([msg(KHDR_CHAR)]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/KeyMsg/);
  });

  it("warns once when a full queue loses messages", () => {
    const warnings: string[] = [];
    const q = new MessageQueue((m) => warnings.push(m));
    for (let i = 0; i < MAXMSGS + 5; i++) push(q, msg(KHDR_CHAR, i));
    expect(q.length).toBe(MAXMSGS - 1);
    expect(warnings).toHaveLength(1);
    q.shift();
    push(q, msg(KHDR_CHAR)); // fills the ring again: nothing lost
    push(q, msg(KHDR_CHAR)); // lost: a new episode
    expect(warnings).toHaveLength(2);
  });

  it("matches a plain list model", () => {
    const cmds = [KHDR_CHAR, KHDR_KEY_DOWN, KHDR_KEY_UP, KHDR_POINTER_MOVE, KHDR_TIMER, KHDR_IDLE];
    const op = fc.oneof(
      fc.record({ op: fc.constant("push" as const), cmd: fc.constantFrom(...cmds) }),
      fc.record({ op: fc.constant("shift" as const) }),
      fc.record({ op: fc.constant("key" as const) }),
    );
    fc.assert(
      fc.property(fc.nat(MAXMSGS - 1), fc.array(op, { maxLength: 60 }), (start, ops) => {
        const q = new MessageQueue();
        advance(q, start);
        let model: KMessage[] = [];
        let n = 0;
        for (const o of ops) {
          if (o.op === "push") {
            const m = msg(o.cmd, n++);
            push(q, m);
            model.push(m);
          } else if (o.op === "shift") {
            const expected = model.shift() ?? null;
            expect(q.shift()).toEqual(expected);
          } else {
            const trash = [KHDR_POINTER_MOVE, KHDR_TIMER, KHDR_IDLE];
            const kept = model.filter((m) => !trash.includes(m.cmd));
            const i = kept.findIndex((m) => m.cmd === KHDR_KEY_DOWN || m.cmd === KHDR_KEY_UP);
            const r = q.keyMsg();
            expect(r.found).toBe(i >= 0);
            if (i >= 0) {
              expect(r.message).toEqual(kept[i]);
              kept.splice(i, 1);
            } else {
              expect(r.message).toEqual(kept.at(-1) ?? model.at(-1) ?? null);
            }
            model = kept;
          }
          expect(q.toArray()).toEqual(model);
        }
      }),
    );
  });
});

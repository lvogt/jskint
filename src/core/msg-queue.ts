/**
 * KINT's message queue (main.c KINTmsgs, KINTmsgadd, KINTmsgrem): the ring of messages the
 * window procedure queues with AddMsg() and the main loop delivers with SendNextMsg(), and
 * KeyMsg() (SYS_GETSYSTEMDATA 90), which K code uses to look for key presses in it.
 */
import {
  KHDR_IDLE,
  KHDR_KEY_DOWN,
  KHDR_KEY_UP,
  KHDR_POINTER_MOVE,
  KHDR_TIMER,
} from "./constants.ts";

/** A queued message: a KHDR_* vector offset and its three arguments (DWORDs). */
export interface KMessage {
  cmd: number;
  arg1: number;
  arg2: number;
  arg3: number;
}

/** MAXMSGS: ring entries. One stays free, so at most MAXMSGS - 1 messages are queued. */
export const MAXMSGS = 1024;

/**
 * KeyMsg() walked past the end of the ring: its scan index is not wrapped (`++p`), so with a
 * queue that wraps around the end of KINTmsgs and an entry it keeps at index 1023, C reads
 * beyond the buffer until it crashes. Thrown instead (see PORTING.md, "C crashes").
 */
export class QueueFault extends RangeError {
  override name = "QueueFault";
}

/** The result of KeyMsg(). */
export interface KeyMsgResult {
  /** KeyMsg's return value: a KHDR_KEY_DOWN / KHDR_KEY_UP message was found (and removed). */
  found: boolean;
  /**
   * What KeyMsg leaves in its four output DWORDs: the message found, otherwise the last
   * message it looked at (null if it looked at none: C leaves them uninitialised).
   */
  message: KMessage | null;
}

export class MessageQueue {
  /** Four DWORDs per entry: cmd, arg1, arg2, arg3. */
  private readonly msgs = new Uint32Array(MAXMSGS * 4);
  private add = 0;
  private rem = 0;

  /** Number of queued messages. */
  get length(): number {
    return (this.add - this.rem + MAXMSGS) % MAXMSGS;
  }

  /**
   * The queueing part of AddMsg(): stores the message. When the ring is full the message is
   * lost: C writes it into the free entry and steps `KINTmsgadd` back onto that entry.
   */
  push(cmd: number, arg1: number, arg2: number, arg3: number): void {
    const i = this.add * 4;
    this.msgs[i] = cmd & 0xffff; // AddMsg's cmd parameter is a WORD
    this.msgs[i + 1] = arg1;
    this.msgs[i + 2] = arg2;
    this.msgs[i + 3] = arg3;
    if (++this.add >= MAXMSGS) this.add = 0;
    if (this.add === this.rem) {
      if (--this.add < 0) this.add = MAXMSGS - 1;
    }
  }

  /** The dequeueing part of SendNextMsg(): the oldest message, or null if there is none. */
  shift(): KMessage | null {
    if (this.rem === this.add) return null;
    const m = this.entry(this.rem);
    if (++this.rem >= MAXMSGS) this.rem = 0;
    return m;
  }

  /** WM_DESTROY / WM_ENDSESSION: the buffer is freed and both indices reset. */
  clear(): void {
    this.add = this.rem = 0;
  }

  /** The queued messages, oldest first (for tests and diagnostics). */
  toArray(): KMessage[] {
    const out: KMessage[] = [];
    for (let p = this.rem; p !== this.add; p = (p + 1) % MAXMSGS) out.push(this.entry(p));
    return out;
  }

  /**
   * Port of KeyMsg(): removes every queued KHDR_POINTER_MOVE, KHDR_TIMER and KHDR_IDLE
   * message, then removes the first KHDR_KEY_DOWN / KHDR_KEY_UP message and returns it.
   */
  keyMsg(): KeyMsgResult {
    let message: KMessage | null = null;
    // first trash all messages we want trashed
    let p = this.rem;
    while (p !== this.add) {
      message = this.read(p);
      if (
        message.cmd === KHDR_POINTER_MOVE ||
        message.cmd === KHDR_TIMER ||
        message.cmd === KHDR_IDLE
      ) {
        this.remove(p);
      } else p++;
    }
    // now find the first KEY message
    p = this.rem;
    while (p !== this.add) {
      message = this.read(p);
      if (message.cmd === KHDR_KEY_DOWN || message.cmd === KHDR_KEY_UP) {
        this.remove(p);
        return { found: true, message };
      }
      p++;
    }
    return { found: false, message };
  }

  /** An entry KeyMsg's unwrapped index `p` points to. */
  private read(p: number): KMessage {
    if (p >= MAXMSGS) throw new QueueFault("KeyMsg read beyond the message queue (C: crash)");
    return this.entry(p);
  }

  private entry(p: number): KMessage {
    const i = p * 4;
    return {
      cmd: this.msgs[i] ?? 0,
      arg1: this.msgs[i + 1] ?? 0,
      arg2: this.msgs[i + 2] ?? 0,
      arg3: this.msgs[i + 3] ?? 0,
    };
  }

  /** KeyMsg's "trash this message, close the hole". */
  private remove(p: number): void {
    let d = p;
    let s = p + 1;
    if (s >= MAXMSGS) s = 0;
    while (s !== this.add) {
      this.msgs.copyWithin(d * 4, s * 4, s * 4 + 4);
      if (++d >= MAXMSGS) d = 0;
      if (++s >= MAXMSGS) s = 0;
    }
    if (this.add === 0) this.add = MAXMSGS - 1;
    else --this.add;
  }
}

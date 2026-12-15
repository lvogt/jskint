// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

import type { AddressSpace } from "../address-space.ts";
import { REG_3, REG_39 } from "../constants.ts";
import type { KE } from "../ke.ts";
import { mainOps } from "./ops/index.ts";
import type { OpHandler } from "./ops/table.ts";

const nop: OpHandler = () => undefined;
/** mainOps with no-ops for missing entries (missing C cases do nothing). */
const dispatch: readonly OpHandler[] = Array.from({ length: 256 }, (_, i) => mainOps[i] ?? nop);

/** Handles a SysFunc pseudo-opcode (0xFA). `fn` is the sub-function number (SYS_*). */
export type SysFuncHandler = (cpu: KCPU, ke: KE, fn: number) => void;

/**
 * The K CPU: 256 bytes of registers, the `result` flags and the ExecKE interpreter loop.
 * A port of ExecKE() from the KINT 5.0 pmach.c; opcode handlers live in ./ops.
 *
 * Pointers are absolute addresses in `space` (see AddressSpace); `kode` is the base address of
 * the running .KE block (C: pKode) and `pc` is an absolute address (C: PC).
 */
export class KCPU {
  readonly regBytes = new Uint8Array(256);
  readonly regs = new DataView(this.regBytes.buffer);
  /** CPU flags: MSbit, EQ (zero), LSbit. See the note above ExecKE() in pmach.c. */
  result = 0;
  signedMath = 0;
  /**
   * C's `killpgm`. Bit 0: the main .KE executed TERM (set by the TERM opcode). Bit 1: the
   * program is being killed (set by keMsg, which then throws ProgramExit); from then on keMsg
   * drops every message but KHDR_SHUT_DOWN. See ke-msg.ts.
   */
  killPgm = 0;

  pc = 0;
  kode = 0;
  /** The .KE currently executing. */
  ke: KE | undefined;
  /** The main .KE; only it can TERM the program. */
  mainKE: KE | undefined;
  sysFunc: SysFuncHandler = () => undefined;

  /** Set by HALT/TERM. */
  halted = false;
  /** Set by a SysFunc handler to leave exec() after the current instruction (resume via R3). */
  suspended = false;
  stepLimitHit = false;
  steps = 0;

  readonly space: AddressSpace;
  /** Number of exec() calls in progress (nested via SysFunc handlers). */
  private depth = 0;

  constructor(space: AddressSpace) {
    this.space = space;
  }

  /**
   * Runs `ke` from PC = R3 until HALT/TERM, a suspension request or `maxSteps` instructions.
   * Returns R39 as WORD (the event's return value).
   *
   * Nested calls (a SysFunc handler running another .KE, as SYS_MSGKE does through
   * KEmsg -> ExecKE) behave like C, where `pKE` and `pKode` are local to ExecKE but the PC
   * is a global: when the inner run returns, `ke`, `kode` and the run state (`halted`,
   * `suspended`, `stepLimitHit`, `steps`) are the caller's again, while `pc` stays where
   * the inner .KE stopped. The caller then executes the inner .KE's final instruction
   * (HALT, or TERM) itself, so its event ends right after the SysFunc. A nested run cannot
   * be suspended (see `canSuspend`); a step limit inside it cannot be resumed: the outer run
   * continues regardless.
   */
  exec(ke: KE, maxSteps = Number.POSITIVE_INFINITY): number {
    const { ke: outerKE, kode, halted, suspended, stepLimitHit, steps } = this;
    const nested = this.depth > 0;
    this.depth++;
    try {
      return this.loop(ke, maxSteps);
    } finally {
      this.depth--;
      if (nested) {
        this.ke = outerKE;
        this.kode = kode;
        this.halted = halted;
        this.suspended = suspended;
        this.stepLimitHit = stepLimitHit;
        this.steps = steps;
      }
    }
  }

  private loop(ke: KE, maxSteps: number): number {
    this.ke = ke;
    this.kode = ke.base;
    this.pc = this.k(this.getRegU32(REG_3));
    this.resetRunState();

    const space = this.space;
    const regs = this.regs;
    // Instruction fetch straight from the .KE block (the PC is nearly always inside it).
    const code = ke.mem.view;
    const codeLimit = ke.mem.size - 2;
    for (;;) {
      if (this.steps >= maxSteps) {
        this.stepLimitHit = true;
        break;
      }
      this.steps++;
      const o = this.pc - this.kode;
      const opcode = o >>> 0 <= codeLimit ? code.getUint16(o, true) : space.getU16(this.pc);
      this.pc += 2;
      // `?? nop` never applies (256 entries); it only satisfies noUncheckedIndexedAccess.
      (dispatch[opcode >>> 8] ?? nop)(this, opcode);
      if (this.halted) break;
      // C stores the PC in R3 after every instruction (instructions can read R3).
      regs.setUint32(REG_3, this.pc - this.kode, true);
      if (this.suspended) break;
    }
    return this.getRegU16(REG_39);
  }

  private resetRunState(): void {
    this.halted = false;
    this.suspended = false;
    this.stepLimitHit = false;
    this.steps = 0;
  }

  /** Calls the SysFunc handler for the running .KE (opcode 0xFA). */
  callSysFunc(fn: number): void {
    if (!this.ke) throw new Error("SysFunc outside of exec()");
    this.sysFunc(this, this.ke, fn);
  }

  /** C: `pKE == &mainKE` (only the main .KE may TERM the program). */
  isMainKE(): boolean {
    return this.ke !== undefined && this.ke === this.mainKE;
  }

  /**
   * Whether `suspend()` is possible: not inside a nested run (a SysFunc handler running
   * another .KE), whose state the outer run cannot resume. SysFuncs that wait in C (KSleep,
   * FlushScreen) just go on there, as C does after its blocking wait.
   */
  get canSuspend(): boolean {
    return this.depth <= 1;
  }

  /** Requests to leave exec() after the current instruction; R3 then holds the resume PC. */
  suspend(): void {
    if (!this.canSuspend) throw new Error("A nested exec() cannot be suspended");
    this.suspended = true;
  }

  /** Absolute address of `pKode + offset` (32-bit wrap-around). */
  k(offset: number): number {
    return (this.kode + offset) >>> 0;
  }

  // Register accessors (GETREG / SETREG macros). Setters return the stored value, like the
  // C assignment expression; they truncate to the register size (DataView stores modulo 2^n).

  getRegU8(offset: number): number {
    return this.regs.getUint8(offset);
  }

  getReg8(offset: number): number {
    return this.regs.getInt8(offset);
  }

  getRegU16(offset: number): number {
    return this.regs.getUint16(offset, true);
  }

  getReg16(offset: number): number {
    return this.regs.getInt16(offset, true);
  }

  getRegU32(offset: number): number {
    return this.regs.getUint32(offset, true);
  }

  getReg32(offset: number): number {
    return this.regs.getInt32(offset, true);
  }

  getRegU64(offset: number): bigint {
    return this.regs.getBigUint64(offset, true);
  }

  setRegU8(offset: number, value: number): number {
    this.regs.setUint8(offset, value);
    return value & 0xff;
  }

  setRegU16(offset: number, value: number): number {
    this.regs.setUint16(offset, value, true);
    return value & 0xffff;
  }

  setRegU32(offset: number, value: number): number {
    this.regs.setUint32(offset, value, true);
    return value >>> 0;
  }

  setRegU64(offset: number, value: bigint): bigint {
    const v = BigInt.asUintN(64, value);
    this.regs.setBigUint64(offset, v, true);
    return v;
  }
}

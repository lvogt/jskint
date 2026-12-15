// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * Sending messages (events) to a .KE: KEmsg() and SendMsgKE() of KINT 5.0's pmach.c. The main
 * loop sends every event to the main .KE with `keMsg`; SYS_LOADKE / UNLOADKE / MSGKE send them
 * between .KEs with `sendMsgKE` (a nested `cpu.exec`, see KCPU.exec for C's global-PC quirk).
 */
import {
  KHDR_SHUT_DOWN,
  REG_0,
  REG_3,
  REG_4,
  REG_5,
  REG_6,
  REG_7,
  REG_8,
  REG_11,
  REG_13,
  REG_14,
  REG_15,
  REG_32,
} from "./constants.ts";
import type { KCPU } from "./cpu/cpu.ts";
import type { KE } from "./ke.ts";

/**
 * The main .KE executed TERM: C's KillProgram() (DestroyWindow, then exit(0)) runs inside
 * KEmsg, so nothing after that message runs, however deeply it was nested. `keMsg` throws
 * this after setting bit 1 of `cpu.killPgm`; whoever catches it at the top (the main loop)
 * does what WM_DESTROY does: stop the music and the timer, flush the queued messages (keMsg
 * now drops them), send KHDR_SHUT_DOWN to the main .KE (the only message still delivered)
 * and end the program.
 */
export class ProgramExit extends Error {
  override name = "ProgramExit";

  constructor() {
    super("The program ended (TERM)");
  }
}

/**
 * Port of KEmsg(pKE, cmd, arg1, arg2, arg3): runs the .KE's handler for message `cmd` (a
 * KHDR_* vector offset) with the arguments in R15, R14, R13 and returns its R39 (WORD).
 * After a TERM of the main .KE every message but KHDR_SHUT_DOWN is dropped (returns 0).
 *
 * Returns null if the .KE suspended (`cpu.suspend()`, e.g. SYS_SLEEP): the registers still
 * hold its state, nothing else may run on the CPU meanwhile, and `resumeKeMsg` continues
 * it. Only a top-level run can suspend; a nested one (inside a SysFunc) just stops.
 */
export function keMsg(
  cpu: KCPU,
  ke: KE,
  cmd: number,
  arg1: number,
  arg2: number,
  arg3: number,
): number | null {
  if ((cpu.killPgm & 2) !== 0 && cmd !== KHDR_SHUT_DOWN) return 0;
  cpu.setRegU32(REG_0, ke.base); // code block base register
  cpu.setRegU32(REG_3, cpu.space.getU32(ke.base + cmd)); // PC: the message's vector
  cpu.setRegU32(REG_4, ke.reg4);
  cpu.setRegU32(REG_5, ke.reg5);
  cpu.setRegU16(REG_32, cmd);
  cpu.setRegU32(REG_15, arg1);
  cpu.setRegU32(REG_14, arg2);
  cpu.setRegU32(REG_13, arg3);
  return run(cpu, ke);
}

/** Continues a message `keMsg` returned null for (PC in R3); same results as `keMsg`. */
export function resumeKeMsg(cpu: KCPU, ke: KE): number | null {
  return run(cpu, ke);
}

function run(cpu: KCPU, ke: KE): number | null {
  const ret = cpu.exec(ke);
  if (cpu.suspended) return null;
  ke.reg4 = cpu.getRegU32(REG_4);
  ke.reg5 = cpu.getRegU32(REG_5);
  // C: "if Kode did a TERM, kill the program, but ONLY do it ONCE!"
  if (cpu.killPgm === 1) {
    cpu.killPgm |= 2;
    throw new ProgramExit();
  }
  return ret;
}

/**
 * Port of SendMsgKE(pKEtarget, pKEcaller, cmd, arg1, arg2, arg3): R11 = the caller's handle
 * (C: its KE pointer), runs the target's handler, then restores the caller's R0 and R3-R8.
 * Other registers are left as the target left them.
 */
export function sendMsgKE(
  cpu: KCPU,
  target: KE,
  caller: KE,
  callerHandle: number,
  cmd: number,
  arg1: number,
  arg2: number,
  arg3: number,
): void {
  const r3 = cpu.getRegU32(REG_3);
  const r4 = cpu.getRegU32(REG_4);
  const r5 = cpu.getRegU32(REG_5);
  const r6 = cpu.getRegU32(REG_6);
  const r7 = cpu.getRegU32(REG_7);
  const r8 = cpu.getRegU32(REG_8);
  cpu.setRegU32(REG_11, callerHandle);
  keMsg(cpu, target, cmd, arg1, arg2, arg3);
  cpu.setRegU32(REG_0, caller.base);
  cpu.setRegU32(REG_3, r3);
  cpu.setRegU32(REG_4, r4);
  cpu.setRegU32(REG_5, r5);
  cpu.setRegU32(REG_6, r6);
  cpu.setRegU32(REG_7, r7);
  cpu.setRegU32(REG_8, r8);
}

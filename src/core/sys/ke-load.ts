// Translated from KINT 5.0, © 2002–2025 Everett Kaser
// JSKINT is not from Everett Kaser nor his work (see NOTICE.md).

/**
 * SysFunc() .KE functions (pmach.c, KINT 2.0): SYS_LOADKE, SYS_UNLOADKE, SYS_MSGKE. A .KE can
 * load further .KE files and exchange messages with them (none of the known games ships a
 * second .KE). In C a .KE handle is a pointer to its KE struct; here it is a non-zero DWORD
 * from this group's table, which also gives the main .KE a handle (C passes `&mainKE` as
 * arg1 of KHDR_BEGIN_STARTUP and KHDR_SHUT_DOWN, and as R11 when the main .KE sends).
 *
 * Messages run nested (sendMsgKE → keMsg → cpu.exec), with C's global-PC quirk: after
 * SYS_LOADKE / UNLOADKE / MSGKE the sender's own handler executes the target's final HALT
 * and ends (see KCPU.exec). An unloaded .KE therefore stays mapped until the PC has left it.
 *
 * Deliberate differences (C crashes or corrupts memory there):
 * - A name GetFileName rejects (absolute, "..", "//", ":") throws KELoadError: C passes the
 *   NULL name on to Kopen.
 * - UNLOADKE / MSGKE with a handle this group never handed out (or already unloaded) throw
 *   HandleFault. UNLOADKE of the main .KE (not malloc'd) or of a .KE that is executing (the
 *   caller or one that is waiting for a nested message) throws HandleFault before sending
 *   anything: C frees code that then continues to run.
 * - Load failures show C's messages through `host.systemMessage`, except where C shows none
 *   (a file shorter than its header says).
 */
import type { AddressSpace } from "../address-space.ts";
import {
  DIR_GAME,
  KHDR_BEGIN_STARTUP,
  KHDR_SHUT_DOWN,
  O_RDBIN,
  REG_12,
  REG_13,
  REG_14,
  REG_15,
  REG_32,
  REG_95,
  SEEK_END,
  SEEK_SET,
  SYS_LOADKE,
  SYS_MSGKE,
  SYS_UNLOADKE,
} from "../constants.ts";
import { type KE, KELoadError, loadKE } from "../ke.ts";
import { sendMsgKE } from "../ke-msg.ts";
import { getFileName, type KFiles } from "../vfs/kfiles.ts";
import { HandleFault, memblkPtr } from "./args.ts";
import type { SysGroup } from "./env.ts";
import type { Host } from "./host.ts";

/** Size of the .KE header LoadKEFile reads first. */
const KE_HEADER = 20;

/**
 * LoadKEFile(name, pKE) (pmach.c): reads the .KE from the game folder and maps it into
 * `space`; null where C returns FALSE (after its SystemMessage, if it shows one). Used for the
 * main .KE at start-up and by SYS_LOADKE.
 */
export function loadKEFile(
  files: KFiles,
  space: AddressSpace,
  host: Pick<Host, "systemMessage">,
  name: string,
): KE | null {
  const fd = files.open(name, O_RDBIN, DIR_GAME);
  if (fd === -1) {
    host.systemMessage(".KE file not found");
    return null;
  }
  const size = files.seek(fd, 0, SEEK_END);
  files.seek(fd, 0, SEEK_SET);
  const data = new Uint8Array(Math.max(0, size));
  const read = files.read(fd, data);
  files.close(fd);
  let ke: KE;
  try {
    ke = loadKE(data.subarray(0, Math.max(0, read)), name);
  } catch (error) {
    if (!(error instanceof KELoadError)) throw error;
    // C reads the rest of a short file without a message
    if (read >= KE_HEADER && error.message === "Error reading .KE file") return null;
    host.systemMessage(error.message);
    return null;
  }
  try {
    ke.base = space.map(ke.mem);
  } catch {
    host.systemMessage("Error allocating .KE memory");
    return null;
  }
  return ke;
}

export const keSysFuncs: SysGroup = (env) => {
  const { cpu, files, host } = env;
  const space = cpu.space;
  const handles = new Map<number, KE>();
  const handleOf = new Map<KE, number>();
  let nextHandle = 1;
  /** .KEs waiting for a nested message to return (they are executing). */
  const running: KE[] = [];
  /**
   * Unloaded .KEs still mapped. C frees the code in SYS_UNLOADKE, yet (global PC) the caller
   * then executes the unloaded .KE's final HALT from the freed block; so it is unmapped only
   * once the PC has left it, at the next SysFunc of this group.
   */
  const retired: KE[] = [];

  const unmapRetired = () => {
    for (let i = retired.length - 1; i >= 0; i--) {
      const ke = retired[i];
      if (ke && (cpu.pc - ke.base) >>> 0 >= ke.mem.size) {
        space.unmap(ke.base);
        ke.base = 0;
        retired.splice(i, 1);
      }
    }
  };

  const handle = (ke: KE): number => {
    let h = handleOf.get(ke);
    if (h === undefined) {
      h = nextHandle++;
      handles.set(h, ke);
      handleOf.set(ke, h);
    }
    return h;
  };

  const mainHandle = (): number => (cpu.mainKE ? handle(cpu.mainKE) : 0);

  const send = (target: KE, caller: KE, cmd: number, a1: number, a2: number, a3: number) => {
    running.push(caller);
    try {
      sendMsgKE(cpu, target, caller, handle(caller), cmd, a1, a2, a3);
    } finally {
      running.pop();
    }
  };

  const target = (): KE => {
    const ke = handles.get(cpu.getRegU32(REG_12));
    if (!ke) throw new HandleFault(`Not a .KE handle: 0x${cpu.getRegU32(REG_12).toString(16)}`);
    return ke;
  };

  return {
    [SYS_LOADKE]: (ke) => {
      unmapRetired();
      const name = getFileName(space.getCString(memblkPtr(cpu, REG_95, REG_15)));
      if (name === null) throw new KELoadError("Invalid .KE file name (C: NULL name)");
      const loaded = loadKEFile(files, space, host, `${name}.ke`);
      if (!loaded) {
        cpu.setRegU32(REG_12, 0);
        return;
      }
      const h = handle(loaded);
      cpu.setRegU32(REG_12, h);
      send(loaded, ke, KHDR_BEGIN_STARTUP, mainHandle(), 0, 0);
      cpu.setRegU32(REG_12, h);
    },

    [SYS_UNLOADKE]: (ke) => {
      unmapRetired();
      const unload = target();
      if (unload === cpu.mainKE || unload === ke || running.includes(unload)) {
        throw new HandleFault(`Cannot unload a running .KE (${unload.name})`);
      }
      send(unload, ke, KHDR_SHUT_DOWN, mainHandle(), 0, 0);
      handles.delete(handleOf.get(unload) ?? 0);
      handleOf.delete(unload);
      retired.push(unload);
    },

    [SYS_MSGKE]: (ke) => {
      unmapRetired();
      const to = target();
      const signedMath = cpu.signedMath;
      send(
        to,
        ke,
        cpu.getRegU16(REG_32),
        cpu.getRegU32(REG_15),
        cpu.getRegU32(REG_14),
        cpu.getRegU32(REG_13),
      );
      cpu.signedMath = signedMath;
    },
  };
};

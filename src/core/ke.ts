import {
  INTERP_MAJOR_REV,
  INTERP_MINOR_REV,
  KHDR_CODE_SIZE,
  KHDR_MAJOR_INTERP_REV,
  KHDR_MINOR_INTERP_REV,
  KHDR_STACK_SIZE,
  KHDR_ZERODATA_SIZE,
} from "./constants.ts";
import { KMemory } from "./memory.ts";

const HEADER_SIZE = 20;
const MAGIC = "KASMB\0";

export class KELoadError extends Error {
  override name = "KELoadError";
}

/** A loaded .KE program: one memory block holding code, initialized data, zero data and stack. */
export class KE {
  readonly name: string;
  readonly mem: KMemory;
  /** Minimum interpreter revision the .KE requires (from its header). */
  readonly reqMajor: number;
  readonly reqMinor: number;
  /** Size of code + initialized data (bytes stored in the file). */
  readonly codeSize: number;
  /** Offset in `mem` of the base of the K stack. */
  readonly stackBase: number;
  /** Saved SB (R4) / SP (R5) of this .KE between messages. */
  reg4: number;
  reg5: number;
  keNum = 0;
  /** Address the block is mapped at in the CPU's AddressSpace (0 = not mapped). */
  base = 0;

  constructor(init: {
    name: string;
    mem: KMemory;
    reqMajor: number;
    reqMinor: number;
    codeSize: number;
    stackBase: number;
  }) {
    this.name = init.name;
    this.mem = init.mem;
    this.reqMajor = init.reqMajor;
    this.reqMinor = init.reqMinor;
    this.codeSize = init.codeSize;
    this.stackBase = init.stackBase;
    this.reg4 = init.stackBase;
    this.reg5 = init.stackBase;
  }
}

/** True if a .KE requiring `major.minor` cannot run on this interpreter (same rule as KINT 5.0). */
export function requiresNewerInterpreter(major: number, minor: number): boolean {
  return (
    (major & 0x80) !== 0 ||
    major > INTERP_MAJOR_REV ||
    (major === INTERP_MAJOR_REV && minor > INTERP_MINOR_REV)
  );
}

/** Parses a .KE file image (port of LoadKEFile). Throws KELoadError on invalid input. */
export function loadKE(file: Uint8Array, name: string): KE {
  if (file.length < HEADER_SIZE) {
    throw new KELoadError("Error reading .KE file");
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (file[i] !== MAGIC.charCodeAt(i)) {
      throw new KELoadError("Not a .KE file");
    }
  }
  const header = new DataView(file.buffer, file.byteOffset, HEADER_SIZE);
  const reqMajor = header.getUint8(KHDR_MAJOR_INTERP_REV);
  const reqMinor = header.getUint8(KHDR_MINOR_INTERP_REV);
  if (requiresNewerInterpreter(reqMajor, reqMinor)) {
    throw new KELoadError("This .KE file requires a newer KINT");
  }

  const codeSize = header.getUint32(KHDR_CODE_SIZE, true);
  const zeroSize = header.getUint32(KHDR_ZERODATA_SIZE, true);
  const stackSize = header.getUint32(KHDR_STACK_SIZE, true);
  if (codeSize < HEADER_SIZE || file.length < codeSize) {
    throw new KELoadError("Error reading .KE file");
  }

  // Zero data and stack are zero-initialized by the Uint8Array.
  const mem = new KMemory(codeSize + zeroSize + stackSize);
  mem.bytes.set(file.subarray(0, codeSize));

  return new KE({ name, mem, reqMajor, reqMinor, codeSize, stackBase: codeSize + zeroSize });
}

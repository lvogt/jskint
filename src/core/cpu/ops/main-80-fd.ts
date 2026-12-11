// Main opcodes 0x80-0xFD (including SysFunc 0xFA, 0xFB jumps, JSI, RET). Literal port of the corresponding ExecKE() cases (KINT 5.0).
import type { OpMap } from "./table.ts";

export const main80toFd: OpMap = {};

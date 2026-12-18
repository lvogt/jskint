import { fe00to7f } from "./fe-00-7f.ts";
import { fe80toFf } from "./fe-80-ff.ts";
import { ff00toFf } from "./ff.ts";
import { main00to3f } from "./main-00-3f.ts";
import { main40to7f } from "./main-40-7f.ts";
import { main80toFd } from "./main-80-fd.ts";
import { buildTable, unsupported } from "./table.ts";

/** Sub-opcode table of 0xFE (misc), indexed by the low byte of the instruction word. */
export const feOps = buildTable("0xFE", [fe00to7f, fe80toFf]);

/** Sub-opcode table of 0xFF (mostly QWORD ops), indexed by the low byte of the instruction word. */
export const ffOps = buildTable("0xFF", [ff00toFf]);

/** Main opcode table, indexed by the high byte of the instruction word. */
export const mainOps = buildTable("main", [
  main00to3f,
  main40to7f,
  main80toFd,
  {
    0xfe: (cpu, opcode) => {
      (feOps[opcode & 0xff] ?? unsupported)(cpu, opcode);
    },
    0xff: (cpu, opcode) => {
      (ffOps[opcode & 0xff] ?? unsupported)(cpu, opcode);
    },
  },
]);

import type { KCPU } from "../cpu.ts";

/** Executes one opcode. `opcode` is the full instruction word (op in high byte, dr in low byte). */
export type OpHandler = (cpu: KCPU, opcode: number) => void;

/** Handlers keyed by (sub-)opcode, as written in one ops file. */
export type OpMap = Readonly<Partial<Record<number, OpHandler>>>;

/** Dense dispatch table with 256 entries. A missing entry is a no-op, like a missing C case. */
export type OpTable = readonly (OpHandler | undefined)[];

export function buildTable(name: string, maps: readonly OpMap[]): (OpHandler | undefined)[] {
  const table = new Array<OpHandler | undefined>(256).fill(undefined);
  for (const map of maps) {
    for (const [key, handler] of Object.entries(map)) {
      const code = Number(key);
      if (table[code]) {
        throw new Error(`${name}: duplicate handler for 0x${code.toString(16)}`);
      }
      table[code] = handler;
    }
  }
  return table;
}

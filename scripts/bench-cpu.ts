// CPU throughput benchmark in Node (see scripts/bench/loops.ts; bench.html runs it in browsers).
//
//   node scripts/bench-cpu.ts [seconds-per-loop]
import { benchAll } from "./bench/loops.ts";

const seconds = Number(process.argv[2] ?? 1);
benchAll(seconds, (name, mips) => {
  console.log(`${name.padEnd(12)} ${mips.toFixed(1).padStart(7)} MIPS`);
});

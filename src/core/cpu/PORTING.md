# Porting ExecKE() to TypeScript

The K CPU is a **literal** port of `ExecKE()` from the KINT 5.0 `pmach.c`. The source of truth
is the original C, extracted locally by `pnpm build:reference` to
`reference/build/execke.c` (not in git; KINT license). Every case label is fuzzed against the
original compiled to WebAssembly (`test/cpu/opcodes.test.ts`), so "looks equivalent" is not
enough: the TS must produce bit-identical registers, flags and memory.

## Layout

| File                | C source                                       |
| ------------------- | ---------------------------------------------- |
| `ops/main-00-3f.ts` | main `switch` cases `0x00`-`0x3F`              |
| `ops/main-40-7f.ts` | main cases `0x40`-`0x7F`                       |
| `ops/main-80-fd.ts` | main cases `0x80`-`0xFD` (SysFunc, jumps, RET) |
| `ops/fe-00-7f.ts`   | `case 0xFE` sub-switch, cases `0x00`-`0x7F`    |
| `ops/fe-80-ff.ts`   | `case 0xFE` sub-switch, cases `0x80`-`0xFF`    |
| `ops/ff.ts`         | `case 0xFF` sub-switch (mostly QWORD ops)      |
| `ops/shared.ts`     | tails shared between files (`ijmp`, `kjmp`)    |
| `kfloat.ts`         | `float.c` (`KFadd` ... `KFsqr`)                |

Each ops file exports an `OpMap` (`{ [code]: (cpu, opcode) => void }`). Every C case label
needs an entry, including empty ones (`nop`), so the completeness test can track the port.

## Translation rules

**Order.** Keep the order of memory/register reads and writes and of PC increments exactly as
in C. Operands can overlap the memory an instruction writes, and the fuzzer finds every
reordering.

**PC and pointers.** `cpu.pc` is an absolute byte address and `cpu.kode` the address of the
`.KE` block (C `pKode`). C `PC` is a `WORD *`:

| C                               | TS                            |
| ------------------------------- | ----------------------------- |
| `PC++` / `++PC`                 | `cpu.pc += 2`                 |
| `PC += 2`                       | `cpu.pc += 4`                 |
| `PC -= 2` / `--PC`              | `cpu.pc -= 4` / `cpu.pc -= 2` |
| `PC = (WORD *)(pKode + x)`      | `cpu.pc = cpu.k(x)`           |
| `(BYTE *)PC - pKode`            | `cpu.pc - cpu.kode`           |
| `pKode + x`                     | `cpu.k(x)`                    |
| `GETREGD(REG_1) + x` (absolute) | `cpu.getRegU32(REG_1) + x`    |

`AddressSpace` accessors apply `>>> 0` themselves, so passing a sum of a few DWORDs is fine.
Pointer variables (`pMem`) are plain numbers; wrap with `>>> 0` when keeping them around.

**Memory and registers.**
`GETMEMB/W/D/Q(a)` → `cpu.space.getU8/getU16/getU32/getU64(a)`, `SETMEM*` → `setU8/…/setU64`.
`GETREGB/W/D/Q(o)` → `cpu.getRegU8/U16/U32/U64(o)`; the signed getters `getReg8/16/32` match
`(char)`, `(short)`, `(long)` casts. `SETREG*` → `cpu.setRegU8/U16/U32/U64`, which truncate and
**return the stored unsigned value**, like the C assignment expression. QWORDs are `bigint`.

**C variables.** `dr`, `w`, `w2` are `WORD`, `b` is `BYTE`, `dw`, `dw2`, `result` are
`DWORD`: truncate on assignment (`& 0xff`, `& 0xffff`, `>>> 0`). `cpu.result` must always be
an unsigned 32-bit number.

**Integer arithmetic.**

- Sums/differences: compute in JS numbers, then `>>> 0` (or let a setter truncate).
- DWORD × DWORD: `Math.imul(a, b) >>> 0`. Byte/word products fit in a double.
- Division: `idiv(a, b)` / `imod(a, b)` from `fault.ts` (`Math.trunc(a / b)` is exact for
  32-bit operands, `%` has C semantics). Division by zero and signed 32-bit `INT_MIN / -1`
  raise #DE on x86 and crash the original; they throw `DivideFault` (QWORD: only division
  by zero; the original's 64-bit division routine wraps INT64_MIN / -1).
- Shifts: `(x << n) >>> 0`, unsigned `x >>> n`, signed `(x | 0) >> n`. JS masks shift counts
  with 31 like x86.
- Casts: `(char)x` → `sx8(x)`, `(short)x` → `sx16(x)`, `(long)x` → `x | 0`, back to `DWORD`
  → `>>> 0`. Helpers are in `bits.ts`.
- 64-bit: `BigInt.asUintN(64, …)` / `BigInt.asIntN(64, …)` for `(long long)`.

**Floating point.** `*(float *)&dw` → `u32ToF32(dw)`, `*(DWORD *)&f` → `f32ToU32(f)`, doubles
via `u64ToF64` / `f64ToU64`. Single-precision arithmetic: `Math.fround(a + b)` etc. Float→int
casts: `truncToI32Bits` / `truncToI64Bits` (x86 semantics; the reference traps instead, so
these edge cases are discarded). Sign flips of a value held as bits: XOR the sign bit (JS
negation of a NaN need not preserve the payload). `KFadd` … → `kfAdd` … in `kfloat.ts`, on
bit patterns.

**NaN results are an assumption.** Native float/double ops (`f32Arith` / `f64Arith` in
`bits.ts`) follow x86 SSE rules: a NaN operand comes back quieted, the first one if both are
NaN, and invalid operations give the negative default NaN. The original's compiler may have
used x87 instead, which can pick another NaN payload or sign; the wasm reference can't tell
(it swaps commutative operands, so NaN results are compared only as "some NaN"). Not
verified against the Windows build; it only matters for programs that inspect NaN bits.

**Control flow.** `goto` targets inside one file become local helper functions; `ijmp`/`kjmp`
are in `ops/shared.ts`. Fall-through between cases: share the code via a helper. Nested
`switch` statements stay inside the handler (no `default` means "do nothing"). HALT/TERM set
`cpu.halted = true`; `pKE == &mainKE` is `cpu.isMainKE()`; `SysFunc(pKE, n)` is
`cpu.callSysFunc(n)`. `#ifdef GEEK_TRACE*` / `CHECKWORDALIGN` blocks are dead code: skip them.

## Performance shortcuts

Handlers may deviate from a literal translation for speed when the result is provably the
same bytes, and the differential tests still compare against the C reference:

- **Instruction fetch:** `KCPU.loop` reads opcodes straight from the running .KE's
  `ke.mem.view` (captured when the loop starts) while `pc - kode` lies inside it, and only
  otherwise from `AddressSpace`. That is the same byte only while (1) `ke.mem` stays mapped at
  `ke.base` for the whole run, (2) `cpu.kode === ke.base` (nested `exec()` restores it) and (3)
  the block is never replaced or resized while it runs. Syscalls that load, unload or remap
  .KE blocks (step 7) must keep this: unloading the running .KE (a use-after-free in C) has to
  be refused or deferred, never done by unmapping under the loop.
- **Memory:** go through `AddressSpace` (it caches the recently used block). For bulk
  operations, `space.locate(addr, len)` resolves the block once; fall back to the checked
  single accesses when it returns -1, so faults happen where C's accesses would.
- **Float/double stacks:** shifted slot by slot through the block's DataView in C order (not
  `copyWithin`: slower for such small ranges).
- **Float arithmetic:** `f32Arith` / `f64Arith` take an operation constant (`F_ADD` …), no
  callbacks. Double-stack ops read numbers directly and only use BigInt for NaN operands.
- **Soft float (`kfloat.ts`):** native `Math.fround` fast paths where they equal float.c
  (normal operands and result; see the comment there), literal port (`kf*Literal`) otherwise.
  `src/core/cpu/kfloat.test.ts` compares both on millions of operand pairs.

Measure with `pnpm bench` (Node) and **in browsers** (`pnpm dev`, open `/bench.html`): the
product runs in browser engines, and results differ between them (typed-array registers were
slower than DataView in Chromium, for example). Keep a change only if it helps there.

## Testing

```sh
pnpm vitest run test/cpu -t "main 0x4"          # one group of opcodes
FUZZ_RUNS=2000 pnpm vitest run test/cpu -t "0xFE 0x8"   # more cases
FUZZ_STATS=1 pnpm vitest run test/cpu --silent=false -t "0xFF 0x"   # compared vs. discarded
FUZZ_SEED=1234 …                                 # reproduce a reported failure
```

Note: a bare `-t "0xFF"` matches nothing (the CLI parses it as the number 255); add a
suffix such as `-t "0xFF 0x"`.

Cases where either side faults are discarded (the reference is not even run when the JS side
faults). On the JS side only `MemoryFault`, `DivideFault` and DataView/register-block range
errors count as faults; any other error fails the test. Fault behaviour itself (same fault,
nothing written before it) is therefore covered by unit tests, not by the fuzzing. Batches of `FUZZ_RUNS` cases are repeated until at least 10% of `FUZZ_RUNS` cases were
compared (at most 20 batches); a test fails if no case at all could be compared. A mismatch
prints the instruction, operands, PC, initial flags and every differing register byte, flag
and memory byte.

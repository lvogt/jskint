# JSKINT

A browser port of Everett Kaser's **KINT** interpreter (the virtual machine running his
puzzle games), targeting KINT **5.0** behaviour.

> **Personal use only.** KINT is © Everett Kaser and released for personal, non-commercial
> use; resulting executables and modified distribution files may not be redistributed.
> Keep this repository private. Do not commit KINT sources, builds of them, or game files.

## Setup

Requires Node 26 (`nvm use`) and pnpm.

```sh
pnpm install
pnpm dev          # Vite dev server
pnpm check        # typecheck + lint + format check + tests
```

## Layout

- `src/core/` – platform-free interpreter (CPU, memory, .KE loader, …). Type-checked
  without DOM/Node types (`tsconfig.core.json`).
- `src/platform/browser/` – canvas, input, audio, main loop.
- `reference/` – harness for building the original C CPU as WebAssembly (sources not included).
- `games/` – local game files (gitignored).

## Reference CPU (differential tests)

The CPU is tested against the original C `ExecKE` compiled to WebAssembly. Build it
locally from the original KINT 5.0 source archive (needs `clang` and `wasm-ld`):

```sh
pnpm build:reference ~/mskint50.zip
```

The output lands in `reference/build/` (gitignored). Tests that need it are skipped when
it is missing.

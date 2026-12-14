import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Fills in the service worker's precache list and version (src/sw/sw.ts): every file of
 * the build and of public/, and a hash of them all, so each build gets a new worker.
 */
function serviceWorker(): Plugin {
  return {
    name: "jskint-service-worker",
    apply: "build",
    enforce: "post",
    generateBundle(_, bundle) {
      const worker = bundle["sw.js"];
      if (worker?.type !== "chunk") {
        this.error("sw.js is missing from the build");
      }
      const hash = createHash("sha256");
      const files = ["./"]; // index.html, as served
      for (const [name, file] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        if (name === "sw.js" || name.endsWith(".map")) continue;
        if (name !== "index.html") files.push(name);
        hash.update(name).update(file.type === "chunk" ? file.code : file.source);
      }
      for (const name of readdirSync("public").sort()) {
        files.push(name);
        hash.update(name).update(readFileSync(`public/${name}`));
      }
      worker.code = worker.code
        .replaceAll("__PRECACHE__", JSON.stringify(files))
        .replaceAll("__VERSION__", JSON.stringify(hash.digest("hex").slice(0, 16)));
    },
  };
}

export default defineConfig({
  // relative asset paths: the build works from any folder of a static web server
  base: "./",
  plugins: [serviceWorker()],
  build: {
    rolldownOptions: {
      input: { index: "index.html", sw: "src/sw/sw.ts" },
      output: {
        // the worker at the top: its scope is the folder it is served from
        entryFileNames: (chunk) => (chunk.name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
      },
    },
  },
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Differential fuzz tests run thousands of cases per test (see FUZZ_RUNS).
    testTimeout: 300_000,
  },
});

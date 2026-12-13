import { defineConfig } from "vitest/config";

export default defineConfig({
  // relative asset paths: the build works from any folder of a static web server
  base: "./",
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Differential fuzz tests run thousands of cases per test (see FUZZ_RUNS).
    testTimeout: 300_000,
  },
});

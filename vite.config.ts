import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * JSKINT_PWA (environment or .env files): "false" builds without PWA support (no manifest,
 * no offline cache, no update banner). Default: with.
 */
function pwaEnabled(value: string | undefined): boolean {
  const v = (value ?? "").trim().toLowerCase();
  if (["", "true", "1", "on", "yes"].includes(v)) return true;
  if (["false", "0", "off", "no"].includes(v)) return false;
  throw new Error(`JSKINT_PWA must be true or false, not "${value ?? ""}"`);
}

/**
 * With PWA support: fills in the service worker's precache list and version (src/sw/sw.ts):
 * every file of the build and of public/, and a hash of them all, so each build gets a new
 * worker. Without: the page links no manifest and sw.js is src/sw/remove.ts, which takes
 * down the worker of an earlier PWA build.
 */
function serviceWorker(pwa: boolean): Plugin {
  return {
    name: "jskint-service-worker",
    apply: "build",
    enforce: "post",
    transformIndexHtml(html) {
      return pwa ? html : html.replace(/\s*<link rel="manifest"[^>]*>/, "");
    },
    generateBundle(_, bundle) {
      const worker = bundle["sw.js"];
      if (worker?.type !== "chunk") {
        this.error("sw.js is missing from the build");
      }
      if (!pwa) return;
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
    writeBundle(options) {
      if (!pwa) rmSync(join(options.dir ?? "dist", "manifest.webmanifest"), { force: true });
    },
  };
}

/**
 * The license texts the About dialog links to, as plain text under licenses/: JSKINT's license
 * (with its Required Notice lines) and notice, and webaudio-tinysynth's Apache License 2.0,
 * which must go with every copy of the build that bundles it.
 */
const LICENSE_FILES: Record<string, string> = {
  "licenses/LICENSE.txt": "LICENSE.md",
  "licenses/NOTICE.txt": "NOTICE.md",
  "licenses/webaudio-tinysynth-LICENSE.txt": "node_modules/webaudio-tinysynth/LICENSE",
};

function licenses(): Plugin {
  return {
    name: "jskint-licenses",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").replace(/^\//, "").split("?")[0] ?? "";
        const source = Object.hasOwn(LICENSE_FILES, path) ? LICENSE_FILES[path] : undefined;
        if (source === undefined) {
          next();
          return;
        }
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(readFileSync(source));
      });
    },
    generateBundle() {
      for (const [fileName, source] of Object.entries(LICENSE_FILES)) {
        this.emitFile({ type: "asset", fileName, source: readFileSync(source) });
      }
    },
  };
}

/**
 * This build's version and what the About dialog says about it. A release (a commit tagged
 * vX.Y.Z, see README.md): "X.Y.Z" and "Version X.Y.Z (date)". Any other build: the commit as
 * `git describe` gives it without the "v" (e.g. 0.9.0-3-g1234abc), and "Build date (commit)".
 * The dev server and tests: "development".
 */
function buildStamp(command: string): { version: string; about: string } {
  if (command !== "build") return { version: "development", about: "Development" };
  const date = new Date().toISOString().slice(0, 10);
  let commit: string;
  try {
    commit = execSync('git describe --tags --match "v[0-9]*" --always --dirty', {
      encoding: "utf8",
    }).trim();
  } catch {
    return { version: date, about: `Build ${date}` };
  }
  const version = commit.replace(/^v/, "");
  return /^v\d+\.\d+\.\d+$/.test(commit)
    ? { version, about: `Version ${version} (${date})` }
    : { version, about: `Build ${date} (${commit})` };
}

export default defineConfig(({ command, mode }) => {
  const pwa = pwaEnabled(loadEnv(mode, process.cwd(), "JSKINT_")["JSKINT_PWA"]);
  const stamp = buildStamp(command);
  return {
    // relative asset paths: the build works from any folder of a static web server
    base: "./",
    define: {
      __JSKINT_PWA__: JSON.stringify(pwa),
      __JSKINT_BUILD__: JSON.stringify(stamp.about),
      __JSKINT_VERSION__: JSON.stringify(stamp.version),
    },
    plugins: [licenses(), serviceWorker(pwa)],
    build: {
      rolldownOptions: {
        input: { index: "index.html", sw: pwa ? "src/sw/sw.ts" : "src/sw/remove.ts" },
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
  };
});

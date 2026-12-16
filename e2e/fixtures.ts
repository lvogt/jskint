import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test as base } from "@playwright/test";

import { Jskint } from "./jskint.ts";

/**
 * Runs in the page before its scripts: what they connect to the speakers goes through a gain
 * of 0, so the sound code runs as ever but nothing is heard.
 */
function mute(): void {
  const speakers = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, "destination");
  const silenced = new WeakMap<BaseAudioContext, GainNode>();
  Object.defineProperty(BaseAudioContext.prototype, "destination", {
    configurable: true,
    get(this: BaseAudioContext): AudioNode {
      let gain = silenced.get(this);
      if (!gain) {
        gain = this.createGain();
        gain.gain.value = 0;
        gain.connect(speakers?.get?.call(this) as AudioNode);
        silenced.set(this, gain);
      }
      return gain;
    },
  });
}

/**
 * Tests run in a browser with a profile folder of its own: in Playwright's usual contexts
 * (like private windows) WebKit has no OPFS, and JSKINT would keep everything in memory.
 */
export const test = base.extend<{ jskint: Jskint }>({
  context: async ({ playwright, browserName, launchOptions, viewport, baseURL }, use) => {
    const profile = await mkdtemp(join(tmpdir(), `jskint-e2e-${browserName}-`));
    const context = await playwright[browserName].launchPersistentContext(profile, {
      ...launchOptions,
      viewport,
      acceptDownloads: true,
      ...(baseURL !== undefined && { baseURL }),
    });
    await context.addInitScript(mute);
    await use(context);
    await context.close();
    await rm(profile, { recursive: true, force: true });
  },
  page: async ({ context }, use) => {
    await use(context.pages()[0] ?? (await context.newPage()));
  },
  jskint: async ({ page }, use, testInfo) => {
    await use(new Jskint(page, testInfo));
  },
});

export { expect } from "@playwright/test";

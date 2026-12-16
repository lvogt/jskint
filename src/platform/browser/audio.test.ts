import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BrowserAudio } from "./audio.ts";

/** An audio context that decodes when the test says so and records the sounds it starts. */
const context = vi.hoisted(() => ({
  decodes: [] as { resolve: (buffer: string) => void; reject: (e: Error) => void }[],
  started: [] as unknown[],
  stopped: [] as unknown[],
  resume: () => Promise.resolve(),
  decodeAudioData: () =>
    new Promise((resolve, reject) => {
      context.decodes.push({ resolve, reject });
    }),
  createBufferSource: () => {
    const source = {
      buffer: null as unknown,
      connect: () => undefined,
      start: () => context.started.push(source.buffer),
      stop: () => context.stopped.push(source.buffer),
    };
    return source;
  },
}));

vi.mock("webaudio-tinysynth", () => ({
  default: class {
    setLoop(): void {
      // not needed
    }
    getAudioContext(): unknown {
      return context;
    }
  },
}));

/** Not a PCM WAV, so the browser has to decode it. */
const COMPRESSED = new Uint8Array(4);

describe("sounds the browser decodes", () => {
  let audio: BrowserAudio;

  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    context.decodes = [];
    context.started = [];
    context.stopped = [];
    audio = new BrowserAudio();
    audio.unlock();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const decoded = async (i: number, buffer: string): Promise<void> => {
    context.decodes[i]?.resolve(buffer);
    await Promise.resolve();
  };

  it("start once decoded", async () => {
    audio.playSound(COMPRESSED, false);
    expect(context.started).toEqual([]);
    await decoded(0, "a");
    expect(context.started).toEqual(["a"]);
  });

  it("stay silent when the program ended meanwhile", async () => {
    audio.playSound(COMPRESSED, false);
    audio.close();
    await decoded(0, "a");
    expect(context.started).toEqual([]);
  });

  it("do not replace a sound played after them", async () => {
    audio.playSound(COMPRESSED, false);
    audio.playSound(COMPRESSED, false);
    await decoded(1, "b");
    await decoded(0, "a");
    expect(context.started).toEqual(["b"]);
    expect(context.stopped).toEqual([]);
  });

  it("count as playing for SND_NOSTOP until they fail", async () => {
    audio.playSound(COMPRESSED, false);
    audio.playSound(COMPRESSED, true);
    expect(context.decodes).toHaveLength(1);
    context.decodes[0]?.reject(new Error("undecodable"));
    await new Promise((resolve) => setTimeout(resolve));
    audio.playSound(COMPRESSED, true);
    expect(context.decodes).toHaveLength(2);
  });
});

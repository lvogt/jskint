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

/** The synth's sequencer: the test moves `curTick`; playMIDI at the end starts over. */
const sequencer = vi.hoisted(() => ({ play: 0, curTick: 0, maxTick: 100 }));

vi.mock("webaudio-tinysynth", () => ({
  default: class {
    setLoop(): void {
      // not needed
    }
    loadMIDI(): void {
      sequencer.curTick = 0;
    }
    playMIDI(): void {
      if (sequencer.curTick >= sequencer.maxTick) sequencer.curTick = 0;
      sequencer.play = 1;
    }
    stopMIDI(): void {
      sequencer.play = 0;
    }
    getPlayStatus(): unknown {
      return { ...sequencer };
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

describe("paused music", () => {
  let audio: BrowserAudio;
  const done = vi.fn<() => void>();

  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    vi.useFakeTimers();
    done.mockReset();
    audio = new BrowserAudio();
    audio.onMusicDone = done;
    audio.unlock();
    const midi = new Uint8Array(14);
    midi.set(new TextEncoder().encode("MThd"));
    expect(audio.playMusic(midi)).toBe(true);
  });

  afterEach(() => {
    audio.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("goes on where it was", () => {
    sequencer.curTick = 50;
    audio.pauseMusic();
    expect(sequencer.play).toBe(0);
    vi.advanceTimersByTime(10_000);
    audio.resumeMusic();
    expect(sequencer).toMatchObject({ play: 1, curTick: 50 });
    expect(done).not.toHaveBeenCalled();
  });

  it.each([
    ["waiting for its last event", 1],
    ["over, but not noticed yet", 0],
  ])("ends instead of starting over when it was %s", (_, play) => {
    sequencer.curTick = sequencer.maxTick;
    sequencer.play = play;
    audio.pauseMusic();
    vi.advanceTimersByTime(10_000);
    expect(done).not.toHaveBeenCalled();
    audio.resumeMusic();
    expect(sequencer.play).toBe(0);
    vi.advanceTimersByTime(3000);
    expect(done).toHaveBeenCalledTimes(1);
  });
});

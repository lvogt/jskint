import WebAudioTinySynth from "webaudio-tinysynth";

import { readWav } from "./wav.ts";

/** midi.c posts MMSG_DONE this long after the last MIDI event (Sleep(2500) in its callback). */
const MUSIC_DONE_DELAY = 2500;
const POLL_MS = 100;

/**
 * Sound and music: sndPlaySound (one sound at a time) through Web Audio and midi.c's MIDI
 * sequencer through webaudio-tinysynth. Nothing sounds until `unlock()` has been called from
 * a user gesture (browsers start audio contexts suspended otherwise).
 */
export class BrowserAudio {
  /** Called when a piece started by `playMusic` has ended (MMSG_DONE). */
  onMusicDone: () => void = () => undefined;

  private synth: WebAudioTinySynth | null = null;
  private sound: AudioBufferSourceNode | null = null;
  /** The sound the browser is still decoding; it starts only if it is still this one then. */
  private decoding: object | null = null;
  /** MusicPlaying */
  private music = false;
  private paused = false;
  private poll = 0;
  private doneTimer = 0;

  /** Creates (or resumes) the audio context: call it from a user gesture. */
  unlock(): void {
    if (!this.synth) {
      this.synth = new WebAudioTinySynth({ quality: 1, useReverb: 1 });
      this.synth.setLoop(0);
    }
    void this.synth.getAudioContext().resume();
  }

  private get ctx(): AudioContext | null {
    return this.synth?.getAudioContext() ?? null;
  }

  /** sndPlaySound(SND_ASYNC | SND_NODEFAULT [| SND_NOSTOP]) of a WAV file image. */
  playSound(wav: Uint8Array, noStop: boolean): void {
    const ctx = this.ctx;
    if (!ctx || (noStop && (this.sound || this.decoding))) return;
    this.stopSound();
    const pcm = readWav(wav);
    if (pcm) {
      const buffer = ctx.createBuffer(
        pcm.channels.length,
        Math.max(1, pcm.channels[0]?.length ?? 0),
        pcm.sampleRate,
      );
      pcm.channels.forEach((samples, c) => {
        buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, c);
      });
      this.start(ctx, buffer);
      return;
    }
    // not PCM: the browser's decoder, asynchronously (the sound starts a little late)
    const decoding = {};
    this.decoding = decoding;
    ctx.decodeAudioData(wav.slice().buffer).then(
      (buffer) => {
        if (this.decoding !== decoding) return; // stopped or replaced meanwhile
        this.decoding = null;
        this.start(ctx, buffer);
      },
      () => {
        // undecodable: silence, as sndPlaySound with SND_NODEFAULT
        if (this.decoding === decoding) this.decoding = null;
      },
    );
  }

  private start(ctx: AudioContext, buffer: AudioBuffer): void {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.onended = () => {
      if (this.sound === source) this.sound = null;
    };
    source.start();
    this.sound = source;
  }

  private stopSound(): void {
    const sound = this.sound;
    this.sound = null;
    this.decoding = null;
    sound?.stop();
  }

  /** PlayMidi of a MIDI file image (after StopMusic). False if it cannot play. */
  playMusic(midi: Uint8Array): boolean {
    this.stopMusic();
    const synth = this.synth;
    const isMidi = midi.length >= 14 && String.fromCharCode(...midi.subarray(0, 4)) === "MThd";
    if (!synth || !isMidi) return false;
    try {
      synth.loadMIDI(midi.slice().buffer);
    } catch {
      return false;
    }
    synth.playMIDI();
    this.music = true;
    this.paused = false;
    this.poll = window.setInterval(() => {
      this.checkEnd();
    }, POLL_MS);
    return true;
  }

  private checkEnd(): void {
    if (!this.music || this.paused || this.doneTimer || !this.synth) return;
    if (this.synth.getPlayStatus().play) return;
    window.clearInterval(this.poll);
    this.poll = 0;
    this.doneTimer = window.setTimeout(() => {
      this.doneTimer = 0;
      if (this.music) this.onMusicDone();
    }, MUSIC_DONE_DELAY);
  }

  /** StopMusic / HaltMidi: MusicPlaying = 0. */
  stopMusic(): void {
    window.clearInterval(this.poll);
    window.clearTimeout(this.doneTimer);
    this.poll = this.doneTimer = 0;
    if (this.music) this.synth?.stopMIDI();
    this.music = false;
    this.paused = false;
  }

  /** PauseMidi: only a playing piece pauses. */
  pauseMusic(): void {
    if (!this.music || this.paused || this.doneTimer) return;
    this.synth?.stopMIDI(); // keeps the position
    this.paused = true;
  }

  /** ResumeMidi: only a paused piece continues. */
  resumeMusic(): void {
    if (!this.paused || !this.synth) return;
    this.paused = false;
    // playMIDI starts a piece over that has reached its last event: leave it to checkEnd
    const { curTick, maxTick } = this.synth.getPlayStatus();
    if (curTick < maxTick) this.synth.playMIDI();
  }

  musicPlaying(): boolean {
    return this.music;
  }

  /** Stops everything (the program ended). */
  close(): void {
    this.stopMusic();
    this.stopSound();
  }
}

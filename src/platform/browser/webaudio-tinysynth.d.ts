// The parts of webaudio-tinysynth (UMD, no types) the audio module uses.
declare module "webaudio-tinysynth" {
  export default class WebAudioTinySynth {
    constructor(options?: { quality?: number; useReverb?: number; voices?: number });
    getAudioContext(): AudioContext;
    setLoop(loop: number): void;
    setMasterVol(volume: number): void;
    loadMIDI(data: ArrayBuffer): void;
    playMIDI(): void;
    stopMIDI(): void;
    getPlayStatus(): { play: number; maxTick: number; curTick: number };
  }
}

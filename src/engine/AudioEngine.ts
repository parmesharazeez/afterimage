/**
 * Original procedural Web Audio API soundscape for AFTERIMAGE.
 * Zero external audio assets. Starts strictly after user interaction.
 * Exposes a MediaStreamAudioDestinationNode so recordings capture generated audio.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private mediaDest: MediaStreamAudioDestinationNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private gravOsc: OscillatorNode | null = null;
  private gravGain: GainNode | null = null;
  private granSource: AudioBufferSourceNode | null = null;
  private granGain: GainNode | null = null;
  private granFilter: BiquadFilterNode | null = null;
  private resonanceOsc: OscillatorNode | null = null;
  private resonanceGain: GainNode | null = null;
  private resonancePan: StereoPannerNode | null = null;

  private muted = false;
  private volume = 0.45;
  private started = false;

  public start(): void {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : this.volume * 0.42;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Capture destination for video recording
      if (typeof ctx.createMediaStreamDestination === 'function') {
        const dest = ctx.createMediaStreamDestination();
        master.connect(dest);
        this.mediaDest = dest;
      }

      // 1. Quiet dark-room atmospheric drone
      const droneFilter = ctx.createBiquadFilter();
      droneFilter.type = 'lowpass';
      droneFilter.frequency.value = 130;
      droneFilter.Q.value = 2.2;

      const droneGain = ctx.createGain();
      droneGain.gain.value = 0.0;
      droneFilter.connect(droneGain);
      droneGain.connect(master);

      const freqs = [55.0, 82.41, 110.2];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        osc.type = idx === 0 ? 'sine' : 'triangle';
        osc.frequency.value = f;
        const subGain = ctx.createGain();
        subGain.gain.value = idx === 0 ? 0.24 : 0.055;
        osc.connect(subGain);
        subGain.connect(droneFilter);
        osc.start();
      });

      droneGain.gain.setTargetAtTime(0.42, ctx.currentTime, 1.8);
      this.droneFilter = droneFilter;

      // 2. Gravity collapse low-frequency pulse
      const gravOsc = ctx.createOscillator();
      gravOsc.type = 'sine';
      gravOsc.frequency.value = 38;
      const gravGain = ctx.createGain();
      gravGain.gain.value = 0;
      gravOsc.connect(gravGain);
      gravGain.connect(master);
      gravOsc.start();
      this.gravOsc = gravOsc;
      this.gravGain = gravGain;

      // 3. Looping noise buffer for subtle granular temporal-tear texture
      const noiseLen = ctx.sampleRate * 2;
      const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        const env = Math.random() > 0.96 ? 1.0 : 0.12;
        data[i] = (Math.random() * 2 - 1) * env;
      }
      const granSource = ctx.createBufferSource();
      granSource.buffer = noiseBuf;
      granSource.loop = true;

      const granFilter = ctx.createBiquadFilter();
      granFilter.type = 'bandpass';
      granFilter.frequency.value = 900;
      granFilter.Q.value = 3.5;

      const granGain = ctx.createGain();
      granGain.gain.value = 0;

      granSource.connect(granFilter);
      granFilter.connect(granGain);
      granGain.connect(master);
      granSource.start();
      this.granSource = granSource;
      this.granFilter = granFilter;
      this.granGain = granGain;

      // 4. Spatially positioned fingertip resonance
      const resOsc = ctx.createOscillator();
      resOsc.type = 'sine';
      resOsc.frequency.value = 260;
      const resGain = ctx.createGain();
      resGain.gain.value = 0;
      const resPan = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
      resOsc.connect(resGain);
      if (resPan) {
        resGain.connect(resPan);
        resPan.connect(master);
      } else {
        resGain.connect(master);
      }
      resOsc.start();
      this.resonanceOsc = resOsc;
      this.resonanceGain = resGain;
      this.resonancePan = resPan;

      this.started = true;
    } catch {
      this.ctx = null;
    }
  }

  public getAudioStreamTrack(): MediaStreamTrack | null {
    return this.mediaDest?.stream.getAudioTracks()[0] ?? null;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : this.volume * 0.42, this.ctx.currentTime, 0.08);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && !this.muted) {
      this.masterGain.gain.setTargetAtTime(this.volume * 0.42, this.ctx.currentTime, 0.06);
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  public updateContinuous(params: {
    tearStrength: number;
    timeOffsetSec: number;
    pointerX: number;
    pointerSpeed: number;
    gravityLevel: number;
    sculptureEnergy: number;
  }): void {
    if (!this.ctx || !this.started || this.muted) return;
    const t = this.ctx.currentTime;

    if (this.droneFilter) {
      const targetCutoff = 115 + Math.min(1, params.timeOffsetSec / 8) * 180 + params.tearStrength * 120;
      this.droneFilter.frequency.setTargetAtTime(targetCutoff, t, 0.12);
    }

    if (this.granGain && this.granFilter) {
      const grainLevel = Math.min(0.18, params.tearStrength * 0.12 + params.sculptureEnergy * 0.14);
      this.granGain.gain.setTargetAtTime(grainLevel, t, 0.08);
      this.granFilter.frequency.setTargetAtTime(480 + params.timeOffsetSec * 140 + params.pointerSpeed * 350, t, 0.1);
    }

    if (this.gravGain && this.gravOsc) {
      this.gravGain.gain.setTargetAtTime(params.gravityLevel * 0.35, t, 0.1);
      this.gravOsc.frequency.setTargetAtTime(36 + params.gravityLevel * 22, t, 0.12);
    }

    if (this.resonanceGain && this.resonanceOsc) {
      const energy = Math.min(1, params.pointerSpeed * 0.45);
      this.resonanceGain.gain.setTargetAtTime(energy * 0.055, t, 0.07);
      this.resonanceOsc.frequency.setTargetAtTime(196 + params.timeOffsetSec * 42 + energy * 180, t, 0.09);
      if (this.resonancePan) {
        this.resonancePan.pan.setTargetAtTime(Math.max(-1, Math.min(1, (params.pointerX - 0.5) * 1.8)), t, 0.05);
      }
    }
  }

  /** Reversed-feeling tonal swell when the delayed Echo enters the room */
  public playEchoReveal(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(164.8, t);
    osc.frequency.exponentialRampToValueAtTime(329.6, t + 1.15);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.16, t + 1.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.35);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 1.4);
  }

  /** Crisp transient impact + harmonic ring for the temporal high-five */
  public playHighFiveImpact(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;

    // Sub thump
    const sub = this.ctx.createOscillator();
    const subG = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, t);
    sub.frequency.exponentialRampToValueAtTime(38, t + 0.35);
    subG.gain.setValueAtTime(0.48, t);
    subG.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    sub.connect(subG);
    subG.connect(this.masterGain);
    sub.start(t);
    sub.stop(t + 0.48);

    // Metallic ivory harmonic ring
    const freqs = [523.25, 783.99, 1046.5];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f * (1 + idx * 0.003);
      g.gain.setValueAtTime(0.09 / (idx + 1), t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2 + idx * 0.3);
      o.connect(g);
      g.connect(this.masterGain);
      o.start(t);
      o.stop(t + 1.8);
    });
  }

  /** Crystal-like harmonic chord when reality reconstructs */
  public playReconstructionChime(): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t = this.ctx.currentTime;
    const notes = [293.66, 440, 587.33, 880];
    notes.forEach((f, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.06);
      g.gain.exponentialRampToValueAtTime(0.075, t + i * 0.06 + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.06 + 1.1);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t + i * 0.06);
      osc.stop(t + i * 0.06 + 1.25);
    });
  }

  public dispose(): void {
    try {
      this.granSource?.stop();
      this.gravOsc?.stop();
      this.resonanceOsc?.stop();
      void this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
    this.started = false;
  }
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  public enabled = true;

  private getContext(): AudioContext | null {
    if (!this.enabled || typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType = "sine",
    volume = 0.08
  ) {
    const ctx = this.getContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  }

  playReveal() {
    this.playTone(520, 0.045, "triangle", 0.06);
  }

  playFlag() {
    this.playTone(740, 0.055, "square", 0.04);
  }

  playUnflag() {
    this.playTone(420, 0.055, "square", 0.035);
  }

  playChord() {
    this.playTone(640, 0.06, "triangle", 0.07);
  }

  playMine() {
    this.playTone(130, 0.35, "sawtooth", 0.12);
    setTimeout(() => this.playTone(85, 0.4, "sawtooth", 0.1), 80);
  }

  playWin() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      setTimeout(() => this.playTone(n, 0.18, "triangle", 0.08), idx * 90);
    });
  }
}

export const sound = new SoundEngine();

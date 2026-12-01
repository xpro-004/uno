/* ==========================================================================
   audio.js — tiny WebAudio sound board (no external assets)

   Every sound is synthesised on the fly: nothing to download, nothing to
   license. Browsers block audio until the first gesture, so call
   `sound.unlock()` from a pointerdown/keydown handler.
   ========================================================================== */

const NOTE = {
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  G4: 392.0,
  A4: 440.0,
  C5: 523.25,
  D5: 587.33,
  E5: 659.25,
  G5: 783.99,
  A5: 880.0,
  C6: 1046.5,
};

class SoundBoard {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.master = null;
  }

  setEnabled(value) {
    this.enabled = Boolean(value);
    if (!this.enabled && this.ctx) {
      try {
        this.ctx.suspend();
      } catch {
        /* ignore */
      }
    } else if (this.enabled && this.ctx) {
      try {
        this.ctx.resume();
      } catch {
        /* ignore */
      }
    }
  }

  ensure() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      try {
        this.ctx = new Ctx();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.9;
        this.master.connect(this.ctx.destination);
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      try {
        this.ctx.resume();
      } catch {
        /* ignore */
      }
    }
    return this.ctx;
  }

  /** Must be called from a user gesture once, for mobile autoplay policies. */
  unlock() {
    const ctx = this.ensure();
    if (!ctx) return false;
    this.tone({ freq: 440, duration: 0.02, gain: 0.0001 });
    return true;
  }

  tone({ freq = 440, duration = 0.12, type = 'sine', gain = 0.06, delay = 0, slideTo = null }) {
    const ctx = this.ensure();
    if (!ctx) return;
    const start = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + duration);
    amp.gain.setValueAtTime(0.0001, start);
    amp.gain.exponentialRampToValueAtTime(gain, start + 0.012);
    amp.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(amp).connect(this.master);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  /** Filtered noise burst — the "card sliding on felt" texture. */
  noise({ duration = 0.16, gain = 0.05, delay = 0, freq = 1800, q = 0.9, sweepTo = null }) {
    const ctx = this.ensure();
    if (!ctx) return;
    const start = ctx.currentTime + delay;
    const frames = Math.max(1, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i += 1) {
      // Fade the burst so it sounds like a swipe rather than a hiss.
      const fade = 1 - i / frames;
      data[i] = (Math.random() * 2 - 1) * fade * fade;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freq, start);
    if (sweepTo) filter.frequency.exponentialRampToValueAtTime(sweepTo, start + duration);
    const amp = ctx.createGain();
    amp.gain.setValueAtTime(gain, start);
    source.connect(filter).connect(amp).connect(this.master);
    source.start(start);
    source.stop(start + duration + 0.02);
  }

  // ------------------------------------------------------------- card moves

  play() {
    this.noise({ duration: 0.13, gain: 0.055, freq: 2400, sweepTo: 900 });
    this.tone({ freq: NOTE.C5, duration: 0.07, type: 'triangle', gain: 0.045 });
    this.tone({ freq: NOTE.G5, duration: 0.09, type: 'sine', gain: 0.03, delay: 0.03 });
  }

  draw() {
    this.noise({ duration: 0.18, gain: 0.05, freq: 900, sweepTo: 2600 });
    this.tone({ freq: 300, duration: 0.12, type: 'sine', gain: 0.04, slideTo: 190 });
  }

  deal() {
    for (let i = 0; i < 4; i += 1) {
      this.noise({ duration: 0.07, gain: 0.04, freq: 2600, delay: i * 0.055 });
    }
  }

  shuffle() {
    for (let i = 0; i < 7; i += 1) {
      this.noise({
        duration: 0.06,
        gain: 0.035,
        freq: 1400 + Math.random() * 1600,
        delay: i * 0.045,
      });
    }
  }

  // ---------------------------------------------------------- card effects

  skip() {
    this.tone({ freq: NOTE.G5, duration: 0.08, type: 'square', gain: 0.035 });
    this.tone({ freq: NOTE.D5, duration: 0.1, type: 'square', gain: 0.035, delay: 0.07 });
  }

  reverse() {
    this.tone({ freq: NOTE.C5, duration: 0.16, type: 'triangle', gain: 0.04, slideTo: NOTE.G5 });
    this.tone({ freq: NOTE.G5, duration: 0.16, type: 'triangle', gain: 0.03, slideTo: NOTE.C5, delay: 0.1 });
  }

  wild() {
    [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6].forEach((freq, index) => {
      this.tone({ freq, duration: 0.12, type: 'sine', gain: 0.04, delay: index * 0.05 });
    });
  }

  draw2() {
    this.tone({ freq: 220, duration: 0.09, type: 'square', gain: 0.05 });
    this.tone({ freq: 180, duration: 0.11, type: 'square', gain: 0.05, delay: 0.09 });
  }

  draw4() {
    this.tone({ freq: 120, duration: 0.3, type: 'sawtooth', gain: 0.055, slideTo: 70 });
    for (let i = 0; i < 4; i += 1) {
      this.noise({ duration: 0.08, gain: 0.05, freq: 1200, delay: i * 0.07 });
    }
  }

  // ---------------------------------------------------------------- table

  turn() {
    this.tone({ freq: NOTE.E5, duration: 0.1, type: 'triangle', gain: 0.05 });
    this.tone({ freq: NOTE.A5, duration: 0.14, type: 'triangle', gain: 0.045, delay: 0.08 });
  }

  otherTurn() {
    this.tone({ freq: NOTE.G4, duration: 0.07, type: 'sine', gain: 0.025 });
  }

  uno() {
    this.tone({ freq: NOTE.E5, duration: 0.12, type: 'square', gain: 0.04 });
    this.tone({ freq: NOTE.A5, duration: 0.16, type: 'square', gain: 0.04, delay: 0.12 });
  }

  unoAlarm() {
    for (let i = 0; i < 3; i += 1) {
      this.tone({ freq: NOTE.A5, duration: 0.09, type: 'square', gain: 0.045, delay: i * 0.12 });
      this.tone({ freq: NOTE.E5, duration: 0.09, type: 'square', gain: 0.035, delay: i * 0.12 + 0.05 });
    }
  }

  challenge() {
    this.tone({ freq: NOTE.C4, duration: 0.5, type: 'sawtooth', gain: 0.03, slideTo: NOTE.C5 });
  }

  penalty() {
    this.tone({ freq: 200, duration: 0.22, type: 'sawtooth', gain: 0.045, slideTo: 120 });
  }

  error() {
    this.tone({ freq: 160, duration: 0.12, type: 'square', gain: 0.035 });
  }

  tick(secondsLeft = 10) {
    const urgent = secondsLeft <= 5;
    this.tone({
      freq: urgent ? 1180 : 900,
      duration: 0.045,
      type: urgent ? 'square' : 'sine',
      gain: urgent ? 0.045 : 0.02,
    });
  }

  win() {
    [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6].forEach((freq, index) => {
      this.tone({ freq, duration: 0.22, type: 'triangle', gain: 0.06, delay: index * 0.14 });
    });
  }

  matchWin() {
    const melody = [
      [NOTE.C5, 0],
      [NOTE.E5, 0.16],
      [NOTE.G5, 0.32],
      [NOTE.C6, 0.48],
      [NOTE.G5, 0.72],
      [NOTE.C6, 0.88],
    ];
    melody.forEach(([freq, delay]) => {
      this.tone({ freq, duration: 0.34, type: 'triangle', gain: 0.06, delay });
    });
    this.tone({ freq: NOTE.C4, duration: 1.2, type: 'sine', gain: 0.03, delay: 0.48 });
  }
}

export const sound = new SoundBoard();

/**
 * Browsers (especially mobile Safari/Chrome) keep the audio context suspended
 * until a real gesture. Arm it once on the first tap or key press.
 */
export function installAudioUnlock() {
  const unlock = () => {
    sound.unlock();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
    window.removeEventListener('touchstart', unlock);
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock);
  window.addEventListener('touchstart', unlock, { passive: true });
}

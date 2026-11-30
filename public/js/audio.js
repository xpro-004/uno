/* ==========================================================================
   audio.js — tiny WebAudio sound board (no external assets)
   ========================================================================== */

class SoundBoard {
  constructor() {
    this.ctx = null;
    this.enabled = true;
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
    osc.connect(amp).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  play() {
    this.tone({ freq: 520, duration: 0.07, type: 'triangle', gain: 0.05 });
    this.tone({ freq: 780, duration: 0.09, type: 'sine', gain: 0.035, delay: 0.03 });
  }

  draw() {
    this.tone({ freq: 300, duration: 0.14, type: 'sine', gain: 0.05, slideTo: 180 });
  }

  uno() {
    this.tone({ freq: 660, duration: 0.12, type: 'square', gain: 0.04 });
    this.tone({ freq: 880, duration: 0.16, type: 'square', gain: 0.04, delay: 0.12 });
  }

  penalty() {
    this.tone({ freq: 200, duration: 0.22, type: 'sawtooth', gain: 0.045, slideTo: 120 });
  }

  error() {
    this.tone({ freq: 160, duration: 0.12, type: 'square', gain: 0.035 });
  }

  win() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, index) => {
      this.tone({ freq, duration: 0.22, type: 'triangle', gain: 0.06, delay: index * 0.14 });
    });
  }

  tick() {
    this.tone({ freq: 900, duration: 0.05, type: 'sine', gain: 0.025 });
  }
}

export const sound = new SoundBoard();

/* ==========================================================================
   timer.js — server-synchronised turn countdown
   ========================================================================== */

export class TurnTimer {
  constructor(root, { onExpire, onTick } = {}) {
    this.root = root;
    this.valueEl = root?.querySelector('.timer-value');
    this.progressEl = root?.querySelector('.progress');
    this.totalMs = 45000;
    this.deadline = 0;
    this.serverNow = () => Date.now();
    this.interval = null;
    this.onExpire = onExpire;
    this.onTick = onTick;
    this.lastSecond = null;
    this.circumference = 0;
    this.expiredForDeadline = null;

    if (this.progressEl) {
      const radius = Number(this.progressEl.getAttribute('r')) || 44;
      this.circumference = 2 * Math.PI * radius;
      this.progressEl.style.strokeDasharray = `${this.circumference}`;
      this.progressEl.style.strokeDashoffset = '0';
    }
  }

  setServerNow(fn) {
    this.serverNow = fn;
  }

  setDeadline(deadline, totalSeconds = 45) {
    this.lastSecond = null;
    this.deadline = deadline || 0;
    this.totalMs = Math.max(1, totalSeconds * 1000);
    this.stop();
    if (!this.deadline) {
      this.renderIdle();
      return;
    }
    this.tick();
    this.interval = setInterval(() => this.tick(), 200);
  }

  tick() {
    if (!this.deadline) return;
    const remaining = Math.max(0, this.deadline - this.serverNow());
    const seconds = Math.min(Math.ceil(this.totalMs / 1000), Math.ceil(remaining / 1000));
    if (this.valueEl) this.valueEl.textContent = String(seconds);
    if (seconds !== this.lastSecond) {
      this.lastSecond = seconds;
      this.onTick?.(seconds);
    }

    const fraction = Math.max(0, Math.min(1, remaining / this.totalMs));
    if (this.progressEl) {
      this.progressEl.style.strokeDashoffset = String(this.circumference * (1 - fraction));
    }
    this.root?.classList.toggle('is-urgent', remaining > 0 && remaining <= 10000);

    if (remaining <= 0) {
      const expiredDeadline = this.deadline;
      this.stop();
      if (this.expiredForDeadline !== expiredDeadline) {
        this.expiredForDeadline = expiredDeadline;
        this.onExpire?.();
      }
    }
  }

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  renderIdle() {
    if (this.valueEl) this.valueEl.textContent = '—';
    this.root?.classList.remove('is-urgent');
    if (this.progressEl) this.progressEl.style.strokeDashoffset = '0';
  }
}

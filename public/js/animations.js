/* ==========================================================================
   animations.js — card flights, seat feedback and celebration effects
   ========================================================================== */

const reduceMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function flight(fromEl, toEl, { rotate = -8, opacity = 0.25 } = {}) {
  if (!fromEl || !toEl || reduceMotion()) return;
  const from = fromEl.getBoundingClientRect();
  const to = toEl.getBoundingClientRect();
  if (!from.width || !to.width) return;

  const clone = fromEl.cloneNode(true);
  clone.classList.add('flying-card');
  clone.classList.remove('is-playable', 'is-disabled');
  clone.style.left = `${from.left}px`;
  clone.style.top = `${from.top}px`;
  clone.style.width = `${from.width}px`;
  clone.style.height = `${from.height}px`;
  clone.style.margin = '0';
  document.body.appendChild(clone);

  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const scale = Math.max(0.5, to.width / from.width);

  requestAnimationFrame(() => {
    clone.style.transform = `translate(${dx}px, ${dy}px) scale(${scale}) rotate(${rotate}deg)`;
    clone.style.opacity = String(opacity);
  });

  setTimeout(() => clone.remove(), 480);
}

export function animatePlay(fromEl, toEl) {
  flight(fromEl, toEl, { rotate: -10, opacity: 0.2 });
}

export function animateDraw(fromEl, toEl) {
  flight(fromEl, toEl, { rotate: 8, opacity: 0.15 });
}

export function shakeElement(element) {
  if (!element || reduceMotion()) return;
  element.classList.remove('anim-shake');
  void element.offsetWidth;
  element.classList.add('anim-shake');
  setTimeout(() => element.classList.remove('anim-shake'), 480);
}

export function popElement(element) {
  if (!element || reduceMotion()) return;
  element.classList.remove('anim-pop');
  void element.offsetWidth;
  element.classList.add('anim-pop');
  setTimeout(() => element.classList.remove('anim-pop'), 420);
}

export function burstConfetti(duration = 3200) {
  if (reduceMotion()) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti-canvas';
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const resize = () => {
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
  };
  resize();

  const colors = ['#ff4d5f', '#3d8bff', '#35c46a', '#ffc531', '#ffffff', '#b98cff'];
  const pieces = Array.from({ length: 150 }, () => ({
    x: Math.random() * window.innerWidth,
    y: -30 - Math.random() * window.innerHeight * 0.5,
    vx: (Math.random() - 0.5) * 90,
    vy: 120 + Math.random() * 240,
    w: 5 + Math.random() * 8,
    h: 8 + Math.random() * 12,
    rot: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 9,
    color: colors[(Math.random() * colors.length) | 0],
  }));

  let last = performance.now();
  let raf = 0;
  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const piece of pieces) {
      piece.x += piece.vx * dt;
      piece.y += piece.vy * dt;
      piece.vy += 70 * dt;
      piece.rot += piece.vr * dt;
      ctx.save();
      ctx.translate(piece.x, piece.y);
      ctx.rotate(piece.rot);
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = piece.color;
      ctx.fillRect(-piece.w / 2, -piece.h / 2, piece.w, piece.h);
      ctx.restore();
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  setTimeout(() => {
    cancelAnimationFrame(raf);
    canvas.remove();
  }, duration);
}

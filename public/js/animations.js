/* ==========================================================================
   animations.js — card flights, table impact, haptics and celebration
   ========================================================================== */

const reduceMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/* ------------------------------------------------------------------ haptics */

/** Short vibration patterns. Silently ignored where unsupported (iOS). */
export function buzz(pattern = 12) {
  if (reduceMotion()) return;
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------- card flights */

function flight(source, toEl, { rotate = -8, opacity = 0.22, duration = 400 } = {}) {
  if (!source || !toEl || reduceMotion()) return;
  const snapshot = source.rect ? source : null;
  const from = snapshot ? snapshot.rect : source.getBoundingClientRect();
  const to = toEl.getBoundingClientRect();
  if (!from.width || !to.width) return;

  const clone = snapshot ? snapshot.clone : source.cloneNode(true);
  clone.classList.add('flying-card');
  clone.classList.remove('is-playable', 'is-disabled', 'is-new', 'is-dealing');
  clone.style.left = `${from.left}px`;
  clone.style.top = `${from.top}px`;
  clone.style.width = `${from.width}px`;
  clone.style.height = `${from.height}px`;
  clone.style.margin = '0';
  document.body.appendChild(clone);

  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const scale = Math.max(0.55, to.width / from.width);

  requestAnimationFrame(() => {
    clone.style.transform = `translate(${dx}px, ${dy}px) scale(${scale}) rotate(${rotate}deg)`;
    clone.style.opacity = String(opacity);
  });

  setTimeout(() => clone.remove(), duration);
}

export function animatePlay(fromEl, toEl) {
  flight(fromEl, toEl, { rotate: -12, opacity: 0.18, duration: 380 });
}

/**
 * Capture a card's position and looks *before* a server round-trip. The state
 * broadcast can arrive before the ack, which detaches the original node - so
 * the flight must not depend on it still being in the DOM.
 */
export function snapshotCard(element) {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (!rect.width) return null;
  const clone = element.cloneNode(true);
  clone.classList.remove('is-playable', 'is-disabled', 'is-drawn', 'is-new', 'is-dealing');
  return {
    clone,
    rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
  };
}

export function animatePlaySnapshot(snapshot, toEl) {
  if (!snapshot || !toEl || reduceMotion()) return;
  flight(snapshot, toEl, { rotate: -12, opacity: 0.18, duration: 380 });
}

export function animateDraw(fromEl, toEl) {
  flight(fromEl, toEl, { rotate: 8, opacity: 0.15, duration: 360 });
}

/** A card thrown from another player's seat onto the discard pile. */
export function animateOpponentPlay(seatEl, toEl) {
  if (!seatEl) return;
  const ghost = seatEl.cloneNode(true);
  ghost.classList.add('flying-ghost');
  flight(ghost, toEl, { rotate: 14, opacity: 0.5, duration: 460 });
}

/* ------------------------------------------------------------ table impact */

/** Landing squash on the discard pile, plus a shockwave for action cards. */
export function slamDiscard(cardEl, { impact = 0 } = {}) {
  if (!cardEl || reduceMotion()) return;
  cardEl.classList.remove('is-slam');
  void cardEl.offsetWidth;
  cardEl.classList.add('is-slam');

  if (impact > 0) {
    const ring = document.createElement('span');
    ring.className = `impact-ring impact-${impact}`;
    cardEl.parentElement?.appendChild(ring);
    setTimeout(() => ring.remove(), 700);
    screenShake(impact >= 2 ? 7 : 4);
  }
}

export function screenShake(strength = 4) {
  if (reduceMotion()) return;
  const root = document.querySelector('.table-shell') || document.body;
  root.style.setProperty('--shake', `${strength}px`);
  root.classList.remove('anim-shake-table');
  void root.offsetWidth;
  root.classList.add('anim-shake-table');
  setTimeout(() => root.classList.remove('anim-shake-table'), 420);
}

/* ------------------------------------------------------------- seat pulses */

/** Ring pulse when a seat becomes the active player. */
export function turnPulse(seatEl) {
  if (!seatEl || reduceMotion()) return;
  seatEl.classList.remove('turn-pulse');
  void seatEl.offsetWidth;
  seatEl.classList.add('turn-pulse');
  setTimeout(() => seatEl.classList.remove('turn-pulse'), 900);
}

/** Red flash on a seat that has just been penalised. */
export function penaltyFlash(seatEl) {
  if (!seatEl || reduceMotion()) return;
  seatEl.classList.remove('penalty-flash');
  void seatEl.offsetWidth;
  seatEl.classList.add('penalty-flash');
  setTimeout(() => seatEl.classList.remove('penalty-flash'), 700);
}

export function popCount(element) {
  if (!element || reduceMotion()) return;
  element.classList.remove('count-pop');
  void element.offsetWidth;
  element.classList.add('count-pop');
  setTimeout(() => element.classList.remove('count-pop'), 460);
}

/** Staggered "cards dealt from the deck" entrance for a set of elements. */
export function dealIn(elements, { step = 55, from = 'top-left' } = {}) {
  if (reduceMotion() || !elements?.length) return;
  [...elements].forEach((element, index) => {
    element.classList.remove('is-dealing', 'is-new');
    element.style.setProperty('--deal-delay', `${index * step}ms`);
    element.dataset.dealFrom = from;
    void element.offsetWidth;
    element.classList.add('is-dealing');
    setTimeout(() => element.classList.remove('is-dealing'), index * step + 700);
  });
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

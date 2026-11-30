/** Deterministic clock + timer scheduler for engine tests. */
export function createFakeClock(start = 1_700_000_000_000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();

  return {
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: now + Math.max(0, ms) });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (!next || timer.at < next.timer.at)) next = { id, timer };
        }
        if (!next) break;
        timers.delete(next.id);
        now = next.timer.at;
        next.timer.fn();
      }
      now = target;
    },
    pendingTimers: () => timers.size,
  };
}

export function makeCard(id, color, type, value = null) {
  return { id, color, type, value };
}

/** Forces the engine into a controlled turn state for a specific player. */
export function forceTurn(engine, playerId) {
  engine.currentIndex = engine.players.findIndex((player) => player.id === playerId);
  engine.drewThisTurn = false;
  engine.drawnCardId = null;
  engine.beginTurn();
}

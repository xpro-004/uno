import { config } from '../../server/config.js';

/** Clones the app config with optional deep overrides for tests. */
export function makeConfig(overrides = {}) {
  return {
    ...config,
    game: { ...config.game, ...(overrides.game || {}) },
    rooms: { ...config.rooms, ...(overrides.rooms || {}) },
    security: { ...config.security, ...(overrides.security || {}) },
  };
}

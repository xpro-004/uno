import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import config from './config.js';
import { logger } from './utils/logger.js';
import { RoomManager } from './rooms/roomManager.js';
import { SessionManager } from './security/sessionManager.js';
import { GameWebSocketServer } from './websocket.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(currentDir, '..', 'public');
const startTime = Date.now();

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "img-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self' ws: wss:",
      "font-src 'self' data:",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
  next();
}

export function createApp({ roomManager }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);

  app.get('/healthz', (req, res) => {
    res.json({
      status: 'ok',
      uptimeSeconds: Math.round((Date.now() - startTime) / 1000),
      ...roomManager.stats(),
    });
  });

  const pages = {
    '/lobby': 'lobby.html',
    '/game': 'game.html',
    '/result': 'result.html',
  };
  for (const [route, file] of Object.entries(pages)) {
    app.get([route, `${route}/`], (req, res) => {
      res.sendFile(path.join(publicDir, file));
    });
  }

  app.use(
    express.static(publicDir, {
      extensions: ['html'],
      etag: true,
      maxAge: 0,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.use((req, res) => {
    if (req.method === 'GET' && req.accepts('html')) {
      res.status(404).sendFile(path.join(publicDir, 'index.html'));
      return;
    }
    res.status(404).json({ error: 'Not found' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    logger.error({ error: err.message, stack: err.stack }, 'http error');
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

export function createGameServer({ appConfig = config, now = () => Date.now(), log = logger } = {}) {
  const roomManager = new RoomManager({ config: appConfig, now, logger: log });
  const sessionManager = new SessionManager({ now, graceMs: appConfig.rooms.reconnectGraceMs });
  const app = createApp({ roomManager });
  const server = http.createServer(app);
  const wsServer = new GameWebSocketServer({
    server,
    roomManager,
    sessionManager,
    config: appConfig,
    logger: log,
    now,
  });

  return {
    app,
    server,
    roomManager,
    sessionManager,
    wsServer,
    config: appConfig,
    listen(port = appConfig.port, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve(server.address().port);
        });
      });
    },
    async close() {
      wsServer.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  const game = createGameServer();
  game
    .listen(config.port)
    .then((port) => {
      logger.info(
        { port, env: config.env, maxPlayers: config.game.maxPlayers, turnSeconds: config.game.turnSeconds },
        `UNO server listening on http://localhost:${port}`,
      );
    })
    .catch((error) => {
      logger.error({ error: error.message }, 'failed to start server');
      process.exit(1);
    });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    try {
      await game.close();
    } catch (error) {
      logger.error({ error: error.message }, 'shutdown error');
    }
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason: String(reason) }, 'unhandled rejection');
  });
}

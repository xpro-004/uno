import pino from 'pino';
import config from '../config.js';

const transport = config.isProduction
  ? undefined
  : {
      target: 'pino-pretty',
      options: { colorize: true, translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname' },
    };

export const logger = pino({
  level: config.logLevel,
  base: { service: 'uno-game' },
  redact: {
    paths: ['req.headers.cookie', 'req.headers.authorization', 'token', '*.token', '*.reconnectToken'],
    censor: '[redacted]',
  },
  transport,
});

export default logger;

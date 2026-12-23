import fs from 'node:fs';
import path from 'node:path';
import log4js from 'log4js';
import type { AppConfig } from './config';
import type { AppLogger } from './logger';

log4js.addLayout('json', function (config) {
  return function (logEvent) {
    // Structured single-payload lines (EXPSTO-6): log4js always stores log
    // arguments as an array. When a line carries exactly one plain object
    // (the structured logger's canonical form), serialise it as an object so
    // consumers read stable fields via `data.requestId` etc. instead of
    // `data[0].requestId`. Multi-argument lines keep the array form.
    const data = logEvent.data;
    const isStructuredSingle =
      Array.isArray(data) &&
      data.length === 1 &&
      typeof data[0] === 'object' &&
      data[0] !== null &&
      !Array.isArray(data[0]);
    const event = isStructuredSingle ? { ...logEvent, data: data[0] } : logEvent;
    return JSON.stringify(event) + (config?.separator ?? '\n');
  };
});

function ensureDirFor(filePath: string) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function setupLogger(config: AppConfig): AppLogger {
  ensureDirFor(config.log.access);
  ensureDirFor(config.log.application);

  log4js.configure({
    appenders: {
      access: {
        type: 'file',
        filename: config.log.access,
        layout: { type: 'pattern', pattern: '%d{ISO8601} [%p] [%c] %m' },
      },
      application: {
        type: 'file',
        filename: config.log.application,
        layout: { type: 'json', separator: '\n' },
      },
      console: {
        type: 'console',
        layout: { type: 'pattern', pattern: '%d{ISO8601} [%p] [%c] %m' },
      },
    },
    categories: {
      default: {
        appenders: ['application', 'console'],
        level: config.log.level || 'INFO',
      },
      access: {
        appenders: ['access'],
        level: 'INFO',
      },
    },
  });

  const app = log4js.getLogger('application');
  const access = log4js.getLogger('access');

  if (config.log.traceRequests && config.log.level === 'TRACE') {
    app.trace('TRACE-level request logging enabled.');
  }

  app.info('Logger initialized with level:', config.log.level);

  return { app, access };
}

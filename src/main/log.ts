import path from 'node:path';
import log from 'electron-log/main';
import type { Logger } from './store.js';

/** Logging to `<app data>\logs\main.log` (English, §4.1: logs are not localized). */
export function initLog(userData: string): Logger & { dir: string } {
  const dir = path.join(userData, 'logs');
  log.transports.file.resolvePathFn = () => path.join(dir, 'main.log');
  log.transports.file.maxSize = 5 * 1024 * 1024;
  log.transports.console.level = process.env.NODE_ENV === 'production' ? false : 'info';
  log.errorHandler.startCatching({ showDialog: false });
  return {
    dir,
    info: (m) => log.info(m),
    warn: (m) => log.warn(m),
    error: (m) => log.error(m),
  };
}

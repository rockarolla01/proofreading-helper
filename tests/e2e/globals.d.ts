import type { Bridge } from '../../src/shared/ipc.js';

declare global {
  interface Window {
    epw: Bridge;
  }
}

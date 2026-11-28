import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { API_METHODS, channel, EVENT_NAMES, type Bridge, type Events } from '../shared/ipc.js';

const api: Record<string, unknown> = {};
for (const name of API_METHODS) api[name] = (...args: unknown[]) => ipcRenderer.invoke(channel(name), ...args);

const bridge = {
  ...api,
  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void {
    if (!(EVENT_NAMES as readonly string[]).includes(event)) throw new Error(`unknown event ${event}`);
    const wrapped = (_e: IpcRendererEvent, payload: Events[K]) => listener(payload);
    ipcRenderer.on(channel(event), wrapped);
    return () => ipcRenderer.removeListener(channel(event), wrapped);
  },
} as Bridge;

contextBridge.exposeInMainWorld('epw', bridge);

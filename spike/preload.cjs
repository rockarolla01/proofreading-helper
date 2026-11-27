const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('spike', {
  config: () => ipcRenderer.invoke('spike:config'),
  stats: () => ipcRenderer.invoke('spike:stats'),
  metrics: () => ipcRenderer.invoke('spike:metrics'),
  pdfSize: () => ipcRenderer.invoke('pdf:size'),
  pdfRead: (begin, end) => ipcRenderer.invoke('pdf:read', begin, end),
  benchDone: (result) => ipcRenderer.send('spike:bench-done', result),
  log: (line) => ipcRenderer.send('spike:log', String(line)),
});

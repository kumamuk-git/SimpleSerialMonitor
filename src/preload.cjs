const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('monitor', {
  listPorts: () => ipcRenderer.invoke('monitor:list-ports'),
  connect: (options) => ipcRenderer.invoke('monitor:connect', options),
  disconnect: () => ipcRenderer.invoke('monitor:disconnect'),
  send: (input) => ipcRenderer.invoke('monitor:send', input),
  sendControl: (code) => ipcRenderer.invoke('monitor:send-control', code),
  startLogging: () => ipcRenderer.invoke('monitor:start-logging'),
  stopLogging: () => ipcRenderer.invoke('monitor:stop-logging'),
  newWindow: () => ipcRenderer.invoke('monitor:new-window'),
  onEvent: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('monitor:event', listener);
    return () => ipcRenderer.removeListener('monitor:event', listener);
  }
});

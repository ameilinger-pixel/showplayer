const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopBridge', {
  ping: () => ipcRenderer.invoke('showplayer:ping'),
  pickAudio: () => ipcRenderer.invoke('showplayer:pick-audio'),
});

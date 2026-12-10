// Мост между интерфейсом и Electron-обёрткой. Песочница требует CommonJS и только ipcRenderer.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('storyworkshop', {
  isDataFolderSet: () => ipcRenderer.invoke('is-data-folder-set'),
  chooseDataFolder: () => ipcRenderer.invoke('choose-data-folder'),
  setTheme: (theme) => ipcRenderer.send('theme-changed', theme),
});

// Runs in every web page before the page's own code. Electron has no prompt():
// this asks the app instead, and holds the page until it is answered.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.executeInMainWorld({
  func: (ask) => { window.prompt = (message = '', value = '') => ask(String(message), String(value)); },
  args: [(message, value) => ipcRenderer.sendSync('page:prompt', message, value)],
});

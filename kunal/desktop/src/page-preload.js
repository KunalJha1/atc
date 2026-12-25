// Runs in every web page before the page's own code. Electron has no prompt():
// this asks the app instead, and holds the page until it is answered.
const { contextBridge, ipcRenderer } = require('electron');

// Where the scripts of design mode and React Grab tell the app something, under
// the names they know from the Mac. The page's own code can't see this.
const teller = (channel) => ({ postMessage: (message) => ipcRenderer.send(channel, message) });
globalThis.webkit = { messageHandlers: { cmuxDesignMode: teller('page:design'), cmuxReactGrab: teller('page:grab') } };

contextBridge.executeInMainWorld({
  func: (ask) => { window.prompt = (message = '', value = '') => ask(String(message), String(value)); },
  args: [(message, value) => ipcRenderer.sendSync('page:prompt', message, value)],
});

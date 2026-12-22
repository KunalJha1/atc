const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const send = (channel) => (...args) => ipcRenderer.send(channel, ...args);
const on = (channel) => (callback) => ipcRenderer.on(channel, (_event, ...args) => callback(...args));

contextBridge.exposeInMainWorld('host', {
  init: invoke('app:init'),
  saveSession: send('app:session'),
  saveZoom: send('app:zoom'),
  createTerminal: invoke('term:create'),
  write: send('term:write'),
  resize: send('term:resize'),
  kill: send('term:kill'),
  reportCwd: send('term:cwd'),
  cwd: invoke('term:cwd'),
  resolveMarkdown: invoke('md:resolve'),
  readMarkdown: invoke('md:read'),
  watchMarkdown: send('md:watch'),
  unwatchMarkdown: send('md:unwatch'),
  openUrl: send('open:url'),
  recent: invoke('recent:list'),
  addRecent: send('recent:add'),
  pickFolder: invoke('folder:pick'),
  branch: invoke('git:branch'),
  menu: invoke('menu'),
  confirm: invoke('confirm'),
  agents: invoke('agents:list'),
  readAgent: invoke('agents:read'),
  readClipboard: invoke('clip:read'),
  writeClipboard: send('clip:write'),
  notify: send('notify'),
  onData: on('term:data'),
  onExit: on('term:exit'),
  onMarkdownChanged: on('md:changed'),
  onFocusTab: on('tab:focus'),
});

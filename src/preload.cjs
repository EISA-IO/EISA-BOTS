// The only surface the sandboxed renderer can reach. Every call is a named,
// typed channel; the renderer never sees ipcRenderer itself.
'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

/** @type {import('./renderer/bridge.js').HydraBridge} */
const bridge = {
  init: () => ipcRenderer.invoke('app:init'),
  skills: () => ipcRenderer.invoke('skills:list'),
  tools: () => ipcRenderer.invoke('tools:status'),
  savings: () => ipcRenderer.invoke('tools:savings'),
  setHeadroom: (on) => ipcRenderer.invoke('tools:headroom', on),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  setFolder: (folder) => ipcRenderer.invoke('folder:set', folder),
  browseFolder: (from) => ipcRenderer.invoke('folder:browse', from),
  setDefaultAgent: (agent) => ipcRenderer.invoke('agent:default', agent),
  memory: () => ipcRenderer.invoke('app:memory'),
  hermesStatus: () => ipcRenderer.invoke('hermes:status'),
  hermesModels: () => ipcRenderer.invoke('hermes:models'),
  setHermesModel: (model) => ipcRenderer.invoke('hermes:setModel', model),
  setOpenRouterKey: (key) => ipcRenderer.invoke('hermes:setKey', key),
  createBot: (bot) => ipcRenderer.invoke('hermes:createBot', bot),
  setRenderer: (renderer) => ipcRenderer.invoke('app:renderer', renderer),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  writeClipboard: (text) => ipcRenderer.invoke('clipboard:write', text),
  pathForFile: (file) => webUtils.getPathForFile(file),

  agents: () => ipcRenderer.invoke('app:agents'),
  ollamaStatus: (start) => ipcRenderer.invoke('ollama:status', start),
  ollamaStop: () => ipcRenderer.invoke('ollama:stop'),
  ollamaPull: (name) => ipcRenderer.invoke('ollama:pull', name),
  ollamaCancel: (key) => ipcRenderer.invoke('ollama:cancel', key),
  ollamaDelete: (name) => ipcRenderer.invoke('ollama:delete', name),
  ollamaRename: (from, to) => ipcRenderer.invoke('ollama:rename', from, to),
  ollamaUnload: (name) => ipcRenderer.invoke('ollama:unload', name),
  ollamaFavorite: (name, on) => ipcRenderer.invoke('ollama:favorite', name, on),
  ollamaContext: (context) => ipcRenderer.invoke('ollama:context', context),
  ollamaThinking: (level) => ipcRenderer.invoke('ollama:thinking', level),
  ollamaExclusive: (on) => ipcRenderer.invoke('ollama:exclusive', on),
  ollamaStopOthers: () => ipcRenderer.invoke('ollama:stopOthers'),
  onOllamaProgress: (listener) => { ipcRenderer.on('ollama:progress', (_event, progress) => listener(progress)); },
  openclawStatus: () => ipcRenderer.invoke('openclaw:status'),
  openclawSetup: () => ipcRenderer.invoke('openclaw:setup'),
  openclawGateway: (on) => ipcRenderer.invoke('openclaw:gateway', on),
  openclawModel: (model) => ipcRenderer.invoke('openclaw:model', model),
  openclawAutostart: (on) => ipcRenderer.invoke('openclaw:autostart', on),
  openclawDashboard: () => ipcRenderer.invoke('openclaw:dashboard'),
  openclawAgent: (name) => ipcRenderer.invoke('openclaw:agent', name),
  messaging: (op, request) => ipcRenderer.invoke('messaging', op, request),

  saveWorkspace: (workspace) => ipcRenderer.invoke('workspace:save', workspace),
  spawn: (request) => ipcRenderer.invoke('pty:spawn', request),
  attach: (id) => ipcRenderer.invoke('pty:attach', id),
  write: (id, data) => ipcRenderer.send('pty:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  ack: (id, bytes) => ipcRenderer.send('pty:ack', id, bytes),
  kill: (id) => ipcRenderer.send('pty:kill', id),
  onData: (listener) => { ipcRenderer.on('pty:data', (_event, id, data) => listener(id, data)); },
  onExit: (listener) => { ipcRenderer.on('pty:exit', (_event, id, code) => listener(id, code)); },
};

contextBridge.exposeInMainWorld('hydra', bridge);

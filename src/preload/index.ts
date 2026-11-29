import { contextBridge, ipcRenderer } from 'electron';
import type { HomeAgentBridge } from '../shared/bridge';
const bridge: HomeAgentBridge = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: settings => ipcRenderer.invoke('settings:save', settings),
  testProvider: profile => ipcRenderer.invoke('settings:test', profile),
  listModels: connection => ipcRenderer.invoke('settings:models', connection),
  listConversations: () => ipcRenderer.invoke('conversations:list'),
  createConversation: () => ipcRenderer.invoke('conversations:create'),
  getConversation: id => ipcRenderer.invoke('conversations:get', id),
  deleteConversation: id => ipcRenderer.invoke('conversations:delete', id),
  sendMessage: (message, id) => ipcRenderer.invoke('agent:send', message, id),
  selectLocation: (candidate, id) => ipcRenderer.invoke('agent:select', candidate, id),
  refreshWeather: id => ipcRenderer.invoke('agent:refresh', id),
  cancel: id => ipcRenderer.invoke('agent:cancel', id),
  onProgress: listener => { const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value); ipcRenderer.on('agent:progress', handler); return () => ipcRenderer.removeListener('agent:progress', handler); }
};
contextBridge.exposeInMainWorld('homeAgent', bridge);

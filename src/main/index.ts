import { app, BrowserWindow, ipcMain, net, protocol, safeStorage, session, shell } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { SettingsStore } from './settings';
import { ConversationManager, ConversationStore } from './conversations';
import { WeatherAgent } from '../agent/agent';
import { listProviderModels, redactError, testProvider } from '../agent/provider';
import { connectWeatherTools } from '../mcp/client';

protocol.registerSchemesAsPrivileged([{ scheme: 'homeagent', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
app.setName('Home Agent');
let mainWindow: BrowserWindow | null = null;
let conversationManager: ConversationManager | undefined;
let closeTools: (() => Promise<void>) | undefined;
const devURL = process.env.HOME_AGENT_DEV_URL === 'http://127.0.0.1:5173' ? process.env.HOME_AGENT_DEV_URL : undefined;

async function start() {
  const directory = app.getPath('userData'); mkdirSync(directory, { recursive: true });
  const configPath = join(directory, 'settings.json');
  const store = new SettingsStore({ read: () => existsSync(configPath) ? readFileSync(configPath, 'utf8') : undefined, write: data => { const temporary = `${configPath}.tmp`; writeFileSync(temporary, data, { mode: 0o600 }); renameSync(temporary, configPath); }, encryption: { available: () => safeStorage.isEncryptionAvailable(), encrypt: value => safeStorage.encryptString(value), decrypt: value => safeStorage.decryptString(value) } });
  const tools = await connectWeatherTools(); closeTools = tools.close;
  const historyPath = join(directory, 'conversations.json');
  const history = new ConversationStore({ read: () => existsSync(historyPath) ? readFileSync(historyPath, 'utf8') : undefined, write: data => { const temporary = `${historyPath}.tmp`; writeFileSync(temporary, data, { mode: 0o600 }); renameSync(temporary, historyPath); } });
  const conversations = new ConversationManager(history, {
    getSettings: () => store.privateSettings(),
    makeAgent: chat => new WeatherAgent(tools, { history: chat.messages, ...(chat.result ? { initialWeather: { result: chat.result, intent: chat.intent ?? (chat.result.requestedDate === chat.result.current.time.slice(0, 10) ? 'current' : 'forecast') } } : {}) }),
    onProgress: (conversationId, progress) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agent:progress', { ...progress, conversationId }); }
  });
  conversationManager = conversations;
  const rendererRoot = resolve(__dirname, '../renderer');
  protocol.handle('homeagent', request => {
    const url = new URL(request.url);
    if (url.hostname !== 'app') return new Response('Not found', { status: 404 });
    const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = resolve(rendererRoot, `.${pathname}`);
    if (!file.startsWith(rendererRoot + sep)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const csp = "default-src 'self'; script-src 'self'" + (devURL ? " 'unsafe-inline'" : '') + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'" + (devURL ? ' ws://127.0.0.1:5173' : '') + "; font-src 'self'; object-src 'none'; base-uri 'self'; frame-src 'none'";
    callback({ responseHeaders: { ...details.responseHeaders, ...(details.url.startsWith('homeagent:') || details.url.startsWith(devURL ?? 'homeagent:') ? { 'Content-Security-Policy': [csp] } : {}) } });
  });
  // The OSM tile policy permits native apps without an HTTP referer. Identify
  // this app explicitly while retaining Chromium's normal HTTP tile cache.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://tile.openstreetmap.org/*'] }, (details, callback) => callback({ requestHeaders: { ...details.requestHeaders, 'User-Agent': 'HomeAgent/1.0 (Electron desktop weather map)' } }));
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  function handle(channel: string, action: (...args: any[]) => unknown) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || !(event.senderFrame.url.startsWith('homeagent://app/') || (devURL && event.senderFrame.url.startsWith(`${devURL}/`)))) throw new Error('Untrusted request.');
      try { return await action(...args); } catch (error) { throw new Error(redactError(error, store.privateSettings().providers.map(p => p.apiKey ?? ''))); }
    });
  }
  handle('settings:get', () => store.publicSettings());
  handle('settings:save', input => { if (conversations.busy) throw new Error('Cancel the current request before changing settings.'); return store.save(input); });
  handle('settings:test', input => testProvider(store.profileForTest(input)));
  handle('settings:models', input => listProviderModels(store.connectionForModels(input)));
  const conversationId = z.string().min(1).max(120);
  handle('conversations:list', () => history.list());
  handle('conversations:create', () => history.create());
  handle('conversations:get', id => conversations.open(conversationId.parse(id)));
  handle('conversations:delete', id => conversations.remove(conversationId.parse(id)));
  handle('agent:send', (message, id) => conversations.send(conversationId.parse(id), z.string().trim().min(1).max(4000).parse(message)));
  handle('agent:select', (candidate, id) => conversations.select(conversationId.parse(id), z.string().min(1).max(120).parse(candidate)));
  handle('agent:refresh', id => conversations.refresh(conversationId.parse(id)));
  handle('agent:cancel', id => conversations.cancel(conversationId.parse(id)));
  createWindow();
  function createWindow() {
    mainWindow = new BrowserWindow({ width: 1440, height: 960, minWidth: 760, minHeight: 650, title: 'Home Agent', backgroundColor: '#faf8f3', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 24 }, webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => { if (['https://www.openstreetmap.org/copyright', 'https://leafletjs.com', 'https://open-meteo.com/'].includes(url.replace(/\/$/, '')) || url === 'https://open-meteo.com/') void shell.openExternal(url); return { action: 'deny' }; });
    mainWindow.webContents.on('will-navigate', event => event.preventDefault());
    mainWindow.on('closed', () => { conversations.cancelAll(); mainWindow = null; });
    void mainWindow.loadURL(devURL ?? 'homeagent://app/');
  }
  app.on('activate', () => { if (!mainWindow) createWindow(); });
}
app.whenReady().then(start).catch(error => { console.error('Home Agent failed to start:', redactError(error)); app.quit(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { conversationManager?.cancelAll(); void closeTools?.(); });

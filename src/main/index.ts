import { app, BrowserWindow, ipcMain, net, protocol, safeStorage, session, shell } from 'electron';
import { mkdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PythonBackend } from './backend';

protocol.registerSchemesAsPrivileged([{ scheme: 'homeagent', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
app.setName('Home Agent');
let mainWindow: BrowserWindow | null = null;
let backend: PythonBackend | undefined;
let quitting = false;
const devURL = process.env.HOME_AGENT_DEV_URL === 'http://127.0.0.1:5173' ? process.env.HOME_AGENT_DEV_URL : undefined;

async function start() {
  const directory = app.getPath('userData'); mkdirSync(directory, { recursive: true });
  const project = app.getAppPath();
  backend = new PythonBackend({
    command: app.isPackaged ? join(process.resourcesPath, 'python-backend/home-agent-backend') : join(project, '.venv/bin/python'),
    args: [...(app.isPackaged ? [] : [join(project, 'python/backend_entry.py')]), '--data-dir', directory],
    crypto: (operation, value) => {
      if (operation === 'available') return safeStorage.isEncryptionAvailable();
      if (typeof value !== 'string' || value.length > 100000) throw new Error('Invalid native storage request.');
      if (operation === 'encrypt') return safeStorage.encryptString(value).toString('base64');
      if (operation === 'decrypt') return safeStorage.decryptString(Buffer.from(value, 'base64'));
      throw new Error('Unsupported native storage operation.');
    },
    onProgress: value => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agent:progress', value); }
  });
  await backend.request('settings:get');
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
  const channels = ['settings:get', 'settings:save', 'settings:test', 'settings:models', 'conversations:list', 'conversations:create', 'conversations:get', 'conversations:delete', 'agent:send', 'agent:select', 'agent:refresh', 'agent:cancel'];
  for (const channel of channels) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || !(event.senderFrame.url.startsWith('homeagent://app/') || (devURL && event.senderFrame.url.startsWith(`${devURL}/`)))) throw new Error('Untrusted request.');
      return backend!.request(channel, args);
    });
  }
  createWindow();
  function createWindow() {
    mainWindow = new BrowserWindow({ width: 1440, height: 960, minWidth: 760, minHeight: 650, title: 'Home Agent', backgroundColor: '#faf8f3', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 24 }, webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => { if (['https://www.openstreetmap.org/copyright', 'https://leafletjs.com', 'https://open-meteo.com/'].includes(url.replace(/\/$/, '')) || url === 'https://open-meteo.com/') void shell.openExternal(url); return { action: 'deny' }; });
    mainWindow.webContents.on('will-navigate', event => event.preventDefault());
    mainWindow.on('closed', () => { void backend?.request('agent:cancel_all').catch(() => {}); mainWindow = null; });
    void mainWindow.loadURL(devURL ?? 'homeagent://app/');
  }
  app.on('activate', () => { if (!mainWindow) createWindow(); });
}
app.whenReady().then(start).catch(() => { console.error('Home Agent failed to start. Check the Python backend installation.'); app.quit(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', event => {
  if (quitting || !backend) return;
  event.preventDefault(); quitting = true;
  void backend.close().finally(() => app.quit());
});

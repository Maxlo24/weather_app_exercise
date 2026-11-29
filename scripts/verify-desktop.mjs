import { _electron as electron } from 'playwright';
import { mkdtemp, mkdir, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronBinary from 'electron';
const packaged = process.argv.includes('--packaged');
const development = process.argv.includes('--dev');
const outputDirectories = packaged ? await readdir('release') : [];
const bundleDirectory = outputDirectories.find(name => name.startsWith('mac'));
if (packaged && !bundleDirectory) throw new Error('Run npm run build:mac first.');
const executablePath = packaged ? join(process.cwd(), 'release', bundleDirectory, 'Home Agent.app/Contents/MacOS/Home Agent') : electronBinary;
const dataDirectory = await mkdtemp(join(tmpdir(), 'home-agent-verify-'));
const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE; delete environment.HOME_AGENT_DEV_URL;
if (development) environment.HOME_AGENT_DEV_URL = 'http://127.0.0.1:5173';
const application = await electron.launch({ executablePath, args: [...(packaged ? [] : ['.']), `--user-data-dir=${dataDirectory}`], env: environment, timeout: 30000 });
try {
  const window = await application.firstWindow(); const errors = []; window.on('pageerror', error => errors.push(error.message));
  await window.getByRole('heading', { name: 'Ask anything to your home agent' }).waitFor();
  const bridgeState = await window.evaluate(async () => ({ url: location.href, settings: await window.homeAgent.getSettings(), nodeExposed: typeof window.require !== 'undefined' }));
  if (bridgeState.nodeExposed || bridgeState.settings.providers.some(profile => profile.apiKey)) throw new Error('Unsafe renderer boundary.');
  if (bridgeState.url !== (development ? 'http://127.0.0.1:5173/' : 'homeagent://app/')) throw new Error('Renderer did not load from the expected application origin.');
  await window.getByRole('button', { name: 'Settings', exact: true }).click();
  await window.getByRole('dialog').waitFor();
  await window.getByRole('button', { name: /Fahrenheit/ }).click();
  await window.getByRole('button', { name: 'Save settings' }).click();
  await window.getByRole('dialog').waitFor({ state: 'hidden' });
  const saved = await window.evaluate(() => window.homeAgent.getSettings());
  if (saved.units !== 'imperial') throw new Error('Settings did not persist across IPC.');
  await mkdir('artifacts', { recursive: true });
  await window.screenshot({ path: `artifacts/${packaged ? 'packaged' : 'desktop'}-welcome.png` });
  // Confirms the on-disk boundary as well as the renderer's saved state.
  const persisted = JSON.parse(await readFile(join(dataDirectory, 'settings.json'), 'utf8'));
  if (persisted.settings.units !== 'imperial' || errors.length) throw new Error(errors.join('\n') || 'Settings persistence failed.');
  console.log(`${packaged ? 'Packaged' : development ? 'Development' : 'Built'} desktop smoke test passed: expected origin, secure preload/IPC, default provider, modal, and persisted units.`);
} finally { await application.close(); }

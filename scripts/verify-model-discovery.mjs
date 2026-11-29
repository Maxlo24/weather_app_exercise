import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electronBinary from 'electron';

// This local fixture exercises the real renderer -> preload -> main -> HTTP path.
// It never reads the user's saved settings or uses a live provider credential.
const fixtureKey = 'fixture-model-discovery-key';
const requests = [];
const provider = createServer(async (request, response) => {
  requests.push({ method: request.method, url: request.url, authenticated: request.headers.authorization === `Bearer ${fixtureKey}` });
  response.setHeader('Content-Type', 'application/json');
  if (request.headers.authorization && request.headers.authorization !== `Bearer ${fixtureKey}`) { response.writeHead(401); response.end('{"error":"invalid fixture credential"}'); return; }
  if (request.method === 'GET' && request.url === '/v1/models') {
    response.end(JSON.stringify({ data: [{ id: 'fixture-chat-a' }, { id: 'fixture-chat-b', name: 'Fixture Chat B' }, { id: 'fixture-embedding', capabilities: { completion_chat: false, function_calling: false } }] })); return;
  }
  if (request.method === 'POST' && request.url === '/v1/chat/completions') {
    let body = ''; for await (const chunk of request) body += chunk;
    if (JSON.parse(body).model !== 'fixture-chat-b') { response.writeHead(400); response.end('{}'); return; }
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'fixture01', type: 'function', function: { name: 'connection_check', arguments: '{"ok":true}' } }] } }] })); return;
  }
  response.writeHead(404); response.end('{}');
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const baseURL = `http://127.0.0.1:${provider.address().port}/v1`;
const packaged = process.argv.includes('--packaged');
const bundleDirectory = packaged ? (await readdir('release')).find(name => name.startsWith('mac')) : undefined;
const executablePath = packaged ? join(process.cwd(), 'release', bundleDirectory, 'Home Agent.app/Contents/MacOS/Home Agent') : electronBinary;
const dataDirectory = await mkdtemp(join(tmpdir(), 'home-agent-models-'));
const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE; delete environment.HOME_AGENT_DEV_URL;
let application;
try {
  application = await electron.launch({ executablePath, args: [...(packaged ? [] : ['.']), `--user-data-dir=${dataDirectory}`], env: environment, timeout: 30000 });
  const window = await application.firstWindow();
  await window.getByRole('button', { name: 'Settings', exact: true }).click();
  await window.getByLabel('Base URL', { exact: true }).fill(baseURL);
  await window.getByLabel('API key', { exact: true }).fill('invalid-fixture-key');
  await window.getByRole('button', { name: 'Connect & load models' }).click();
  await window.getByRole('status').filter({ hasText: 'Provider authentication failed.' }).waitFor();
  await window.getByLabel('API key', { exact: true }).fill(fixtureKey);
  await window.getByRole('button', { name: 'Connect & load models' }).click();
  await window.getByRole('option', { name: 'Fixture Chat B (fixture-chat-b)', exact: true }).waitFor({ state: 'attached' });
  if (!await window.getByRole('option', { name: /fixture-embedding/ }).isDisabled()) throw new Error('Unsupported model must be disabled.');
  await window.getByRole('combobox', { name: 'Model', exact: true }).selectOption('fixture-chat-b');
  await window.getByRole('button', { name: 'Test connection' }).click();
  await window.getByText('Connected. Authentication, model access, and tool calling work.', { exact: true }).waitFor();
  if (!requests.some(r => r.method === 'GET' && r.authenticated) || !requests.some(r => r.method === 'POST' && r.authenticated)) throw new Error('Discovery and test did not use the supplied credentials.');
  const unchanged = await window.evaluate(() => window.homeAgent.getSettings());
  if (unchanged.providers[0].baseURL === baseURL || unchanged.providers[0].apiKey) throw new Error('Unsaved discovery settings leaked or were persisted.');
  await mkdir('artifacts', { recursive: true });
  await window.screenshot({ path: `artifacts/${packaged ? 'packaged-' : ''}model-discovery.png` });
  // Loopback servers may be keyless. Save only the model/URL/units so this check
  // does not create a keychain item or persist even the fixture credential.
  await window.getByLabel('API key', { exact: true }).fill('');
  await window.getByRole('button', { name: 'Connect & load models' }).click();
  await window.getByRole('option', { name: 'Fixture Chat B (fixture-chat-b)', exact: true }).waitFor({ state: 'attached' });
  await window.getByRole('combobox', { name: 'Model', exact: true }).selectOption('fixture-chat-b');
  await window.getByRole('button', { name: /Fahrenheit/ }).click();
  await window.getByRole('button', { name: 'Save settings' }).click();
  await window.getByRole('dialog').waitFor({ state: 'hidden' });
  const saved = JSON.parse(await readFile(join(dataDirectory, 'settings.json'), 'utf8'));
  if (saved.settings.providers[0].model !== 'fixture-chat-b' || saved.settings.units !== 'imperial' || JSON.stringify(saved).includes(fixtureKey)) throw new Error('Selected model/settings did not persist correctly.');
  console.log(`${packaged ? 'Packaged' : 'Built'} model discovery passed: URL/key first, authentication errors, real authenticated GET /models, model selection, tool test, and saved model.`);
} finally { await application?.close(); await new Promise(resolve => provider.close(resolve)); }

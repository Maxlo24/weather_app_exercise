import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import electronBinary from 'electron';

const requests = [];
let delayed;
const provider = createServer(async (request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (request.url !== '/v1/chat/completions') { response.writeHead(404); response.end('{}'); return; }
  let body = ''; for await (const chunk of request) body += chunk;
  const input = JSON.parse(body); requests.push(input);
  const last = input.messages.filter(message => message.role === 'user').at(-1)?.content;
  const answer = () => response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify({ status: last === 'Tokyo trip' ? 'needs_location' : 'needs_date' }) } }] }));
  if (last === 'Long request') { delayed = answer; return; }
  answer();
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const baseURL = `http://127.0.0.1:${provider.address().port}/v1`;
const packaged = process.argv.includes('--packaged');
const directory = packaged ? (await readdir('release')).find(name => name.startsWith('mac')) : undefined;
const executablePath = packaged ? join(process.cwd(), 'release', directory, 'Home Agent.app/Contents/MacOS/Home Agent') : electronBinary;
const dataDirectory = await mkdtemp(join(tmpdir(), 'home-agent-conversations-'));
const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE; delete environment.HOME_AGENT_DEV_URL;
let application;
async function launch() {
  application = await electron.launch({ executablePath, args: [...(packaged ? [] : ['.']), `--user-data-dir=${dataDirectory}`], env: environment, timeout: 30000 });
  const window = await application.firstWindow();
  await window.getByRole('heading', { name: 'Ask anything to your home agent' }).waitFor();
  return window;
}
async function send(window, text, wait = true) {
  await window.getByRole('textbox', { name: 'Message' }).fill(text);
  await window.getByRole('button', { name: 'Send message' }).click();
  if (wait) await window.getByRole('button', { name: 'Send message' }).waitFor();
}
function context(request) { return request.messages.filter(message => message.role !== 'system').map(message => message.content).join('\n'); }
try {
  let window = await launch();
  await window.evaluate(async url => {
    const settings = await window.homeAgent.getSettings();
    settings.providers = [{ id: 'fixture', name: 'Local fixture', type: 'custom', baseURL: url, model: 'conversation-fixture', apiKey: '' }];
    settings.activeProviderId = 'fixture'; await window.homeAgent.saveSettings(settings);
  }, baseURL);
  await window.reload(); await window.getByRole('button', { name: 'Send message' }).waitFor();
  await send(window, 'Paris trip');
  await window.getByRole('link', { name: 'Home Agent', exact: true }).click();
  await window.getByRole('heading', { name: 'Ask anything to your home agent' }).waitFor();
  await window.getByRole('button', { name: 'Open conversation: Paris trip' }).waitFor();
  await mkdir('artifacts', { recursive: true });
  await window.screenshot({ path: `artifacts/${packaged ? 'packaged-' : ''}conversation-home.png` });
  await window.getByRole('button', { name: 'New conversation', exact: true }).click();
  await send(window, 'Tokyo trip');
  if (context(requests[1]).includes('Paris trip')) throw new Error('A new conversation reused another chat context.');
  await window.getByRole('button', { name: 'Conversations', exact: true }).click();
  let drawer = window.getByRole('dialog', { name: 'Conversations' });
  await drawer.getByRole('button', { name: 'Open conversation: Paris trip' }).waitFor();
  await window.screenshot({ path: `artifacts/${packaged ? 'packaged-' : ''}conversation-list.png` });
  await drawer.getByRole('button', { name: 'Open conversation: Paris trip' }).click();
  await window.locator('.messages .message-content').getByText('Paris trip', { exact: true }).waitFor();
  await send(window, 'And tomorrow?');
  if (!context(requests[2]).includes('Paris trip') || context(requests[2]).includes('Tokyo trip')) throw new Error('Reopened conversation has the wrong context.');
  await application.close(); application = undefined;
  window = await launch();
  await window.getByRole('button', { name: 'Open conversation: Paris trip' }).click();
  await window.locator('.messages .message-content').getByText('And tomorrow?', { exact: true }).waitFor();
  await send(window, 'After restart');
  if (!context(requests[3]).includes('Paris trip') || context(requests[3]).includes('Tokyo trip')) throw new Error('Conversation context did not survive restart.');
  await window.getByRole('button', { name: 'Conversations', exact: true }).click();
  drawer = window.getByRole('dialog', { name: 'Conversations' });
  await drawer.getByRole('button', { name: 'Delete conversation: Tokyo trip' }).click();
  await drawer.getByRole('button', { name: 'Open conversation: Tokyo trip' }).waitFor({ state: 'detached' });
  await drawer.getByRole('button', { name: 'Delete conversation: Paris trip' }).click();
  await window.getByRole('heading', { name: 'Ask anything to your home agent' }).waitFor();
  const empty = JSON.parse(await readFile(join(dataDirectory, 'conversations.json'), 'utf8'));
  if (empty.conversations.length) throw new Error('Deleted conversations remain on disk.');
  await send(window, 'Long request', false);
  await window.getByRole('button', { name: 'Cancel request' }).waitFor();
  // Wait for the local provider boundary, without a fixed sleep.
  for (let attempt = 0; !delayed && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  if (!delayed) throw new Error('Delayed request did not reach the provider.');
  await window.getByRole('link', { name: 'Home Agent', exact: true }).click();
  await send(window, 'Fresh conversation'); delayed();
  if (context(requests.at(-1)).includes('Long request')) throw new Error('Canceled context leaked into a new conversation.');
  await window.locator('.messages .message-content').getByText('Fresh conversation', { exact: true }).waitFor();
  const history = await window.evaluate(() => window.homeAgent.listConversations());
  const long = history.find(chat => chat.title === 'Long request');
  await window.evaluate(id => window.homeAgent.deleteConversation(id), long.id);
  await application.close(); application = undefined;
  window = await launch();
  await window.getByRole('button', { name: 'Open conversation: Fresh conversation' }).waitFor();
  if (await window.getByRole('button', { name: /Open conversation: (Paris trip|Tokyo trip|Long request)/ }).count()) throw new Error('A deleted conversation returned after restart.');
  console.log(`${packaged ? 'Packaged' : 'Built'} conversation checks passed: logo/home, fresh context, reopen, local restart persistence, deletion, and cancellation isolation.`);
} finally { await application?.close(); provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve)); }

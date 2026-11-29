import { chromium } from 'playwright';
import { createServer } from 'vite';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';

await mkdir('artifacts', { recursive: true });
await build({ stdin: { contents: "export { normalizeWeather } from './src/shared/weather'; export { paris, weatherFixture } from './tests/fixtures';", resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'cjs', outfile: 'artifacts/ui-fixture.cjs' });
const { normalizeWeather, paris, weatherFixture } = createRequire(import.meta.url)('../artifacts/ui-fixture.cjs');
const result = normalizeWeather(weatherFixture(), paris, 'metric', { relative: 1 }, new Date('2026-11-29T09:15:00Z'));
const server = await createServer({ server: { host: '127.0.0.1', port: 5174, strictPort: true } }); await server.listen();
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ result }) => {
    let settings = { providers: [{ id: 'mistral', name: 'Mistral', type: 'mistral', baseURL: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', hasKey: true }], activeProviderId: 'mistral', units: 'metric', credentialStorage: 'encrypted' };
    const weather = { kind: 'weather', result, intent: 'rain', text: `${result.location.label} · 2026-11-30 (Europe/Paris)\n\nRain forecast: 80% precipitation probability; 2.4 mm total precipitation. This is a forecast and may change.\n\nSource: Open-Meteo · Retrieved 2026-11-29 09:15 UTC` };
    const conversations = new Map();
    window.homeAgent = {
      listConversations: async () => [],
      createConversation: async () => { const chat = { id: crypto.randomUUID(), title: 'New conversation', messages: [], result: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; conversations.set(chat.id, chat); return chat; },
      getConversation: async id => conversations.get(id), deleteConversation: async id => { conversations.delete(id); },
      getSettings: async () => settings, saveSettings: async value => settings = value, listModels: async () => [{ id: 'mistral-small-latest', name: 'Mistral Small', supportsTools: true, supportsChat: true }, { id: 'mistral-large-latest', name: 'Mistral Large', supportsTools: true, supportsChat: true }, { id: 'mistral-embed', supportsChat: false, supportsTools: false }], testProvider: async () => 'Connected. Authentication, model access, and tool calling work.', sendMessage: async text => {
      if (text.includes('Springfield')) return { kind: 'clarification', text: 'Which location did you mean?', candidates: [{ ...result.location, id: 'springfield-il', name: 'Springfield', label: 'Springfield, Illinois, United States' }, { ...result.location, id: 'springfield-ma', name: 'Springfield', label: 'Springfield, Massachusetts, United States' }] };
      if (text.includes('failure')) throw new Error('Open-Meteo timed out. Check your connection and retry.');
      return weather;
    }, selectLocation: async () => weather, cancel: async () => {}, onProgress: () => () => {} };
  }, { result });
  await page.goto('http://127.0.0.1:5174');
  await page.getByRole('heading', { name: 'Ask anything to your home agent' }).waitFor();
  await page.screenshot({ path: 'artifacts/welcome.png', fullPage: true });
  await page.getByRole('textbox', { name: 'Message' }).fill('Will it rain in Paris tomorrow?'); await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByRole('heading', { name: 'Current conditions' }).waitFor();
  await page.locator('.leaflet-tile-loaded').first().waitFor({ timeout: 15000 }).catch(() => {});
  await page.screenshot({ path: 'artifacts/weather.png', fullPage: true });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  const dialogBounds = await page.getByRole('dialog').boundingBox();
  if (Math.abs(dialogBounds.x + dialogBounds.width / 2 - 720) > 3 || dialogBounds.y < 15) throw new Error('Settings dialog must be centered within the viewport.');
  await page.getByRole('button', { name: 'Connect & load models' }).click();
  await page.getByRole('option', { name: 'Mistral Large (mistral-large-latest)', exact: true }).waitFor({ state: 'attached' });
  await page.getByRole('combobox', { name: 'Model', exact: true }).selectOption('mistral-large-latest');
  await page.getByRole('button', { name: 'Test connection' }).click();
  await page.getByText('Connected. Authentication, model access, and tool calling work.').waitFor();
  await page.screenshot({ path: 'artifacts/settings.png', fullPage: true });
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.getByRole('textbox', { name: 'Message' }).fill('Weather in Springfield'); await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByRole('button', { name: /Springfield, Illinois/ }).waitFor();
  await page.screenshot({ path: 'artifacts/clarification.png', fullPage: true });
  await page.setViewportSize({ width: 780, height: 1000 });
  await page.waitForFunction(() => { const messages = document.querySelector('.messages'); return window.scrollY === 0 && messages.scrollHeight - messages.clientHeight - messages.scrollTop < 3; }, undefined, { timeout: 3000 });
  if (await page.locator('.toolbar').count() !== 1) throw new Error('Unexpected duplicate application layout.');
  await page.screenshot({ path: 'artifacts/narrow.png', fullPage: false });
  await page.getByRole('textbox', { name: 'Message' }).fill('failure'); await page.getByRole('button', { name: 'Send message' }).click();
  await page.getByText('Open-Meteo timed out. Check your connection and retry.').waitFor();
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('UI checks passed: welcome, weather, settings/test, clarification, narrow layout, and error state. Screenshots in artifacts/.');
} finally { await browser.close(); await server.close(); }

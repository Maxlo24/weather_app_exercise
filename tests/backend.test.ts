import { expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PythonBackend } from '../src/main/backend';

it('runs the Python worker through private pipes and preserves safe settings/history', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'home-agent-python-'));
  const backend = new PythonBackend({ command: resolve('.venv/bin/python'), args: [resolve('python/backend_entry.py'), '--data-dir', directory], crypto: async (operation, value) => operation === 'available' ? true : operation === 'encrypt' ? Buffer.from(`encrypted:${value}`).toString('base64') : Buffer.from(String(value), 'base64').toString().slice(10) });
  try {
    const settings = await backend.request('settings:get');
    settings.providers[0].apiKey = 'private-test-key';
    const saved = await backend.request('settings:save', [settings]);
    expect(saved.providers[0].apiKey).toBeUndefined();
    expect(saved.providers[0].hasKey).toBe(true);
    expect(await readFile(join(directory, 'settings.json'), 'utf8')).not.toContain('private-test-key');
    const chat = await backend.request('conversations:create');
    expect((await backend.request('conversations:get', [chat.id])).messages).toEqual([]);
    await backend.request('conversations:delete', [chat.id]);
    await expect(backend.request('conversations:get', [chat.id])).rejects.toThrow(/no longer exists/);
  } finally { await backend.close(); }
});

it('rejects pending requests when a live worker closes its response pipe', async () => {
  const backend = new PythonBackend({ command: process.execPath, args: ['-e', `process.stdout.write('{"event":"ready"}\\n'); process.stdin.once('data', () => process.stdout.end()); setInterval(() => {}, 1000);`], crypto: async () => false });
  try {
    const response = await Promise.race([backend.request('settings:get').then(() => 'unexpected result', error => error.message), new Promise(resolve => setTimeout(() => resolve('still pending'), 1000))]);
    expect(response).toMatch(/disconnected|stopped/i);
  } finally { await backend.close(); }
});

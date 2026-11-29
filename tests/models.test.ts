import { describe, expect, it } from 'vitest';
import { listProviderModels, modelsEndpoint, providerEndpoint } from '../src/agent/provider';

describe('authenticated provider model discovery', () => {
  it.each([
    ['https://api.mistral.ai', 'https://api.mistral.ai/v1/models'],
    ['https://example.com/gateway/v1/', 'https://example.com/gateway/v1/models'],
    ['http://127.0.0.1:1234/v1/chat/completions', 'http://127.0.0.1:1234/v1/models'],
    ['https://example.com/v1/models', 'https://example.com/v1/models'],
    ['https://example.com/models', 'https://example.com/models'],
    ['https://example.com/chat/completions/', 'https://example.com/models']
  ])('uses the correct models endpoint for %s', (url, expected) => {
    expect(modelsEndpoint(url)).toBe(expected);
    expect(providerEndpoint(url)).toBe(expected.replace(/models$/, 'chat/completions'));
  });
  it('lists real returned IDs without needing a model, deduplicates and exposes known capability limits', async () => {
    let request: { url: string; init?: RequestInit } | undefined;
    const models = await listProviderModels({ baseURL: 'https://example.com/v1', apiKey: 'fixture-key' }, { fetch: async (url, init) => {
      request = { url: String(url), init };
      return new Response(JSON.stringify({ object: 'list', data: [{ id: 'zeta' }, { id: 'alpha', name: 'Alpha', capabilities: { completion_chat: true, function_calling: true } }, { id: 'alpha' }, { id: 'embedding', capabilities: { completion_chat: false, function_calling: false } }] }));
    } });
    expect(request?.url).toBe('https://example.com/v1/models');
    expect(request?.init?.method).toBe('GET');
    expect(new Headers(request?.init?.headers).get('Authorization')).toBe('Bearer fixture-key');
    expect(models.map(m => m.id)).toEqual(['alpha', 'embedding', 'zeta']);
    expect(models[0]).toMatchObject({ name: 'Alpha', supportsChat: true, supportsTools: true });
    expect(models[1]).toMatchObject({ supportsChat: false, supportsTools: false });
    expect(models[2].supportsTools).toBeUndefined();
  });
  it('rejects missing remote credentials without making a request, and permits keyless loopback servers', async () => {
    let calls = 0;
    const fake: typeof fetch = async () => { calls++; return new Response('{"data":[{"id":"local-model"}]}'); };
    await expect(listProviderModels({ baseURL: 'https://example.com/v1' }, { fetch: fake })).rejects.toThrow(/API key/);
    expect(calls).toBe(0);
    expect(await listProviderModels({ baseURL: 'http://localhost:1234/v1' }, { fetch: fake })).toEqual([{ id: 'local-model' }]);
  });
  it('explains failed authentication and unsupported discovery without exposing response bodies or keys', async () => {
    const connection = { baseURL: 'https://example.com/v1', apiKey: 'fixture-secret' };
    const denied = await listProviderModels(connection, { fetch: async () => new Response('fixture-secret', { status: 401 }) }).catch(error => error.message);
    expect(denied).toMatch(/authentication/i); expect(denied).not.toContain('fixture-secret');
    await expect(listProviderModels(connection, { fetch: async () => new Response('', { status: 404 }) })).rejects.toThrow(/manually|model list/i);
  });
  it('reports empty and malformed model lists clearly', async () => {
    const connection = { baseURL: 'http://localhost:1234/v1' };
    await expect(listProviderModels(connection, { fetch: async () => new Response('{"data":[]}') })).rejects.toThrow(/no models/i);
    await expect(listProviderModels(connection, { fetch: async () => new Response('{"data":[{"id":null}]}') })).rejects.toThrow(/invalid/i);
    await expect(listProviderModels(connection, { fetch: async () => new Response('not json') })).rejects.toThrow(/invalid/i);
  });
});

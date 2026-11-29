import { describe, expect, it } from 'vitest';
import { SettingsStore } from '../src/main/settings';
import type { Settings } from '../src/shared/types';
const base: Settings = { activeProviderId: 'one', units: 'metric', providers: [{ id: 'one', name: 'Mistral', type: 'mistral', baseURL: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', apiKey: 'sensitive-key' }] };
function setup(encrypted = true) {
  let disk = '';
  const options = { read: () => disk || undefined, write: (value: string) => { disk = value; }, encryption: { available: () => encrypted, encrypt: (value: string) => Buffer.from(`encrypted:${value}`), decrypt: (value: Buffer) => value.toString().slice(10) } };
  return { store: new SettingsStore(options), disk: () => disk, restart: () => new SettingsStore(options) };
}
describe('settings and credential boundary', () => {
  it('persists encrypted secrets but returns only key presence to the renderer', () => {
    const { store, disk, restart } = setup(); store.save(base);
    expect(disk()).not.toContain('sensitive-key');
    expect(store.publicSettings().providers[0].apiKey).toBeUndefined();
    expect(store.publicSettings().providers[0].hasKey).toBe(true);
    expect(restart().privateSettings().providers[0].apiKey).toBe('sensitive-key');
  });
  it('preserves, replaces, and explicitly deletes an existing key', () => {
    const { store } = setup(); store.save(base);
    store.save({ ...base, providers: [{ ...base.providers[0], apiKey: undefined, name: 'Renamed' }] });
    expect(store.privateSettings().providers[0].apiKey).toBe('sensitive-key');
    store.save({ ...base, providers: [{ ...base.providers[0], apiKey: 'replacement' }] });
    expect(store.privateSettings().providers[0].apiKey).toBe('replacement');
    store.save({ ...base, providers: [{ ...base.providers[0], apiKey: '' }] });
    expect(store.publicSettings().providers[0].hasKey).toBe(false);
  });
  it('uses memory-only secrets if encryption is unavailable', () => {
    const { store, disk, restart } = setup(false); store.save(base);
    expect(disk()).not.toContain('sensitive-key'); expect(disk()).not.toContain('encrypted:');
    expect(store.privateSettings().providers[0].apiKey).toBe('sensitive-key');
    expect(store.publicSettings().credentialStorage).toBe('session');
    expect(restart().publicSettings().providers[0].hasKey).toBe(false);
  });
  it('validates settings and keeps the previous version after invalid input', () => {
    const { store } = setup(); store.save(base);
    expect(() => store.save({ ...base, units: 'kelvin' } as unknown as Settings)).toThrow();
    expect(() => store.save({ ...base, providers: [{ ...base.providers[0], baseURL: 'http://remote.example/v1' }] })).toThrow(/https/i);
    expect(store.privateSettings().units).toBe('metric');
  });
  it('does not give a saved key to a different destination when testing unsaved edits', () => {
    const { store } = setup(); store.save(base);
    expect(store.profileForTest({ ...base.providers[0], apiKey: undefined }).apiKey).toBe('sensitive-key');
    expect(store.profileForTest({ ...base.providers[0], apiKey: undefined, baseURL: 'https://another.example/v1' }).apiKey).toBeUndefined();
  });
  it('can resolve discovery credentials before a model is selected, without saving edits or leaking a key to another destination', () => {
    const { store, disk } = setup(); store.save(base); const before = disk();
    expect(store.connectionForModels({ id: 'one', baseURL: base.providers[0].baseURL }).apiKey).toBe('sensitive-key');
    expect(store.connectionForModels({ id: 'one', baseURL: 'https://another.example/v1' }).apiKey).toBeUndefined();
    expect(store.connectionForModels({ id: 'one', baseURL: base.providers[0].baseURL, apiKey: '' }).apiKey).toBe('');
    expect(disk()).toBe(before);
  });
});

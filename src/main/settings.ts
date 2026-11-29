import { z } from 'zod';
import type { ProviderConnection, ProviderProfile, Settings } from '../shared/types';
import { providerEndpoint } from '../agent/provider';

const profileSchema = z.object({ id: z.string().min(1).max(80), name: z.string().trim().min(1).max(80), type: z.enum(['mistral', 'custom']), baseURL: z.string().trim().min(1).max(500), model: z.string().trim().min(1).max(150), apiKey: z.string().trim().max(8000).optional() });
const settingsSchema = z.object({ providers: z.array(profileSchema).min(1).max(8), activeProviderId: z.string().max(80), units: z.enum(['metric', 'imperial']) });
const defaults = (): Settings => ({ activeProviderId: 'mistral', units: 'metric', providers: [{ id: 'mistral', name: 'Mistral', type: 'mistral', baseURL: 'https://api.mistral.ai/v1', model: 'mistral-small-latest' }] });
interface StoreOptions {
  read: () => string | undefined; write: (data: string) => void;
  encryption: { available: () => boolean; encrypt: (value: string) => Buffer; decrypt: (value: Buffer) => string };
}
function validate(input: unknown): Settings {
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) throw new Error('Check provider names, model IDs, and unit settings. At least one provider is required.');
  const settings = parsed.data;
  if (new Set(settings.providers.map(p => p.id)).size !== settings.providers.length || !settings.providers.some(p => p.id === settings.activeProviderId)) throw new Error('Select a valid, unique active provider.');
  for (const profile of settings.providers) providerEndpoint(profile.baseURL);
  return settings;
}
export class SettingsStore {
  private settings: Settings = defaults();
  constructor(private options: StoreOptions) {
    try {
      const raw = options.read(); if (!raw) return;
      const persisted = JSON.parse(raw);
      this.settings = validate(persisted.settings);
      for (const profile of this.settings.providers) {
        // Persisted plain-text keys are never accepted.
        delete profile.apiKey;
        if (options.encryption.available() && typeof persisted.secrets?.[profile.id] === 'string') {
          try { profile.apiKey = options.encryption.decrypt(Buffer.from(persisted.secrets[profile.id], 'base64')); } catch { /* A replaced keychain requires re-entering the key. */ }
        }
      }
    } catch { this.settings = defaults(); }
  }
  privateSettings(): Settings { return structuredClone(this.settings); }
  publicSettings(): Settings {
    return { ...this.privateSettings(), credentialStorage: this.options.encryption.available() ? 'encrypted' : 'session', providers: this.settings.providers.map(({ apiKey, ...profile }) => ({ ...profile, hasKey: Boolean(apiKey) })) };
  }
  profileForTest(input: ProviderProfile): ProviderProfile {
    const parsed = profileSchema.parse(input); providerEndpoint(parsed.baseURL);
    const previous = this.settings.providers.find(p => p.id === parsed.id);
    if (parsed.apiKey === undefined && previous && providerEndpoint(previous.baseURL) === providerEndpoint(parsed.baseURL)) parsed.apiKey = previous.apiKey;
    return parsed;
  }
  connectionForModels(input: ProviderConnection): ProviderConnection {
    const connection = profileSchema.pick({ id: true, baseURL: true, apiKey: true }).parse(input);
    providerEndpoint(connection.baseURL);
    const previous = this.settings.providers.find(p => p.id === connection.id);
    if (connection.apiKey === undefined && previous && providerEndpoint(previous.baseURL) === providerEndpoint(connection.baseURL)) connection.apiKey = previous.apiKey;
    return connection;
  }
  save(input: unknown): Settings {
    const next = validate(input);
    const secrets: Record<string, string> = {};
    for (const profile of next.providers) {
      const previous = this.settings.providers.find(p => p.id === profile.id);
      if (profile.apiKey === undefined && previous && providerEndpoint(previous.baseURL) === providerEndpoint(profile.baseURL)) profile.apiKey = previous.apiKey;
      if (profile.apiKey && this.options.encryption.available()) secrets[profile.id] = this.options.encryption.encrypt(profile.apiKey).toString('base64');
    }
    this.options.write(JSON.stringify({ version: 1, settings: { ...next, providers: next.providers.map(({ apiKey, ...profile }) => profile) }, secrets }, null, 2));
    this.settings = next; return this.publicSettings();
  }
}

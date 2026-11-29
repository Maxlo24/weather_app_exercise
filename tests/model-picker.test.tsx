// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Settings } from '../src/renderer/Settings';
import type { HomeAgentBridge } from '../src/shared/bridge';
import type { Settings as SettingsValue } from '../src/shared/types';
afterEach(cleanup);
const initial: SettingsValue = { providers: [{ id: 'custom', name: 'Custom', type: 'custom', baseURL: 'https://example.com/v1', model: '', hasKey: false }], activeProviderId: 'custom', units: 'metric', credentialStorage: 'encrypted' };
function setup(overrides: Partial<HomeAgentBridge> = {}) {
  let saved: SettingsValue | undefined;
  window.homeAgent = { listModels: async () => [{ id: 'chat-small' }, { id: 'chat-large' }, { id: 'embed-only', supportsChat: false }], testProvider: async () => 'Model tool calling works.', saveSettings: async value => { saved = value; return value; }, ...overrides } as HomeAgentBridge;
  render(<Settings value={initial} onClose={() => {}} onSave={() => {}} />);
  return { saved: () => saved };
}
it('connects using the entered URL/key before choosing and testing a returned model', async () => {
  let discoveryInput: unknown;
  const view = setup({ listModels: async connection => { discoveryInput = connection; return [{ id: 'chat-small' }, { id: 'chat-large' }, { id: 'embed-only', supportsChat: false }]; } });
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'unsaved-fixture-key' } });
  expect((screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Connect & load models' }));
  await screen.findByRole('option', { name: 'chat-large' });
  expect(discoveryInput).toMatchObject({ baseURL: 'https://example.com/v1', apiKey: 'unsaved-fixture-key' });
  expect(view.saved()).toBeUndefined();
  expect((screen.getByRole('option', { name: /embed-only/ }) as HTMLOptionElement).disabled).toBe(true);
  fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'chat-large' } });
  fireEvent.click(screen.getByRole('button', { name: 'Test connection' })); await screen.findByText('Model tool calling works.');
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  await waitFor(() => expect(view.saved()?.providers[0].model).toBe('chat-large'));
});
it('invalidates the old list and selected model when the connection changes', async () => {
  setup(); fireEvent.click(screen.getByRole('button', { name: 'Connect & load models' }));
  await screen.findByRole('option', { name: 'chat-small' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'chat-small' } });
  fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://other.example/v1' } });
  expect(screen.queryByRole('option', { name: 'chat-small' })).toBeNull();
  expect((screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled).toBe(true);
});
it('offers manual model entry when a compatible provider does not list models', async () => {
  setup({ listModels: async () => { throw new Error('This provider does not expose a model list. Enter a model ID manually.'); } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect & load models' }));
  await screen.findByText('This provider does not expose a model list. Enter a model ID manually.');
  fireEvent.click(screen.getByRole('button', { name: 'Enter model ID manually' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Model ID' }), { target: { value: 'private-model' } });
  expect((screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled).toBe(false);
});
it('allows deleting a saved key without losing the configured model', async () => {
  let saved: SettingsValue | undefined;
  window.homeAgent = { saveSettings: async value => { saved = value; return value; } } as HomeAgentBridge;
  render(<Settings value={{ ...initial, providers: [{ ...initial.providers[0], model: 'configured-model', hasKey: true }] }} onClose={() => {}} onSave={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Clear key' }));
  expect((screen.getByRole('button', { name: 'Save settings' }) as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  await waitFor(() => expect(saved?.providers[0]).toMatchObject({ model: 'configured-model', apiKey: '' }));
});

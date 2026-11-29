// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/renderer/App';
import type { HomeAgentBridge } from '../src/shared/bridge';
import { normalizeWeather } from '../src/shared/weather';
import { paris, weatherFixture } from './fixtures';
const result = normalizeWeather(weatherFixture(), paris, 'metric', { relative: 1 }, new Date('2026-11-29T09:15:00Z'));
afterEach(cleanup);
function bridge(overrides: Partial<HomeAgentBridge> = {}) {
  window.homeAgent = {
    getSettings: async () => ({ activeProviderId: 'm', units: 'metric', credentialStorage: 'encrypted', providers: [{ id: 'm', name: 'Mistral', type: 'mistral', baseURL: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', hasKey: true }] }),
    saveSettings: async value => value, testProvider: async () => 'Connected.',
    listModels: async () => [{ id: 'mistral-small-latest' }],
    listConversations: async () => [],
    createConversation: async () => ({ id: crypto.randomUUID(), title: 'New conversation', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [], result: null }),
    getConversation: async () => { throw new Error('Conversation not found'); }, deleteConversation: async () => {},
    sendMessage: async () => ({ kind: 'weather', intent: 'rain', text: 'Rain forecast: 80% · 2.4 mm', result }),
    selectLocation: async () => ({ kind: 'weather', intent: 'rain', text: 'Rain forecast: 80%', result }),
    refreshWeather: async () => ({ kind: 'weather', intent: 'rain', text: 'Rain forecast: 80%', result }),
    cancel: async () => {}, onProgress: () => () => {}, ...overrides
  };
}
async function submit(text = 'Will it rain in Paris tomorrow?') {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
}
describe('chat and settings interaction', () => {
  it('moves from the centered start to shared weather cards and a conversation', async () => {
    bridge(); render(<App />);
    expect(screen.getByText('Ask anything to your home agent')).toBeTruthy();
    await submit();
    await screen.findByRole('heading', { name: 'Current conditions' });
    expect(screen.getByRole('heading', { name: 'Conversation' })).toBeTruthy();
    expect(screen.getByText('8.5')).toBeTruthy();
    expect(screen.getAllByText(/80%/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2026-11-30/).length).toBeGreaterThan(0);
  });
  it('lets the user explicitly select a clarification candidate', async () => {
    bridge({ sendMessage: async () => ({ kind: 'clarification', text: 'Which Paris?', candidates: [paris] }) }); render(<App />);
    await submit('Paris weather');
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(paris.label) }));
    await screen.findByRole('heading', { name: 'Current conditions' });
  });
  it('shows recoverable errors and keeps another question available', async () => {
    bridge({ sendMessage: async () => { throw new Error('Open-Meteo timed out. Please retry.'); } }); render(<App />);
    await submit(); await screen.findByText('Open-Meteo timed out. Please retry.');
    expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false);
  });
  it('opens provider settings, tests unsaved configuration, and saves units', async () => {
    bridge(); render(<App />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const dialog = await screen.findByRole('dialog'); expect(dialog).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' })); await screen.findByText('Connected.');
    fireEvent.click(screen.getByRole('button', { name: /Fahrenheit/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('refreshes the displayed result when the saved unit preference changes', async () => {
    const imperial = { ...result, id: 'imperial', unitSystem: 'imperial' as const, units: { temperature: '°F', wind: 'mph', precipitation: 'inch' }, current: { ...result.current, temperature: 47.3 } };
    bridge({ refreshWeather: async () => ({ kind: 'weather', intent: 'current', result: imperial, text: '47.3 °F in Paris' }) }); render(<App />);
    await submit(); await screen.findByRole('heading', { name: 'Current conditions' });
    fireEvent.click(screen.getByRole('button', { name: 'Settings' })); await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: /Fahrenheit/ })); fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('47.3'); expect(screen.getAllByText('°F').length).toBeGreaterThan(0);
  });
  it('exposes cancellation while work is pending', async () => {
    let rejectRequest: (reason: Error) => void = () => {};
    bridge({ sendMessage: () => new Promise((_resolve, reject) => { rejectRequest = reject; }), cancel: async () => { rejectRequest(new Error('Request canceled.')); } }); render(<App />);
    await submit(); fireEvent.click(await screen.findByRole('button', { name: 'Cancel request' }));
    await screen.findByText('Request canceled.');
  });
});

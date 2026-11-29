// @vitest-environment jsdom
import React from 'react';
import { afterEach, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from '../src/renderer/App';
import { ConversationManager, ConversationStore } from '../src/main/conversations';
import type { AgentReply, Settings } from '../src/shared/types';
import { normalizeWeather } from '../src/shared/weather';
import { paris, weatherFixture } from './fixtures';
afterEach(cleanup);
const settings: Settings = { units: 'metric', activeProviderId: 'local', providers: [{ id: 'local', name: 'Local', type: 'custom', baseURL: 'http://127.0.0.1:1234/v1', model: 'fixture' }] };
function setup() {
  const store = new ConversationStore({ read: () => undefined, write: () => {} });
  const manager = new ConversationManager(store, { getSettings: () => settings, makeAgent: chat => {
    const prior = chat.messages.filter(m => m.role === 'user').map(m => m.text);
    return { run: async text => { const reply: AgentReply = { kind: 'message', text: `Answer: ${text}. Previous: ${prior.join(',') || 'none'}` }; prior.push(text); return reply; }, selectLocation: async () => ({ kind: 'message', text: 'Selected' }), refreshWeather: async () => ({ kind: 'message', text: 'Refreshed' }) };
  } });
  window.homeAgent = {
    getSettings: async () => settings, saveSettings: async next => next, testProvider: async () => 'Connected', listModels: async () => [],
    listConversations: async () => store.list(), createConversation: async () => store.create(), getConversation: async id => manager.open(id), deleteConversation: async id => manager.remove(id),
    sendMessage: (text, id) => manager.send(id, text), selectLocation: (candidate, id) => manager.select(id, candidate), refreshWeather: id => manager.refresh(id), cancel: async id => manager.cancel(id), onProgress: () => () => {}
  };
  return { store, manager };
}
async function send(text: string) {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
}
it('returns home from the brand, starts an isolated new chat, and reopens the original', async () => {
  const { store } = setup(); render(<App />); await send('Paris weather');
  await screen.findByText('Answer: Paris weather. Previous: none');
  fireEvent.click(screen.getByRole('link', { name: 'Home Agent' }));
  await screen.findByRole('heading', { name: 'Ask anything to your home agent' });
  fireEvent.click(await screen.findByRole('button', { name: 'Open conversation: Paris weather' }));
  await screen.findByText('Answer: Paris weather. Previous: none');
  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
  await send('Tokyo weather'); await screen.findByText('Answer: Tokyo weather. Previous: none');
  expect(screen.queryByText('Paris weather')).toBeNull(); expect(store.list()).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Conversations' }));
  const drawer = await screen.findByRole('dialog', { name: 'Conversations' });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Open conversation: Paris weather' }));
  await screen.findByText('Answer: Paris weather. Previous: none');
});
it('deletes old conversations and returns home when the active one is deleted', async () => {
  const { store } = setup(); render(<App />); await send('Paris weather'); await screen.findByText('Answer: Paris weather. Previous: none');
  fireEvent.click(screen.getByRole('button', { name: 'New conversation' })); await send('Tokyo weather'); await screen.findByText('Answer: Tokyo weather. Previous: none');
  fireEvent.click(screen.getByRole('button', { name: 'Conversations' }));
  const drawer = await screen.findByRole('dialog', { name: 'Conversations' });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Delete conversation: Paris weather' }));
  await waitFor(() => expect(within(drawer).queryByRole('button', { name: 'Open conversation: Paris weather' })).toBeNull());
  fireEvent.click(within(drawer).getByRole('button', { name: 'Delete conversation: Tokyo weather' }));
  await screen.findByRole('heading', { name: 'Ask anything to your home agent' });
  expect(store.list()).toEqual([]);
});
it('shows a restored weather snapshot with its saved-data label', async () => {
  const { store } = setup(); const chat = store.create();
  const result = normalizeWeather(weatherFixture(), paris, 'metric', { relative: 0 }, new Date('2026-11-29T09:15:00Z'));
  store.update(chat.id, current => ({ ...current, title: 'Paris snapshot', messages: [{ id: 'u', role: 'user', text: 'Paris weather' }, { id: 'a', role: 'assistant', text: 'Saved Paris weather', resultId: result.id }], result, intent: 'current' }));
  render(<App />); fireEvent.click(await screen.findByRole('button', { name: 'Open conversation: Paris snapshot' }));
  await screen.findByRole('heading', { name: 'Current conditions' });
  expect(screen.getByText('Saved result')).toBeTruthy(); expect(screen.getByText('8.5')).toBeTruthy();
});
it('keeps a late answer out of a different conversation after navigating home', async () => {
  setup(); const normal = window.homeAgent.sendMessage; let release!: (reply: AgentReply) => void;
  window.homeAgent.sendMessage = (text, id) => text === 'Delayed Paris' ? new Promise(done => { release = done; }) : normal(text, id);
  render(<App />); await send('Delayed Paris'); await screen.findByRole('button', { name: 'Cancel request' });
  fireEvent.click(screen.getByRole('link', { name: 'Home Agent' })); await send('Tokyo weather'); await screen.findByText('Answer: Tokyo weather. Previous: none');
  await act(async () => release({ kind: 'message', text: 'Late Paris answer' }));
  expect(screen.queryByText('Late Paris answer')).toBeNull(); expect(screen.getByText('Answer: Tokyo weather. Previous: none')).toBeTruthy();
});
it('can cancel while the first conversation is still being created', async () => {
  const { store } = setup(); let finish!: () => void;
  window.homeAgent.createConversation = () => new Promise(resolve => { finish = () => resolve(store.create()); });
  render(<App />); await send('Paris weather'); await screen.findByRole('button', { name: 'Cancel request' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }));
  await screen.findByText('Request canceled.');
  await act(async () => finish());
  expect(screen.queryByRole('button', { name: 'Cancel request' })).toBeNull(); expect(store.list()).toEqual([]);
});
it('does not reopen a deleted conversation when its loading response arrives late', async () => {
  const { store, manager } = setup(); const chat = store.create(); await manager.send(chat.id, 'Paris weather');
  const snapshot = store.get(chat.id); let finish!: () => void;
  window.homeAgent.getConversation = () => new Promise(resolve => { finish = () => resolve(snapshot); });
  render(<App />); fireEvent.click(await screen.findByRole('button', { name: 'Open conversation: Paris weather' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete conversation: Paris weather' }));
  await screen.findByText('Conversation deleted.'); await act(async () => finish());
  expect(screen.queryByRole('heading', { name: 'Conversation' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'Ask anything to your home agent' })).toBeTruthy();
});
it('keeps the question ready to retry when creating a conversation fails', async () => {
  const { store } = setup();
  window.homeAgent.createConversation = async () => { throw new Error('History could not be written.'); };
  render(<App />); await send('Paris weather'); await screen.findByText(/History could not be written/);
  expect(screen.getByRole('heading', { name: 'Ask anything to your home agent' })).toBeTruthy();
  expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe('Paris weather');
  window.homeAgent.createConversation = async () => store.create();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' })); await screen.findByText('Answer: Paris weather. Previous: none');
  expect(store.get(store.list()[0].id).messages[0].text).toBe('Paris weather');
});

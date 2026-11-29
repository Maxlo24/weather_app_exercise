import { describe, expect, it } from 'vitest';
import { ConversationStore, ConversationManager } from '../src/main/conversations';
import type { AgentReply, Conversation, Settings } from '../src/shared/types';
const settings: Settings = { providers: [], activeProviderId: '', units: 'metric' };
function fixture() {
  let disk = ''; let tick = 0;
  const options = { read: () => disk || undefined, write: (data: string) => { disk = data; }, now: () => new Date(1795942800000 + tick++ * 1000) };
  const store = new ConversationStore(options);
  function makeAgent(conversation: Conversation) {
    const prior = conversation.messages.filter(m => m.role === 'user').map(m => m.text);
    return {
      run: async (text: string): Promise<AgentReply> => { const reply = { kind: 'message' as const, text: `Previous: ${prior.join(' | ') || 'none'}` }; prior.push(text); return reply; },
      selectLocation: async (): Promise<AgentReply> => ({ kind: 'message', text: 'Selected' }),
      refreshWeather: async (): Promise<AgentReply> => ({ kind: 'message', text: 'Refreshed' })
    };
  }
  const manager = new ConversationManager(store, { makeAgent, getSettings: () => settings });
  return { store, manager, disk: () => disk, restart: () => new ConversationStore(options) };
}
describe('local conversation history', () => {
  it('persists separate conversations and reopens their original messages', async () => {
    const { manager, store, restart } = fixture();
    const a = store.create(), b = store.create();
    await manager.send(a.id, 'Weather in Paris?');
    expect((await manager.send(b.id, 'Weather in Tokyo?')).text).not.toContain('Paris');
    expect((await manager.send(a.id, 'And tomorrow?')).text).toContain('Paris');
    expect(store.list().map(c => c.id)).toEqual([a.id, b.id]);
    const restored = restart(); expect(restored.get(a.id).messages.map(m => m.text)).toContain('And tomorrow?');
    expect(restored.get(b.id).messages).toHaveLength(2);
  });
  it('removes a conversation from disk and rejects reopening it', async () => {
    const { manager, store, restart, disk } = fixture(); const chat = store.create();
    await manager.send(chat.id, 'Private conversation text'); manager.remove(chat.id);
    expect(disk()).not.toContain('Private conversation text'); expect(restart().list()).toEqual([]);
    expect(() => store.get(chat.id)).toThrow(/no longer|not found/i);
  });
  it('does not mutate the store when a caller changes a returned snapshot', async () => {
    const { manager, store } = fixture(); const chat = store.create(); await manager.send(chat.id, 'Paris');
    store.get(chat.id).messages[0].text = 'Modified outside store';
    expect(store.get(chat.id).messages[0].text).toBe('Paris');
  });
  it('restores prior visible context into a fresh agent after restart', async () => {
    const { manager, store, restart } = fixture(); const chat = store.create(); await manager.send(chat.id, 'Paris');
    const restored = restart();
    const next = new ConversationManager(restored, { getSettings: () => settings, makeAgent: conversation => ({
      run: async () => ({ kind: 'message', text: conversation.messages.map(m => m.text).join('\n') }),
      selectLocation: async () => ({ kind: 'message', text: '' }), refreshWeather: async () => ({ kind: 'message', text: '' })
    }) });
    expect((await next.send(chat.id, 'Tomorrow?')).text).toContain('Paris');
  });
  it('does not resurrect a deleted conversation when an old request resolves', async () => {
    const { store } = fixture(); let resolve!: (reply: AgentReply) => void;
    const manager = new ConversationManager(store, { getSettings: () => settings, makeAgent: () => ({
      run: () => new Promise<AgentReply>(done => { resolve = done; }), selectLocation: async () => ({ kind: 'message', text: '' }), refreshWeather: async () => ({ kind: 'message', text: '' })
    }) });
    const chat = store.create(); const running = manager.send(chat.id, 'Paris'); const rejection = expect(running).rejects.toThrow(/cancel/i);
    manager.remove(chat.id); resolve({ kind: 'message', text: 'Late answer' }); await rejection;
    expect(store.list()).toEqual([]);
  });
  it('cancels and discards a late answer while another conversation remains usable', async () => {
    const { store } = fixture(); let resolve!: (reply: AgentReply) => void;
    const a = store.create(), b = store.create();
    const manager = new ConversationManager(store, { getSettings: () => settings, makeAgent: conversation => ({
      run: () => conversation.id === a.id ? new Promise<AgentReply>(done => { resolve = done; }) : Promise.resolve({ kind: 'message', text: 'Tokyo answer' }),
      selectLocation: async () => ({ kind: 'message', text: '' }), refreshWeather: async () => ({ kind: 'message', text: '' })
    }) });
    const running = manager.send(a.id, 'Paris'); const rejection = expect(running).rejects.toThrow(/cancel/i);
    manager.cancel(a.id); expect((await manager.send(b.id, 'Tokyo')).text).toBe('Tokyo answer');
    resolve({ kind: 'message', text: 'Late Paris answer' }); await rejection;
    expect(store.get(a.id).messages.at(-1)?.text).toMatch(/cancel/i);
    expect(store.get(a.id).messages.some(m => m.text === 'Late Paris answer')).toBe(false);
  });
});

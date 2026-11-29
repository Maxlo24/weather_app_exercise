import { z } from 'zod';
import type { WeatherAgent } from '../agent/agent';
import { redactError } from '../agent/provider';
import type { AgentProgress, AgentReply, Conversation, ConversationSummary, Settings } from '../shared/types';

const finite = z.number().finite();
const nullable = finite.nullable();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => { const d = new Date(`${value}T12:00:00Z`); return Number.isFinite(d.getTime()) && d.toISOString().startsWith(value); });
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/).refine(value => { const d = new Date(`${value}Z`); return Number.isFinite(d.getTime()) && d.toISOString().startsWith(value); });
const location = z.object({ id: z.string(), name: z.string(), label: z.string(), latitude: finite.min(-90).max(90), longitude: finite.min(-180).max(180), country: z.string(), region: z.string(), importance: finite });
const weather = z.object({
  id: z.string(), location, timezone: z.string().refine(value => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; } }), requestedDate: date,
  retrievedAt: z.iso.datetime(), source: z.literal('Open-Meteo'), unitSystem: z.enum(['metric', 'imperial']),
  units: z.object({ temperature: z.enum(['°C', '°F']), wind: z.enum(['km/h', 'mph']), precipitation: z.enum(['mm', 'inch']) }),
  current: z.object({ time: localTime, temperature: finite, feelsLike: nullable, humidity: nullable, wind: nullable, precipitation: nullable, code: nullable }),
  days: z.array(z.object({ date, low: nullable, high: nullable, code: nullable, rainProbability: nullable, precipitation: nullable, sunrise: localTime.nullable(), sunset: localTime.nullable() })).min(1).max(16)
}).refine(value => value.days.some(day => day.date === value.requestedDate));
const conversationSchema: z.ZodType<Conversation> = z.object({
  id: z.string().min(1).max(120), title: z.string().min(1).max(200), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  messages: z.array(z.object({ id: z.string(), role: z.enum(['user', 'assistant']), text: z.string().max(20000), candidates: z.array(location).max(6).optional(), error: z.boolean().optional(), resultId: z.string().optional() })),
  result: weather.nullable(), pendingId: z.string().optional(), intent: z.enum(['current', 'forecast', 'rain']).optional()
});
const historySchema = z.object({ version: z.literal(1), conversations: z.array(conversationSchema) });

export class ConversationStore {
  private conversations = new Map<string, Conversation>();
  private loadError?: Error;
  private readonly now: () => Date;
  constructor(private options: { read: () => string | undefined; write: (data: string) => void; now?: () => Date }) {
    this.now = options.now ?? (() => new Date());
    try {
      const raw = options.read(); if (!raw) return;
      const saved = historySchema.parse(JSON.parse(raw));
      if (new Set(saved.conversations.map(c => c.id)).size !== saved.conversations.length) throw new Error('Duplicate conversation IDs');
      this.conversations = new Map(saved.conversations.map(conversation => [conversation.id, conversation]));
      for (const conversation of this.conversations.values()) if (conversation.messages.at(-1)?.role === 'user') conversation.messages.push({ id: crypto.randomUUID(), role: 'assistant', text: 'The previous request was interrupted. Ask again to continue.', error: true });
    } catch { this.loadError = new Error('Saved conversations could not be read. The history file has been left unchanged.'); }
  }
  private check() { if (this.loadError) throw this.loadError; }
  private commit(next: Map<string, Conversation>) {
    this.check();
    this.options.write(JSON.stringify({ version: 1, conversations: [...next.values()] }));
    this.conversations = next;
  }
  list(): ConversationSummary[] {
    this.check();
    return [...this.conversations.values()].filter(c => c.messages.length).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(({ id, title, createdAt, updatedAt, messages }) => ({ id, title, createdAt, updatedAt, messageCount: messages.length }));
  }
  get(id: string): Conversation {
    this.check(); const value = this.conversations.get(id);
    if (!value) throw new Error('This conversation no longer exists. Start a new conversation.');
    return structuredClone(value);
  }
  has(id: string): boolean { return this.conversations.has(id); }
  create(): Conversation {
    const timestamp = this.now().toISOString();
    const conversation: Conversation = { id: crypto.randomUUID(), title: 'New conversation', createdAt: timestamp, updatedAt: timestamp, messages: [], result: null };
    const next = new Map(this.conversations); next.set(conversation.id, conversation); this.commit(next);
    return structuredClone(conversation);
  }
  update(id: string, change: (conversation: Conversation) => Conversation): Conversation {
    const value = conversationSchema.parse({ ...change(this.get(id)), updatedAt: this.now().toISOString() });
    const next = new Map(this.conversations); next.set(id, value); this.commit(next);
    return structuredClone(value);
  }
  remove(id: string) { const next = new Map(this.conversations); next.delete(id); this.commit(next); }
}

type ConversationAgent = Pick<WeatherAgent, 'run' | 'selectLocation' | 'refreshWeather'>;
interface Session { agent: ConversationAgent; pending: boolean }
export class ConversationManager {
  private sessions = new Map<string, Session>();
  private active = new Map<string, AbortController>();
  constructor(private store: ConversationStore, private options: { makeAgent: (conversation: Conversation) => ConversationAgent; getSettings: () => Settings; onProgress?: (id: string, progress: AgentProgress) => void }) {}
  get busy(): boolean { return this.active.size > 0; }
  open(id: string): Conversation {
    if (!this.active.has(id)) this.sessions.delete(id);
    return this.store.get(id);
  }
  private session(id: string): Session {
    let session = this.sessions.get(id);
    if (!session) { session = { agent: this.options.makeAgent(this.store.get(id)), pending: false }; this.sessions.set(id, session); }
    return session;
  }
  send(id: string, message: string): Promise<AgentReply> {
    if (!message.trim() || message.length > 4000) return Promise.reject(new Error('Enter a question up to 4,000 characters.'));
    return this.run(id, message.trim(), (session, settings, signal, progress) => session.agent.run(message.trim(), settings, signal, progress));
  }
  select(id: string, candidateId: string): Promise<AgentReply> {
    const conversation = this.store.get(id);
    const candidate = conversation.messages.find(m => m.id === conversation.pendingId)?.candidates?.find(c => c.id === candidateId);
    if (!candidate) return Promise.reject(new Error('Choose one of the current locations or ask again.'));
    return this.run(id, candidate.label, (session, settings, signal, progress) => session.pending ? session.agent.selectLocation(candidateId, settings, signal, progress) : session.agent.run(candidate.label, settings, signal, progress));
  }
  refresh(id: string): Promise<AgentReply> {
    if (!this.store.get(id).result) return Promise.reject(new Error('Ask for weather before refreshing a result.'));
    return this.run(id, undefined, (session, settings, signal, progress) => session.agent.refreshWeather(settings, signal, progress));
  }
  private async run(id: string, userText: string | undefined, operation: (session: Session, settings: Settings, signal: AbortSignal, progress: (value: AgentProgress) => void) => Promise<AgentReply>): Promise<AgentReply> {
    if (this.active.has(id)) throw new Error('A request is already running in this conversation.');
    const session = this.session(id), controller = new AbortController(), settings = this.options.getSettings();
    this.active.set(id, controller);
    try {
      this.store.update(id, chat => ({ ...chat, title: !chat.messages.length && userText ? Array.from(userText.replace(/\s+/g, ' ')).slice(0, 72).join('') : chat.title, messages: userText ? [...chat.messages, { id: crypto.randomUUID(), role: 'user', text: userText }] : chat.messages, result: null, pendingId: undefined, intent: undefined }));
      const reply = await operation(session, settings, controller.signal, value => { if (this.active.get(id) === controller) this.options.onProgress?.(id, value); });
      if (controller.signal.aborted || this.active.get(id) !== controller || !this.store.has(id)) throw new Error('Request canceled.');
      const messageId = crypto.randomUUID();
      this.store.update(id, chat => ({ ...chat, messages: [...chat.messages, { id: messageId, role: 'assistant', text: reply.text, ...(reply.kind === 'clarification' ? { candidates: reply.candidates } : {}), ...(reply.kind === 'weather' ? { resultId: reply.result.id } : {}) }], result: reply.kind === 'weather' ? reply.result : null, intent: reply.kind === 'weather' ? reply.intent : undefined, pendingId: reply.kind === 'clarification' ? messageId : undefined }));
      session.pending = reply.kind === 'clarification';
      return reply;
    } catch (error) {
      if (controller.signal.aborted || this.active.get(id) !== controller) throw new Error('Request canceled.');
      const text = redactError(error, settings.providers.map(p => p.apiKey ?? ''));
      this.sessions.delete(id);
      if (this.store.has(id)) this.appendError(id, text);
      throw new Error(text);
    } finally { if (this.active.get(id) === controller) this.active.delete(id); }
  }
  private appendError(id: string, text: string) {
    this.store.update(id, chat => ({ ...chat, pendingId: undefined, messages: [...chat.messages, { id: crypto.randomUUID(), role: 'assistant', text, error: true }] }));
  }
  cancel(id: string) {
    const controller = this.active.get(id); if (!controller) return;
    try { if (this.store.has(id)) this.appendError(id, 'Request canceled.'); }
    finally { controller.abort(new Error('Request canceled.')); this.active.delete(id); this.sessions.delete(id); }
  }
  remove(id: string) {
    this.store.remove(id);
    this.active.get(id)?.abort(new Error('Request canceled.')); this.active.delete(id); this.sessions.delete(id);
  }
  cancelAll() { for (const id of this.active.keys()) { try { this.cancel(id); } catch { /* Still abort on shutdown if local persistence is unavailable. */ } } }
}

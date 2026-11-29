import type { WeatherTools } from '../mcp/client';
import type { AgentProgress, AgentReply, ConversationMessage, LocationCandidate, Settings, WeatherIntent, WeatherResult } from '../shared/types';
import { formatWeatherAnswer } from '../shared/weather';
import { requestCompletion, type ChatMessage, type ProviderTool } from './provider';
import { systemPrompt } from './prompt';

interface WorkingTurn { messages: ChatMessage[]; start: number; candidates?: LocationCandidate[]; searchMessage?: number }
export class WeatherAgent {
  private turns: ChatMessage[][] = [];
  private pending?: WorkingTurn;
  private lastWeather?: { args: Record<string, unknown>; result: WeatherResult; intent: WeatherIntent };
  constructor(private tools: WeatherTools, private options: { fetch?: typeof fetch; now?: () => Date; history?: ConversationMessage[]; initialWeather?: { result: WeatherResult; intent: WeatherIntent } } = {}) {
    const history = options.history?.slice(-12) ?? [];
    while (history[0]?.role === 'assistant') history.shift();
    if (history.length) this.turns = [history.map(message => ({ role: message.role, content: message.text + (message.candidates ? `\nLocation candidates: ${message.candidates.map(c => c.label).join('; ')}` : '') }))];
  }
  async run(message: string, settings: Settings, signal?: AbortSignal, progress?: (value: AgentProgress) => void): Promise<AgentReply> {
    signal?.throwIfAborted();
    if (!message.trim() || message.length > 4000) throw new Error('Enter a question up to 4,000 characters.');
    const pending = this.pending; this.pending = undefined;
    if (pending) {
      pending.messages.push({ role: 'assistant', content: 'Which location did you mean? Please specify a region/country from the returned candidates.' }, { role: 'user', content: message.trim() });
      return this.loop(pending, settings, signal, progress);
    }
    const messages = this.turns.slice(-3).flat(); const start = messages.length;
    messages.push({ role: 'user', content: message.trim() });
    return this.loop({ messages, start }, settings, signal, progress);
  }
  async selectLocation(id: string, settings: Settings, signal?: AbortSignal, progress?: (value: AgentProgress) => void): Promise<AgentReply> {
    signal?.throwIfAborted();
    const turn = this.pending;
    if (!turn?.candidates?.some(c => c.id === id) || turn.searchMessage === undefined) throw new Error('Please ask again and choose one of the current locations.');
    const selected = this.tools.select(id);
    turn.messages[turn.searchMessage].content = JSON.stringify({ status: 'resolved', resolutionId: selected.resolutionId, candidates: [selected.location] });
    this.pending = undefined;
    return this.loop(turn, settings, signal, progress);
  }
  async refreshWeather(settings: Settings, signal?: AbortSignal, progress?: (value: AgentProgress) => void): Promise<AgentReply> {
    signal?.throwIfAborted();
    let previous = this.lastWeather;
    if (!previous && this.options.initialWeather) {
      const saved = this.options.initialWeather;
      progress?.({ stage: 'resolving', detail: 'Confirming the saved location' });
      const found = await this.tools.call('search_locations', { query: saved.result.location.label }, signal);
      if (found.status !== 'resolved') throw new Error('Please ask about this location again so I can confirm it before refreshing.');
      const location = found.candidates[0];
      if (location.id !== saved.result.location.id && (Math.abs(location.latitude - saved.result.location.latitude) > 0.02 || Math.abs(location.longitude - saved.result.location.longitude) > 0.02)) throw new Error('The saved location needs confirmation. Please ask for its weather again.');
      previous = { args: { resolutionId: found.resolutionId, latitude: location.latitude, longitude: location.longitude }, result: saved.result, intent: saved.intent };
    }
    if (!previous) throw new Error('Ask for weather before refreshing a result.');
    progress?.({ stage: 'weather', detail: 'Updating the weather units' });
    const args = { ...previous.args, units: settings.units, date: previous.intent === 'current' ? { relative: 0 } : { absolute: previous.result.requestedDate } };
    const result: WeatherResult = await this.tools.call('get_weather', args, signal);
    signal?.throwIfAborted();
    this.lastWeather = { args, result, intent: previous.intent };
    return this.finish({ start: 0, messages: [{ role: 'user', content: `Show the same weather in ${settings.units} units.` }] }, { kind: 'weather', result, intent: previous.intent, text: formatWeatherAnswer(result, previous.intent) });
  }
  private finish(turn: WorkingTurn, reply: AgentReply): AgentReply {
    turn.messages.push({ role: 'assistant', content: reply.text });
    this.turns.push(turn.messages.slice(turn.start)); this.turns = this.turns.slice(-3);
    return reply;
  }
  private async loop(turn: WorkingTurn, settings: Settings, signal?: AbortSignal, progress?: (value: AgentProgress) => void): Promise<AgentReply> {
    const profile = settings.providers.find(p => p.id === settings.activeProviderId);
    if (!profile) throw new Error('Choose and configure an LLM provider in Settings first.');
    const tools: ProviderTool[] = this.tools.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }));
    for (let round = 0; round < 8; round++) {
      signal?.throwIfAborted(); progress?.({ stage: 'thinking', detail: 'Understanding your question' });
      const reply = await requestCompletion(profile, [{ role: 'system', content: systemPrompt((this.options.now ?? (() => new Date()))(), settings.units) }, ...turn.messages], tools, signal, { fetch: this.options.fetch });
      signal?.throwIfAborted();
      if (!reply.tool_calls?.length) {
        // No provider prose can become an unverified factual answer, even when it
        // contains no numbers. Only a small control vocabulary is accepted here.
        let status: unknown;
        try { status = JSON.parse(reply.content ?? '{}').status; } catch { /* Use the safe provider-compatibility fallback. */ }
        const text = status === 'needs_location' ? 'Which city or place would you like the weather for? Include a region or country if the name is ambiguous.'
          : status === 'needs_date' ? 'Which calendar date do you mean? You can say today, tomorrow, or give a date such as YYYY-MM-DD.'
          : status === 'unsupported' ? 'This version supports current conditions and daily forecasts for one location at a time. Historical or hourly weather, air quality, alerts, and comparisons between locations are not available.'
          : 'I can help with current weather and daily forecasts. Please include a place and date. If you already did, check that your provider model supports tool calling.';
        return this.finish(turn, { kind: 'message', text });
      }
      if (reply.tool_calls.length !== 1) throw new Error('The model requested parallel tools. Please retry with a model that supports sequential tool calling.');
      turn.messages.push(reply);
      const call = reply.tool_calls[0];
      if (!['search_locations', 'get_weather'].includes(call.function.name)) throw new Error('The provider requested an unsupported tool. Please retry.');
      let args: Record<string, unknown>; try { args = JSON.parse(call.function.arguments); if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(); } catch { throw new Error('The provider returned malformed tool arguments. Please retry.'); }
      if (call.function.name === 'get_weather') args.units = settings.units;
      progress?.({ stage: call.function.name === 'search_locations' ? 'resolving' : 'weather', detail: call.function.name === 'search_locations' ? 'Finding the right location' : 'Getting the latest weather' });
      const result = await this.tools.call(call.function.name, args, signal);
      signal?.throwIfAborted();
      turn.messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      if (call.function.name === 'search_locations') {
        if (result.status === 'not_found') return this.finish(turn, { kind: 'message', text: result.message });
        if (result.status === 'clarification_required') {
          this.pending = { ...turn, candidates: result.candidates, searchMessage: turn.messages.length - 1 };
          return { kind: 'clarification', text: 'I found a few places with that name. Which one did you mean?', candidates: result.candidates };
        }
      } else {
        const intent: WeatherIntent = args.intent === 'rain' ? 'rain' : args.intent === 'forecast' || result.requestedDate !== result.current.time.slice(0, 10) ? 'forecast' : 'current';
        this.lastWeather = { args, result, intent };
        return this.finish(turn, { kind: 'weather', result: result as WeatherResult, intent, text: formatWeatherAnswer(result, intent) });
      }
    }
    throw new Error('The model could not complete the weather request within eight tool steps. Please ask a more specific question.');
  }
}

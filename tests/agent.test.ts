import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerEndpoint, testProvider } from '../src/agent/provider';
import { WeatherAgent } from '../src/agent/agent';
import { connectWeatherTools } from '../src/mcp/client';
import { WeatherServices } from '../src/mcp/services';
import { nominatimFixture, paris, weatherFixture } from './fixtures';
import { normalizeWeather } from '../src/shared/weather';
import type { ConversationMessage, Settings, WeatherIntent, WeatherResult } from '../src/shared/types';

const settings: Settings = { activeProviderId: 'm', units: 'metric', providers: [{ id: 'm', name: 'Mistral', type: 'mistral', baseURL: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', apiKey: 'secret-do-not-leak' }] };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function setup(replies: unknown[], search = nominatimFixture, rawWeather = weatherFixture(), responseGate?: Promise<void>, restored?: { history?: ConversationMessage[]; initialWeather?: { result: WeatherResult; intent: WeatherIntent } }) {
  const tools = await connectWeatherTools(new WeatherServices({ now: () => new Date('2026-11-29T09:15:00Z'), minSearchIntervalMs: 0, fetch: async url => {
    if (String(url).includes('nominatim')) return new Response(JSON.stringify(new URL(String(url)).searchParams.get('q')?.includes('Illinois') ? search.slice(0, 1) : search));
    const data = structuredClone(rawWeather);
    if (new URL(String(url)).searchParams.get('temperature_unit') === 'fahrenheit') { data.current.temperature_2m = 47.3; data.current_units.temperature_2m = '°F'; data.current_units.wind_speed_10m = 'mph'; data.current_units.precipitation = 'inch'; data.daily_units.temperature_2m_min = '°F'; data.daily_units.temperature_2m_max = '°F'; data.daily_units.precipitation_sum = 'inch'; }
    return new Response(JSON.stringify(data));
  } })); cleanup.push(tools.close);
  const requests: any[] = [];
  const agent = new WeatherAgent(tools, { ...restored, now: () => new Date('2026-11-29T09:15:00Z'), fetch: async (_url, init) => {
    const request = JSON.parse(String(init?.body)); requests.push(request);
    await responseGate;
    const next = replies.shift();
    if (next === 'weather' || next === 'current') {
      const result = JSON.parse(request.messages.findLast((m: any) => m.role === 'tool').content);
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'weather01', type: 'function', function: { name: 'get_weather', arguments: JSON.stringify({ resolutionId: result.resolutionId, latitude: result.candidates[0].latitude, longitude: result.candidates[0].longitude, units: 'metric', date: { relative: next === 'current' ? 0 : 1 }, intent: next === 'current' ? 'current' : 'rain' }) } }] } }] }));
    }
    return new Response(JSON.stringify({ choices: [{ message: next }] }));
  } });
  return { agent, requests };
}
const searchCall = { role: 'assistant', content: null, tool_calls: [{ id: 'search001', type: 'function', function: { name: 'search_locations', arguments: '{"query":"Paris"}' } }] };
describe('provider and weather agent', () => {
  it('normalizes roots and complete endpoints without duplicate version paths', () => {
    expect(providerEndpoint('https://api.mistral.ai')).toBe('https://api.mistral.ai/v1/chat/completions');
    expect(providerEndpoint('https://example.com/v1/')).toBe('https://example.com/v1/chat/completions');
    expect(providerEndpoint('http://127.0.0.1:1234/v1/chat/completions')).toBe('http://127.0.0.1:1234/v1/chat/completions');
    expect(() => providerEndpoint('http://remote.example/v1')).toThrow(/https/i);
    expect(() => providerEndpoint('https://key@example.com/v1')).toThrow(/credential/i);
  });
  it('routes natural language through real MCP tools and formats only their facts', async () => {
    const { agent, requests } = await setup([searchCall, 'weather']);
    const result = await agent.run('Will it rain in Paris tomorrow?', settings);
    expect(result.kind).toBe('weather');
    if (result.kind === 'weather') { expect(result.result.days[1].rainProbability).toBe(80); expect(result.text).toMatch(/forecast.*80%/is); }
    expect(requests[0].messages[0].content).toContain('2026-11-29');
    expect(requests[0].messages[0].content).toContain('metric');
  });
  it('answers the current-temperature Paris example with the data-valid time', async () => {
    const { agent } = await setup([searchCall, 'current']);
    const reply = await agent.run('Hey, how cold is it in Paris?', settings);
    expect(reply.text).toContain('8.5 °C'); expect(reply.text).toContain('2026-11-29 10:00'); expect(reply.text).toContain('Europe/Paris');
  });
  it('answers the New York tomorrow example in the resolved timezone', async () => {
    const raw = weatherFixture(); raw.timezone = 'America/New_York'; raw.current.time = '2026-11-29T04:00';
    const search = [{ ...nominatimFixture[0], name: 'New York', display_name: 'New York, New York, United States', lat: '40.7128', lon: '-74.0060' }];
    const { agent } = await setup([{ ...searchCall, tool_calls: [{ ...searchCall.tool_calls[0], function: { name: 'search_locations', arguments: '{"query":"New York"}' } }] }, 'weather'], search, raw);
    const reply = await agent.run('Will it rain in New York tomorrow?', settings);
    expect(reply.text).toContain('America/New_York'); expect(reply.text).toContain('2026-11-30'); expect(reply.text).toMatch(/forecast.*80%/is);
  });
  it('uses fixed clarification and unsupported-field copy without trusting weather prose', async () => {
    const missing = await setup([{ content: '{"status":"needs_location"}' }]);
    expect((await missing.agent.run('Will it rain tomorrow?', settings)).text).toMatch(/which (city|location|place)/i);
    const unsupported = await setup([{ content: '{"status":"unsupported"}' }]);
    expect((await unsupported.agent.run('Historical air quality?', settings)).text).toMatch(/historical|hourly|air quality/i);
  });
  it('continues a pending request after user selection without letting the model select ambiguously', async () => {
    const search = [0.6, 0.58].map((importance, i) => ({ ...nominatimFixture[0], osm_id: i + 2, name: 'Springfield', display_name: `Springfield ${i}`, lat: `${38 + i}`, importance }));
    const { agent } = await setup([{ ...searchCall, tool_calls: [{ ...searchCall.tool_calls[0], function: { name: 'search_locations', arguments: '{"query":"Springfield"}' } }] }, 'weather'], search);
    const first = await agent.run('Will it rain in Springfield tomorrow?', settings);
    expect(first.kind).toBe('clarification');
    if (first.kind !== 'clarification') throw new Error('Expected clarification');
    const second = await agent.selectLocation(first.candidates[1].id, settings);
    expect(second.kind).toBe('weather');
    if (second.kind === 'weather') expect(second.result.location.latitude).toBe(39);
  });
  it('preserves the original request and candidate context for a typed clarification', async () => {
    const search = [0.6, 0.58].map((importance, i) => ({ ...nominatimFixture[0], osm_id: i + 2, name: 'Springfield', display_name: `Springfield, State ${i}`, lat: `${38 + i}`, importance }));
    const { agent, requests } = await setup([{ ...searchCall, tool_calls: [{ ...searchCall.tool_calls[0], function: { name: 'search_locations', arguments: '{"query":"Springfield"}' } }] }, { ...searchCall, tool_calls: [{ ...searchCall.tool_calls[0], function: { name: 'search_locations', arguments: '{"query":"Springfield, Illinois"}' } }] }, 'weather'], search);
    await agent.run('Will it rain in Springfield tomorrow?', settings); const reply = await agent.run('Illinois', settings);
    expect(requests[1].messages.some((m: any) => m.role === 'user' && m.content === 'Will it rain in Springfield tomorrow?')).toBe(true);
    expect(requests[1].messages.some((m: any) => m.role === 'tool' && m.content.includes('clarification_required') && m.content.includes('Springfield'))).toBe(true);
    expect(requests[1].messages.at(-1)).toEqual({ role: 'user', content: 'Illinois' });
    expect(reply.kind).toBe('weather'); expect(reply.text).toContain('2026-11-30'); expect(reply.text).toMatch(/forecast.*80%/is);
  });
  it('refreshes active weather directly through MCP in new units without a paid model call', async () => {
    const { agent, requests } = await setup([searchCall, 'current']);
    await agent.run('How cold is it in Paris?', settings);
    const refreshed = await agent.refreshWeather({ ...settings, units: 'imperial' });
    expect(refreshed.kind).toBe('weather'); expect(refreshed.text).toContain('47.3 °F'); expect(requests).toHaveLength(2);
  });
  it('rejects malformed tool arguments, freeform weather claims, and unknown tools', async () => {
    const freeform = await setup([{ role: 'assistant', content: 'It is definitely 99 degrees.' }]);
    const response = await freeform.agent.run('Weather in Paris?', settings);
    expect(response.text).not.toContain('99'); expect(response.text).toMatch(/tool|weather/i);
    const malformed = await setup([{ ...searchCall, tool_calls: [{ ...searchCall.tool_calls[0], function: { name: 'search_locations', arguments: 'bad json' } }] }]);
    await expect(malformed.agent.run('Paris?', settings)).rejects.toThrow(/invalid|malformed/i);
    const unknown = await setup([{ ...searchCall, tool_calls: [{ ...searchCall.tool_calls[0], function: { name: 'run_shell', arguments: '{}' } }] }]);
    await expect(unknown.agent.run('Paris?', settings)).rejects.toThrow(/unsupported|unknown/i);
  });
  it('stops canceled requests and never sends missing provider configuration', async () => {
    const { agent, requests } = await setup([]); const controller = new AbortController(); controller.abort();
    await expect(agent.run('Paris', settings, controller.signal)).rejects.toThrow(); expect(requests).toHaveLength(0);
    await expect(agent.run('Paris', { ...settings, providers: [] })).rejects.toThrow(/provider|settings/i);
  });
  it('discards a provider response that arrives after cancellation', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { agent, requests } = await setup([searchCall], nominatimFixture, weatherFixture(), gate);
    const controller = new AbortController(); const pending = agent.run('Paris weather', settings, controller.signal);
    const rejected = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(requests).toHaveLength(1)); controller.abort(); release(); await rejected;
    expect(requests).toHaveLength(1);
  });
  it('stops a looping model after eight tool rounds', async () => {
    const { agent, requests } = await setup(Array(8).fill(searchCall));
    await expect(agent.run('Paris weather', settings)).rejects.toThrow(/eight tool steps/);
    expect(requests).toHaveLength(8);
  });
  it('connection tests require actual tool calling and redact authentication failures', async () => {
    await expect(testProvider(settings.providers[0], { fetch: async () => new Response('secret-do-not-leak', { status: 401 }) })).rejects.toThrow(/authentication|API key/i);
    await expect(testProvider(settings.providers[0], { fetch: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'hello' } }] })) })).rejects.toThrow(/tool/i);
  });
  it('restores only the selected conversation visible context after restart', async () => {
    const history: ConversationMessage[] = [{ id: '1', role: 'user', text: 'Weather in Paris?' }, { id: '2', role: 'assistant', text: 'Paris, France: 8.5 °C.' }];
    const { agent, requests } = await setup([{ content: '{"status":"needs_date"}' }], nominatimFixture, weatherFixture(), undefined, { history });
    await agent.run('And tomorrow?', settings);
    expect(requests[0].messages.slice(1).map((m: any) => m.content)).toEqual(['Weather in Paris?', 'Paris, France: 8.5 °C.', 'And tomorrow?']);
  });
  it('re-resolves a restored weather snapshot before refreshing units without an LLM call', async () => {
    const result = normalizeWeather(weatherFixture(), paris, 'metric', { relative: 0 }, new Date('2026-11-29T09:15:00Z'));
    const { agent, requests } = await setup([], nominatimFixture, weatherFixture(), undefined, { initialWeather: { result, intent: 'current' } });
    const reply = await agent.refreshWeather({ ...settings, units: 'imperial' });
    expect(reply.text).toContain('47.3 °F'); expect(requests).toHaveLength(0);
  });
});

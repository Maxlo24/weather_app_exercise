import { afterEach, describe, expect, it } from 'vitest';
import { WeatherServices } from '../src/mcp/services';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createWeatherServer } from '../src/mcp/server';
import { connectWeatherTools } from '../src/mcp/client';
import { nominatimFixture, paris, weatherFixture } from './fixtures';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
function services(search: unknown = nominatimFixture, status = 200) {
  const requests: URL[] = [];
  const service = new WeatherServices({ now: () => new Date('2026-11-29T09:15:00Z'), minSearchIntervalMs: 0, fetch: async (url) => {
    const parsed = new URL(String(url)); requests.push(parsed);
    return new Response(JSON.stringify(parsed.hostname.includes('nominatim') ? search : weatherFixture()), { status, headers: { 'Content-Type': 'application/json' } });
  } });
  return { service, requests };
}
describe('real MCP weather tools', () => {
  it('initializes, lists the two tools, and returns verified weather with requested units and timezone', async () => {
    const { service, requests } = services(); const bridge = await connectWeatherTools(service); cleanup.push(bridge.close);
    expect(bridge.tools.map(t => t.name).sort()).toEqual(['get_weather', 'search_locations']);
    const found = await bridge.call('search_locations', { query: 'Paris' });
    expect(found).toMatchObject({ status: 'resolved', candidates: [{ label: paris.label }] });
    const weather = await bridge.call('get_weather', { resolutionId: found.resolutionId, latitude: paris.latitude, longitude: paris.longitude, units: 'metric', date: { relative: 1 } });
    expect(weather).toMatchObject({ requestedDate: '2026-11-30', location: { label: paris.label }, current: { temperature: 8.5 } });
    expect(requests[1].searchParams.get('timezone')).toBe('auto');
    expect(requests[1].searchParams.get('forecast_days')).toBe('16');
  });
  it('blocks ambiguous and arbitrary coordinates until a trusted selection', async () => {
    const alternatives = [0.6, 0.58].map((importance, i) => ({ ...nominatimFixture[0], osm_id: i + 20, name: 'Springfield', display_name: `Springfield, State ${i}, USA`, lat: `${38 + i}`, lon: '-89', importance }));
    const { service } = services(alternatives); const bridge = await connectWeatherTools(service); cleanup.push(bridge.close);
    const found = await bridge.call('search_locations', { query: 'Springfield' });
    expect(found.status).toBe('clarification_required'); expect(found.resolutionId).toBeUndefined();
    await expect(bridge.call('get_weather', { resolutionId: found.candidates[0].id, latitude: 38, longitude: -89, units: 'metric', date: { relative: 0 } })).rejects.toThrow(/resolve|select|accepted/i);
    const selected = bridge.select(found.candidates[0].id);
    await expect(bridge.call('get_weather', { resolutionId: selected.resolutionId, latitude: 0, longitude: 0, units: 'metric', date: { relative: 0 } })).rejects.toThrow(/coordinate/i);
    const result = await bridge.call('get_weather', { resolutionId: selected.resolutionId, latitude: 38, longitude: -89, units: 'metric', date: { relative: 0 } });
    expect(result.location.latitude).toBe(38);
  });
  it('caches explicit searches and reports no matches and upstream rate limits clearly', async () => {
    const { service, requests } = services([]);
    expect((await service.search('Nowhere')).status).toBe('not_found'); await service.search('Nowhere');
    expect(requests).toHaveLength(1);
    await expect(services([], 429).service.search('Paris')).rejects.toThrow(/rate limit/i);
  });
  it('passes cancellation to requests and rejects malformed location responses', async () => {
    const { service } = services([{ ...nominatimFixture[0], lat: 'NaN' }]);
    await expect(service.search('Paris')).rejects.toThrow(/invalid|location/i);
    const controller = new AbortController(); controller.abort();
    await expect(service.search('Tokyo', controller.signal)).rejects.toThrow();
  });
  it('returns the user-confirmed candidate first after external MCP elicitation', async () => {
    const search = [0.6, 0.58].map((importance, i) => ({ ...nominatimFixture[0], osm_id: 30 + i, name: 'Springfield', display_name: `Springfield ${i}`, lat: `${38 + i}`, importance }));
    const server = createWeatherServer(services(search).service, { elicitation: true });
    const client = new Client({ name: 'external-test', version: '1' }, { capabilities: { elicitation: { form: {} } } });
    client.setRequestHandler(ElicitRequestSchema, async request => {
      if (!('requestedSchema' in request.params)) throw new Error('Expected form');
      const field = request.params.requestedSchema.properties.location as { enum: string[] };
      return { action: 'accept', content: { location: field.enum[1] } };
    });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a);
    cleanup.push(async () => { await client.close(); await server.close(); });
    const reply = await client.callTool({ name: 'search_locations', arguments: { query: 'Springfield' } });
    expect(reply.structuredContent).toMatchObject({ status: 'resolved', candidates: [{ latitude: 39 }] });
  });
});

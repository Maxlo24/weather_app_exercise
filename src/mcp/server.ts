import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { WeatherServices } from './services';

export function createWeatherServer(services = new WeatherServices(), options: { elicitation?: boolean } = {}) {
  const server = new McpServer({ name: 'home-agent-weather', version: '1.0.0' });
  const response = (value: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> });
  server.registerTool('search_locations', {
    description: 'Resolve an explicitly requested place using Nominatim. Always use this before weather for a new location. If clarification_required, ask the user to choose; never choose an ambiguous candidate yourself. Return full labels.',
    inputSchema: { query: z.string().min(2).max(200).describe('City/place, including region or country if the user provided them.') }, annotations: { readOnlyHint: true, openWorldHint: true }
  }, async ({ query }, extra) => {
    const result = await services.search(query, extra.signal);
    if (result.status === 'clarification_required' && options.elicitation && server.server.getClientCapabilities()?.elicitation?.form) {
      const selected = await server.server.elicitInput({ mode: 'form', message: 'Which location did you mean?', requestedSchema: { type: 'object', properties: { location: { type: 'string', title: 'Location', enum: result.candidates.map(c => c.id), enumNames: result.candidates.map(c => c.label) } }, required: ['location'] } });
      if (selected.action === 'accept' && typeof selected.content?.location === 'string' && result.candidates.some(c => c.id === selected.content?.location)) {
        const accepted = services.acceptCandidate(selected.content.location);
        return response({ status: 'resolved', candidates: [accepted.location], resolutionId: accepted.resolutionId });
      }
    }
    return response(result);
  });
  server.registerTool('get_weather', {
    description: 'Retrieve current weather and daily forecasts from Open-Meteo for an accepted search resolution. Relative date 0=today, 1=tomorrow in the LOCATION timezone. Use the current unit setting. Dates outside returned coverage are unsupported. Use precipitation values only as forecasts.',
    inputSchema: { resolutionId: z.string().min(1), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), units: z.enum(['metric', 'imperial']), date: z.union([z.object({ relative: z.number().int().min(-3660).max(3660) }).strict(), z.object({ absolute: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict()]), intent: z.enum(['current', 'forecast', 'rain']).optional().describe('Question type. Future temperature questions use forecast; precipitation questions use rain.') }, annotations: { readOnlyHint: true, openWorldHint: true }
  }, async (args, extra) => response(await services.getWeather(args, extra.signal)));
  return server;
}

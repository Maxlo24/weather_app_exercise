import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const client = new Client({ name: 'home-agent-live-check', version: '1.0.0' });
const transport = new StdioClientTransport({ command: process.execPath, args: ['out/mcp/stdio.cjs'], stderr: 'inherit' });
function unpack(result) { const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n'); if (result.isError) throw new Error(text); return result.structuredContent ?? JSON.parse(text); }
try {
  await client.connect(transport);
  const found = unpack(await client.callTool({ name: 'search_locations', arguments: { query: 'Paris, France' } }));
  if (found.status !== 'resolved') throw new Error(`Unexpected location state: ${found.status}`);
  const location = found.candidates[0];
  const weather = unpack(await client.callTool({ name: 'get_weather', arguments: { resolutionId: found.resolutionId, latitude: location.latitude, longitude: location.longitude, units: 'metric', date: { relative: 1 } } }));
  console.log(JSON.stringify({ place: weather.location.label, timezone: weather.timezone, tomorrow: weather.requestedDate, currentValidAt: weather.current.time, temperature: weather.current.temperature, units: weather.units, forecastDays: weather.days.length, retrievedAt: weather.retrievedAt }, null, 2));
} finally { await client.close(); }

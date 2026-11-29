import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { createWeatherServer } from './server';
import { WeatherServices } from './services';

export async function connectWeatherTools(services = new WeatherServices()) {
  const server = createWeatherServer(services);
  const client = new Client({ name: 'home-agent-desktop', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await client.connect(clientTransport);
  const { tools } = await client.listTools();
  return {
    tools,
    async call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 45000 }));
      const content = result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
      if (result.isError) throw new Error(content || 'Weather tool failed. Please retry.');
      const value = result.structuredContent ?? JSON.parse(content);
      return value;
    },
    select: (id: string) => services.acceptCandidate(id),
    close: async () => { await client.close(); await server.close(); }
  };
}
export type WeatherTools = Awaited<ReturnType<typeof connectWeatherTools>>;

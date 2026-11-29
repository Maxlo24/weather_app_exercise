import { expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
it('built standalone MCP server initializes and exposes only the weather tools', async () => {
  const client = new Client({ name: 'home-agent-smoke-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: ['out/mcp/stdio.cjs'], stderr: 'pipe' });
  try {
    await client.connect(transport);
    const result = await client.listTools();
    expect(result.tools.map(t => t.name).sort()).toEqual(['get_weather', 'search_locations']);
  } finally { await client.close(); }
});

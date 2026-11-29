import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createWeatherServer } from './server';
import { WeatherServices } from './services';
const server = createWeatherServer(new WeatherServices(), { elicitation: true });
server.connect(new StdioServerTransport()).catch(() => { console.error('Unable to start Home Agent weather MCP server.'); process.exitCode = 1; });

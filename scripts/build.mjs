import { build as buildVite } from 'vite';
import { build } from 'esbuild';
import { backendOptions } from './build-node.mjs';
await Promise.all([build(backendOptions), buildVite()]);
console.log('Built desktop main/preload, renderer, and standalone MCP server.');

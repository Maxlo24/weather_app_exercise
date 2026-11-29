// Compatibility launcher only; the public MCP tools are implemented in Python.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../..');
const child = spawn(resolve(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'), [resolve(root, 'python/backend_entry.py'), '--mcp'], { stdio: 'inherit' });
child.on('error', () => { console.error('Run npm run setup:python before starting the MCP server.'); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
process.on('SIGTERM', () => child.kill('SIGTERM'));
process.on('SIGINT', () => child.kill('SIGINT'));

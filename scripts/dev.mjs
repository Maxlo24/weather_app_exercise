import { createServer } from 'vite';
import { context } from 'esbuild';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { backendOptions } from './build-node.mjs';
import { watch } from 'node:fs';

const server = await createServer(); await server.listen();
let child; let stopping = false;
const environment = { ...process.env, HOME_AGENT_DEV_URL: 'http://127.0.0.1:5173' };
delete environment.ELECTRON_RUN_AS_NODE;
function launch() {
  if (stopping) return;
  if (child) { child.removeAllListeners('exit'); child.kill(); }
  child = spawn(electron, ['.'], { stdio: 'inherit', env: environment });
  child.on('exit', () => void stop());
}
let pythonTimer;
const pythonWatcher = watch('python', { recursive: true }, (_event, filename) => {
  if (!filename?.endsWith('.py') || filename.startsWith('tests/')) return;
  clearTimeout(pythonTimer); pythonTimer = setTimeout(launch, 150);
});
const compiler = await context({ ...backendOptions, plugins: [{ name: 'restart-desktop', setup(builder) {
  builder.onEnd(result => {
    if (result.errors.length || stopping) return;
    launch();
  });
} }] });
async function stop() { if (stopping) return; stopping = true; clearTimeout(pythonTimer); pythonWatcher.close(); child?.kill(); await compiler.dispose(); await server.close(); }
process.on('SIGINT', () => void stop()); process.on('SIGTERM', () => void stop());
await compiler.watch();
console.log('Home Agent development server: http://127.0.0.1:5173 — quit the app or press Ctrl+C to stop.');

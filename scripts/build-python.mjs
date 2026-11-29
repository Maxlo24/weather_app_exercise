import { runPython } from './python.mjs';
import { resolve } from 'node:path';

await runPython(['-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--name', 'home-agent-backend', '--distpath', 'out/python-backend', '--workpath', 'out/python-build', '--specpath', 'out/python-build', '--paths', 'python', '--collect-all', 'tzdata', '--copy-metadata', 'mcp', 'python/backend_entry.py'], { env: { ...process.env, PYINSTALLER_CONFIG_DIR: resolve('out/python-build/cache') } });
console.log('Bundled Python backend, interpreter, dependencies, and timezone data.');

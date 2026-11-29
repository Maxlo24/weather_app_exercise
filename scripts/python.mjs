import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const pythonExecutable = resolve(process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
export async function runPython(args, { env = process.env } = {}) {
  if (!existsSync(pythonExecutable)) throw new Error('Python environment missing. Run npm run setup:python first.');
  return new Promise((done, reject) => {
    const child = spawn(pythonExecutable, args, { stdio: 'inherit', env });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? done() : reject(new Error(`Python exited with status ${code}.`)));
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await runPython(process.argv.slice(2));

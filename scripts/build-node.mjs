import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
export const backendOptions = {
  entryPoints: { 'main/index': 'src/main/index.ts', 'preload/index': 'src/preload/index.ts', 'mcp/stdio': 'src/mcp/stdio.ts' },
  outdir: 'out', outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron'], sourcemap: true, logLevel: 'warning'
};
if (process.argv[1] === fileURLToPath(import.meta.url)) await build(backendOptions);

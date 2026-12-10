import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [path.join(here, 'src/main.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: path.join(here, 'dist/main.cjs'),
  external: ['electron'],
  logLevel: 'info',
});

// Копия собранного веб-сервиса: используется при запуске из исходников и попадает
// в установщик через extraResources (перед сборкой выполните `npm run build` в корне)
const appDist = path.join(here, 'app-dist');
rmSync(appDist, { recursive: true, force: true });
mkdirSync(appDist, { recursive: true });
cpSync(path.join(here, '../dist/server.mjs'), path.join(appDist, 'server.mjs'));
cpSync(path.join(here, '../dist/public'), path.join(appDist, 'public'), { recursive: true });
cpSync(path.join(here, 'src/preload.cjs'), path.join(appDist, 'preload.cjs'));
console.log('app-dist готов');

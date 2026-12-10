import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const config = {
  port: Number(process.env.PORT ?? 8090),
  host: process.env.HOST ?? '127.0.0.1',
  dataDir: path.resolve(process.env.DATA_DIR ?? './data'),
  // В собранном виде server.mjs лежит рядом с папкой public
  publicDir: path.resolve(process.env.PUBLIC_DIR ?? path.join(here, 'public')),
  production: process.env.NODE_ENV === 'production',
  // Настольный режим (Electron): один локальный пользователь без входа
  desktop: process.env.STORY_DESKTOP === '1',
  sessionDays: 30,
  // Внешний префикс (nginx срезает его перед проксированием) — нужен для пути cookie
  cookiePath: process.env.COOKIE_PATH ?? '/',
};

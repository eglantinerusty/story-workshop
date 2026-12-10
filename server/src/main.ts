import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifyMultipart from '@fastify/multipart';
import { config } from './config.js';
import { HttpError, createUser, registerAuth, setPassword } from './auth.js';
import { all, db, get, now, run } from './db.js';
import { seedTemplates } from './routes/templates.js';
import { projectRoutes } from './routes/projects.js';
import { nodeRoutes } from './routes/nodes.js';
import { orderRoutes } from './routes/order.js';
import { timelineRoutes } from './routes/timelines.js';
import { templateRoutes } from './routes/templates.js';
import { searchRoutes } from './routes/search.js';
import { mediaRoutes } from './routes/media.js';
import { commentRoutes } from './routes/comments.js';
import { exportRoutes } from './routes/export.js';
import { diagramRoutes } from './routes/diagrams.js';
import { boardRoutes } from './routes/boards.js';
import { trashObjectRoutes } from './routes/trashObjects.js';
import { reindexAll } from './search-index.js';

// ---- Командная строка: управление пользователями ----
const [cmd, ...args] = process.argv.slice(2);
if (cmd?.startsWith('user:')) {
  // Пароль «-» означает: прочитать из стандартного ввода (чтобы он не светился в списке процессов)
  const pw = (p: string) => (p === '-' ? fs.readFileSync(0, 'utf8').trim() : p);
  if (cmd === 'user:add' && args.length >= 3) {
    const [login, password, ...nameParts] = args;
    createUser(login.toLowerCase(), nameParts.join(' '), pw(password));
    console.log(`Пользователь ${login} создан`);
  } else if (cmd === 'user:passwd' && args.length === 2) {
    console.log(setPassword(args[0].toLowerCase(), pw(args[1])) ? 'Пароль изменён' : 'Нет такого пользователя');
  } else if (cmd === 'user:list') {
    console.table(all('SELECT id, login, name, created_at FROM users'));
  } else {
    console.log('Использование:\n  user:add <логин> <пароль> <Имя>\n  user:passwd <логин> <пароль>\n  user:list');
  }
  process.exit(0);
}

const app = Fastify({
  logger: { level: config.production ? 'warn' : 'info' },
  bodyLimit: 10 * 1024 * 1024,
  trustProxy: true,
});

await app.register(fastifyCookie);
await app.register(fastifyMultipart);
registerAuth(app);
projectRoutes(app);
nodeRoutes(app);
timelineRoutes(app);
orderRoutes(app);
templateRoutes(app);
searchRoutes(app);
mediaRoutes(app);
commentRoutes(app);
exportRoutes(app);
diagramRoutes(app);
boardRoutes(app);
trashObjectRoutes(app);

app.setErrorHandler((err, req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, data: err.data });
  const status = (err as { statusCode?: number }).statusCode;
  if (status && status < 500) return reply.code(status).send({ error: (err as Error).message });
  req.log.error(err);
  return reply.code(500).send({ error: 'Внутренняя ошибка сервера' });
});

const hasUi = fs.existsSync(path.join(config.publicDir, 'index.html'));
if (hasUi) {
  await app.register(fastifyStatic, { root: config.publicDir, wildcard: true, index: ['index.html'] });
}
app.setNotFoundHandler((req, reply) => {
  if (req.method === 'GET' && !req.url.startsWith('/api/') && hasUi) {
    return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
  }
  return reply.code(404).send({ error: 'Не найдено' });
});

// Одноразовая миграция этапа 2: проектам, созданным раньше, — стандартные шаблоны
db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
if (!get('SELECT 1 FROM meta WHERE key = ?', 'templates_seeded')) {
  for (const p of all<{ id: string }>('SELECT id FROM projects WHERE id NOT IN (SELECT project_id FROM templates)')) seedTemplates(p.id);
  run('INSERT INTO meta (key, value) VALUES (?, ?)', 'templates_seeded', now());
}

const indexed = reindexAll();
app.log.info(`Поисковый индекс: ${indexed} записей`);

await app.listen({ port: config.port, host: config.host });
console.log(`Сюжетная мастерская: http://${config.host}:${config.port}  (данные: ${config.dataDir})`);

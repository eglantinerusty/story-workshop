import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';
import { get, run, now, all } from './db.js';

export type User = { id: number; login: string; name: string };

declare module 'fastify' {
  interface FastifyRequest {
    user: User;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

export function createUser(login: string, name: string, password: string) {
  run('INSERT INTO users (login, name, password_hash, created_at) VALUES (?, ?, ?, ?)', login, name, hashPassword(password), now());
}
export function setPassword(login: string, password: string): boolean {
  return Number(run('UPDATE users SET password_hash = ? WHERE login = ?', hashPassword(password), login).changes) > 0;
}

export const userById = (id: number | null | undefined) =>
  id == null ? undefined : get<User>('SELECT id, login, name FROM users WHERE id = ?', id);

// Локальный пользователь настольного режима: создаётся один раз, пароль не используется
let desktopUser: User | undefined;
export function ensureDesktopUser(): User {
  if (!desktopUser) {
    const row = get<{ id: number }>('SELECT id FROM users WHERE login = ?', 'local');
    if (!row) createUser('local', 'Я', crypto.randomBytes(24).toString('hex'));
    desktopUser = userById(get<{ id: number }>('SELECT id FROM users WHERE login = ?', 'local')!.id)!;
  }
  return desktopUser;
}

const SESSION_COOKIE = 'sw_sid';

function cookieOpts() {
  return {
    path: config.cookiePath,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.production,
    maxAge: config.sessionDays * 86400,
  };
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public data?: unknown) {
    super(message);
  }
}

export function registerAuth(app: FastifyInstance) {
  // Проверка сессии и защита от CSRF для всех /api, кроме входа
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith('/api/')) return;
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'story-workshop') {
      return reply.code(403).send({ error: 'Запрос отклонён' });
    }
    if (config.desktop) {
      req.user = ensureDesktopUser();
      return;
    }
    if (req.url.startsWith('/api/auth/login')) return;
    const token = req.cookies[SESSION_COOKIE];
    const s = token
      ? get<{ user_id: number; expires_at: number }>('SELECT user_id, expires_at FROM sessions WHERE token = ?', token)
      : undefined;
    if (!s || s.expires_at < Date.now()) return reply.code(401).send({ error: 'Нужно войти' });
    const user = userById(s.user_id);
    if (!user) return reply.code(401).send({ error: 'Нужно войти' });
    req.user = user;
  });

  const attempts = new Map<string, { n: number; until: number }>();

  app.post<{ Body: { login?: string; password?: string } }>('/api/auth/login', async (req, reply) => {
    if (config.desktop) return { user: ensureDesktopUser() };
    const ip = req.ip;
    const a = attempts.get(ip);
    if (a && a.n >= 10 && a.until > Date.now()) return reply.code(429).send({ error: 'Слишком много попыток, подождите 15 минут' });
    const login = String(req.body?.login ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const row = get<User & { password_hash: string }>('SELECT * FROM users WHERE lower(login) = ?', login);
    if (!row || !verifyPassword(password, row.password_hash)) {
      const cur = a && a.until > Date.now() ? a : { n: 0, until: Date.now() + 15 * 60_000 };
      cur.n++;
      attempts.set(ip, cur);
      return reply.code(401).send({ error: 'Неверный логин или пароль' });
    }
    attempts.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
    run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', token, row.id, Date.now() + config.sessionDays * 86400_000);
    reply.setCookie(SESSION_COOKIE, token, cookieOpts());
    return { user: { id: row.id, login: row.login, name: row.name } };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) run('DELETE FROM sessions WHERE token = ?', token);
    reply.clearCookie(SESSION_COOKIE, { path: config.cookiePath });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => ({ user: req.user, desktop: config.desktop }));
  app.get('/api/users', async () => all<User>('SELECT id, login, name FROM users ORDER BY name'));
}

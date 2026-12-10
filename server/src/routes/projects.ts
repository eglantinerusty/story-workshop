import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../auth.js';
import { config } from '../config.js';
import { all, get, now, run } from '../db.js';
import { ensureProjectDirs, projectDir } from '../storage.js';
import { seedTemplates } from './templates.js';

export type ProjectRow = { id: string; name: string; calendar: string; created_at: string; created_by: number | null };

const MONTHS: [string, string, number][] = [
  ['Январь', 'января', 31], ['Февраль', 'февраля', 28], ['Март', 'марта', 31], ['Апрель', 'апреля', 30],
  ['Май', 'мая', 31], ['Июнь', 'июня', 30], ['Июль', 'июля', 31], ['Август', 'августа', 31],
  ['Сентябрь', 'сентября', 30], ['Октябрь', 'октября', 31], ['Ноябрь', 'ноября', 30], ['Декабрь', 'декабря', 31],
];

export const defaultCalendar = () => ({
  months: MONTHS.map(([name, genitive, days]) => ({ name, genitive, days })),
  eras: [{ name: '', startYear: 1 }],
  beforeFirstEra: 'до',
  templates: { day: '{D} {Mg} {Y} г. {E}', month: '{M} {Y} г. {E}', year: '{Y} г. {E}' },
});

export function getProject(id: string): ProjectRow {
  const p = get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
  if (!p) throw new HttpError(404, 'Проект не найден');
  return p;
}

const projectOut = (p: ProjectRow) => ({ id: p.id, name: p.name, calendar: JSON.parse(p.calendar), createdAt: p.created_at });

function cleanName(v: unknown): string {
  const s = String(v ?? '').trim().slice(0, 200);
  if (!s) throw new HttpError(400, 'Название не может быть пустым');
  return s;
}

function validateCalendar(c: any) {
  if (!c || !Array.isArray(c.months) || c.months.length === 0) throw new HttpError(400, 'В календаре должен быть хотя бы один месяц');
  const months = c.months.map((m: any) => {
    const days = Math.floor(Number(m?.days));
    if (!(days >= 1 && days <= 1000)) throw new HttpError(400, 'Число дней в месяце: от 1 до 1000');
    return { name: String(m?.name ?? '').slice(0, 60) || 'Месяц', genitive: String(m?.genitive ?? '').slice(0, 60), days };
  });
  const eras = (Array.isArray(c.eras) && c.eras.length ? c.eras : [{ name: '', startYear: 1 }])
    .map((e: any) => ({ name: String(e?.name ?? '').slice(0, 80), short: String(e?.short ?? '').slice(0, 20), startYear: Math.floor(Number(e?.startYear) || 1) }))
    .sort((a: any, b: any) => a.startYear - b.startYear);
  const t = c.templates ?? {};
  const d = defaultCalendar().templates;
  return {
    months,
    eras,
    beforeFirstEra: String(c.beforeFirstEra ?? 'до').slice(0, 30),
    templates: {
      day: String(t.day || d.day).slice(0, 100),
      month: String(t.month || d.month).slice(0, 100),
      year: String(t.year || d.year).slice(0, 100),
    },
  };
}

export function projectRoutes(app: FastifyInstance) {
  app.get('/api/projects', async () =>
    all<ProjectRow>('SELECT * FROM projects ORDER BY created_at').map(projectOut));

  app.get<{ Params: { pid: string } }>('/api/projects/:pid', async (req) => projectOut(getProject(req.params.pid)));

  app.post<{ Body: { name?: string } }>('/api/projects', async (req) => {
    const id = crypto.randomUUID();
    run('INSERT INTO projects (id, name, calendar, created_at, created_by) VALUES (?, ?, ?, ?, ?)',
      id, cleanName(req.body?.name), JSON.stringify(defaultCalendar()), now(), req.user.id);
    ensureProjectDirs(id);
    seedTemplates(id);
    return projectOut(getProject(id));
  });

  app.patch<{ Params: { pid: string }; Body: { name?: string } }>('/api/projects/:pid', async (req) => {
    getProject(req.params.pid);
    run('UPDATE projects SET name = ? WHERE id = ?', cleanName(req.body?.name), req.params.pid);
    return projectOut(getProject(req.params.pid));
  });

  app.put<{ Params: { pid: string }; Body: { calendar?: unknown } }>('/api/projects/:pid/calendar', async (req) => {
    getProject(req.params.pid);
    run('UPDATE projects SET calendar = ? WHERE id = ?', JSON.stringify(validateCalendar(req.body?.calendar)), req.params.pid);
    return projectOut(getProject(req.params.pid));
  });

  // Удаление проекта: данные на диске не стираются, а переносятся в deleted-projects
  app.delete<{ Params: { pid: string }; Body: { confirmName?: string } }>('/api/projects/:pid', async (req) => {
    const p = getProject(req.params.pid);
    if (req.body?.confirmName !== p.name) throw new HttpError(400, 'Для удаления введите точное название проекта');
    const dir = projectDir(p.id);
    const target = path.join(config.dataDir, 'deleted-projects', `${p.id}__${now().replace(/[:.]/g, '-')}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(dir)) fs.renameSync(dir, target);
    fs.writeFileSync(path.join(target + '.project.json'), JSON.stringify(p, null, 2));
    run('DELETE FROM projects WHERE id = ?', p.id);
    return { ok: true };
  });
}

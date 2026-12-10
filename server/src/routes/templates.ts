import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../auth.js';
import { all, get, now, run } from '../db.js';
import { type FieldDef, cleanFieldDefs, cleanTags, parseJson } from '../fields.js';
import { getProject } from './projects.js';

type TemplateRow = { id: string; project_id: string; name: string; fields: string; body: string; created_at: string; updated_at: string };

const out = (t: TemplateRow) => ({ id: t.id, name: t.name, fields: parseJson<FieldDef[]>(t.fields, []), body: t.body, updatedAt: t.updated_at });

const DEFAULTS: { name: string; fields: [string, FieldDef['type']][] }[] = [
  {
    name: 'Персонаж',
    fields: [
      ['Внешность', 'longtext'], ['Характер', 'longtext'], ['Биография', 'longtext'], ['Возраст', 'text'],
      ['Отношения', 'link'], ['Референсы', 'image'], ['Палитра', 'color'], ['Где появляется', 'link'],
    ],
  },
  {
    name: 'Локация',
    fields: [['Описание', 'longtext'], ['Где находится', 'text'], ['Референсы', 'image'], ['Кто связан', 'link']],
  },
];

export function seedTemplates(projectId: string) {
  const at = now();
  for (const t of DEFAULTS) {
    const fields = t.fields.map(([name, type]) => ({ id: crypto.randomUUID().slice(0, 8), name, type }));
    run('INSERT INTO templates (id, project_id, name, fields, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      crypto.randomUUID(), projectId, t.name, JSON.stringify(fields), '', at, at);
  }
}

function getTemplate(id: string): TemplateRow {
  const t = get<TemplateRow>('SELECT * FROM templates WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Шаблон не найден');
  return t;
}

const cleanName = (v: unknown) => {
  const s = String(v ?? '').trim().slice(0, 100);
  if (!s) throw new HttpError(400, 'Название шаблона не может быть пустым');
  return s;
};

export function templateRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/templates', async (req) => {
    getProject(req.params.pid);
    return all<TemplateRow>('SELECT * FROM templates WHERE project_id = ? ORDER BY name', req.params.pid).map(out);
  });

  app.post<{ Params: { pid: string }; Body: { name?: string; fields?: unknown; body?: string } }>('/api/projects/:pid/templates', async (req) => {
    getProject(req.params.pid);
    const id = crypto.randomUUID();
    const at = now();
    run('INSERT INTO templates (id, project_id, name, fields, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, req.params.pid, cleanName(req.body?.name), JSON.stringify(cleanFieldDefs(req.body?.fields)), String(req.body?.body ?? '').slice(0, 100_000), at, at);
    return out(getTemplate(id));
  });

  app.put<{ Params: { id: string }; Body: { name?: string; fields?: unknown; body?: string } }>('/api/templates/:id', async (req) => {
    const t = getTemplate(req.params.id);
    run('UPDATE templates SET name = ?, fields = ?, body = ?, updated_at = ? WHERE id = ?',
      cleanName(req.body?.name), JSON.stringify(cleanFieldDefs(req.body?.fields)), String(req.body?.body ?? '').slice(0, 100_000), now(), t.id);
    return out(getTemplate(t.id));
  });

  // Записи, созданные по шаблону, остаются как есть — у них свои копии полей
  app.delete<{ Params: { id: string } }>('/api/templates/:id', async (req) => {
    const t = getTemplate(req.params.id);
    run('DELETE FROM templates WHERE id = ?', t.id);
    run('UPDATE nodes SET template_id = NULL WHERE template_id = ?', t.id);
    return { ok: true };
  });

  // Все теги проекта с количеством записей
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/tags', async (req) => {
    getProject(req.params.pid);
    const counts = new Map<string, number>();
    for (const r of all<{ tags: string }>("SELECT tags FROM nodes WHERE project_id = ? AND kind = 'note' AND deleted_at IS NULL AND tags != '[]'", req.params.pid)) {
      for (const t of cleanTags(parseJson(r.tags, []))) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag, 'ru'));
  });
}

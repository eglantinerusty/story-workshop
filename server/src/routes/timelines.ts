import crypto from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError, type User } from '../auth.js';
import { all, get, now, run, tx } from '../db.js';
import { projectDir, writeAtomic } from '../storage.js';
import { getProject } from './projects.js';

type TimelineRow = { id: string; project_id: string; name: string; view: string | null; legend: string; position: number | null; created_at: string; created_by: number | null };
type LaneRow = { id: string; timeline_id: string; name: string; color: string; position: number };
type EventRow = {
  id: string; timeline_id: string; lane_id: string; title: string; description: string; color: string | null;
  start: number; duration: number; notes: string; version: number;
  created_at: string; created_by: number | null; updated_at: string; updated_by: number | null;
};

const LANE_COLORS = ['#8a5a2b', '#4f7a5a', '#4a6a8f', '#8f4a6a', '#7a6a2b', '#5a4f8a', '#2b7a7a'];

type LegendItem = { color: string; label: string };
const legendOf = (json: string | null): LegendItem[] => {
  try { const v = JSON.parse(json || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
};
/** Легенда цветов: только цвет #rrggbb и подпись, без повторов цвета */
function cleanLegend(v: unknown): LegendItem[] {
  if (!Array.isArray(v)) throw new HttpError(400, 'Неверная легенда');
  const out: LegendItem[] = [];
  for (const it of v.slice(0, 40)) {
    const c = color((it as LegendItem)?.color);
    const label = String((it as LegendItem)?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (c && label && !out.some((o) => o.color.toLowerCase() === c.toLowerCase())) out.push({ color: c, label });
  }
  return out;
}
export const timelineLegend = (t: { legend: string | null }) => legendOf(t.legend);
const tlOut = (t: TimelineRow) => ({ id: t.id, projectId: t.project_id, name: t.name, position: t.position, view: t.view ? JSON.parse(t.view) : null, legend: legendOf(t.legend), createdAt: t.created_at });
const laneOut = (l: LaneRow) => ({ id: l.id, name: l.name, color: l.color, position: l.position });
const eventOut = (e: EventRow) => ({
  id: e.id, timelineId: e.timeline_id, laneId: e.lane_id, title: e.title, description: e.description, color: e.color,
  start: e.start, duration: e.duration, notes: JSON.parse(e.notes) as string[], version: e.version,
  updatedAt: e.updated_at, updatedBy: e.updated_by,
});

function getTimeline(id: string): TimelineRow {
  const t = get<TimelineRow>('SELECT * FROM timelines WHERE id = ?', id);
  if (!t) throw new HttpError(404, 'Таймлайн не найден');
  return t;
}
function getLane(id: string): LaneRow {
  const l = get<LaneRow>('SELECT * FROM lanes WHERE id = ?', id);
  if (!l) throw new HttpError(404, 'Дорожка не найдена');
  return l;
}
function getEvent(id: string): EventRow {
  const e = get<EventRow>('SELECT * FROM events WHERE id = ?', id);
  if (!e) throw new HttpError(404, 'Событие не найдено (возможно, его удалили)');
  return e;
}

const cleanName = (v: unknown, what = 'Название') => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!s) throw new HttpError(400, `${what} не может быть пустым`);
  return s;
};
const int = (v: unknown, what: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1e12) throw new HttpError(400, `Неверное значение: ${what}`);
  return Math.round(n);
};
const color = (v: unknown) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : null);
const noteIds = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string').slice(0, 50))] : []);

function logEvent(e: EventRow, action: string, user: User) {
  run('INSERT INTO event_history (event_id, timeline_id, version, action, snapshot, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    e.id, e.timeline_id, e.version, action, JSON.stringify(eventOut(e)), user.id, now());
}

export function timelineRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/timelines', async (req) => {
    getProject(req.params.pid);
    return all<TimelineRow>('SELECT * FROM timelines WHERE project_id = ? ORDER BY created_at', req.params.pid).map(tlOut);
  });

  app.post<{ Params: { pid: string }; Body: { name?: string } }>('/api/projects/:pid/timelines', async (req) => {
    const p = getProject(req.params.pid);
    const id = crypto.randomUUID();
    tx(() => {
      run('INSERT INTO timelines (id, project_id, name, created_at, created_by, position) VALUES (?, ?, ?, ?, ?, (SELECT MAX(position) + 1 FROM timelines WHERE project_id = ?))', id, p.id, cleanName(req.body?.name), now(), req.user.id, p.id);
      run('INSERT INTO lanes (id, timeline_id, name, color, position) VALUES (?, ?, ?, ?, 0)', crypto.randomUUID(), id, 'Основная линия', LANE_COLORS[0]);
    });
    return tlOut(getTimeline(id));
  });

  app.patch<{ Params: { tid: string }; Body: { name?: string; view?: unknown; legend?: unknown } }>('/api/timelines/:tid', async (req) => {
    const t = getTimeline(req.params.tid);
    if (req.body?.name !== undefined) run('UPDATE timelines SET name = ? WHERE id = ?', cleanName(req.body.name), t.id);
    if (req.body?.legend !== undefined) run('UPDATE timelines SET legend = ? WHERE id = ?', JSON.stringify(cleanLegend(req.body.legend)), t.id);
    if (req.body?.view !== undefined) run('UPDATE timelines SET view = ? WHERE id = ?', JSON.stringify(req.body.view).slice(0, 2000), t.id);
    return tlOut(getTimeline(t.id));
  });

  // Удаление таймлайна: снимок сохраняется в _trash/timelines на диске
  app.delete<{ Params: { tid: string } }>('/api/timelines/:tid', async (req) => {
    const t = getTimeline(req.params.tid);
    const snapshot = {
      timeline: tlOut(t), deletedAt: now(), deletedBy: req.user.name,
      lanes: all<LaneRow>('SELECT * FROM lanes WHERE timeline_id = ?', t.id).map(laneOut),
      events: all<EventRow>('SELECT * FROM events WHERE timeline_id = ?', t.id).map(eventOut),
    };
    writeAtomic(path.join(projectDir(t.project_id), '_trash', 'timelines', `${t.id}.json`), JSON.stringify(snapshot, null, 2));
    run('DELETE FROM timelines WHERE id = ?', t.id);
    return { ok: true };
  });

  app.get<{ Params: { tid: string } }>('/api/timelines/:tid', async (req) => {
    const t = getTimeline(req.params.tid);
    return {
      timeline: tlOut(t),
      lanes: all<LaneRow>('SELECT * FROM lanes WHERE timeline_id = ? ORDER BY position', t.id).map(laneOut),
      events: all<EventRow>('SELECT * FROM events WHERE timeline_id = ? ORDER BY start', t.id).map(eventOut),
    };
  });

  // ---------- Дорожки ----------
  app.post<{ Params: { tid: string }; Body: { name?: string; color?: string } }>('/api/timelines/:tid/lanes', async (req) => {
    const t = getTimeline(req.params.tid);
    const pos = get<{ m: number | null }>('SELECT MAX(position) AS m FROM lanes WHERE timeline_id = ?', t.id)?.m ?? -1;
    const id = crypto.randomUUID();
    run('INSERT INTO lanes (id, timeline_id, name, color, position) VALUES (?, ?, ?, ?, ?)',
      id, t.id, cleanName(req.body?.name), color(req.body?.color) ?? LANE_COLORS[(pos + 1) % LANE_COLORS.length], pos + 1);
    return laneOut(getLane(id));
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; color?: string } }>('/api/lanes/:id', async (req) => {
    const l = getLane(req.params.id);
    if (req.body?.name !== undefined) run('UPDATE lanes SET name = ? WHERE id = ?', cleanName(req.body.name), l.id);
    const c = color(req.body?.color);
    if (c) run('UPDATE lanes SET color = ? WHERE id = ?', c, l.id);
    return laneOut(getLane(l.id));
  });

  app.post<{ Params: { tid: string }; Body: { ids?: string[] } }>('/api/timelines/:tid/lanes/order', async (req) => {
    const t = getTimeline(req.params.tid);
    const ids = req.body?.ids ?? [];
    tx(() => ids.forEach((id, i) => run('UPDATE lanes SET position = ? WHERE id = ? AND timeline_id = ?', i, id, t.id)));
    return { ok: true };
  });

  // Удаление дорожки: события переносятся на другую дорожку
  app.delete<{ Params: { id: string }; Body: { moveTo?: string } }>('/api/lanes/:id', async (req) => {
    const l = getLane(req.params.id);
    const others = all<LaneRow>('SELECT * FROM lanes WHERE timeline_id = ? AND id != ? ORDER BY position', l.timeline_id, l.id);
    if (!others.length) throw new HttpError(400, 'Нельзя удалить единственную дорожку');
    const target = others.find((o) => o.id === req.body?.moveTo) ?? others[0];
    tx(() => {
      for (const e of all<EventRow>('SELECT * FROM events WHERE lane_id = ?', l.id)) {
        run('UPDATE events SET lane_id = ?, version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?', target.id, now(), req.user.id, e.id);
        logEvent(getEvent(e.id), `перенесено с удалённой дорожки «${l.name}»`, req.user);
      }
      run('DELETE FROM lanes WHERE id = ?', l.id);
    });
    return { ok: true, movedTo: target.id };
  });

  // ---------- События ----------
  type EventBody = {
    laneId?: string; title?: string; description?: string; color?: string | null;
    start?: number; duration?: number; notes?: string[]; baseVersion?: number;
  };

  app.post<{ Params: { tid: string }; Body: EventBody }>('/api/timelines/:tid/events', async (req) => {
    const t = getTimeline(req.params.tid);
    const b = req.body ?? {};
    const lane = getLane(String(b.laneId));
    if (lane.timeline_id !== t.id) throw new HttpError(400, 'Дорожка из другого таймлайна');
    const id = crypto.randomUUID();
    const at = now();
    run(`INSERT INTO events (id, timeline_id, lane_id, title, description, color, start, duration, notes, version, created_at, created_by, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      id, t.id, lane.id, cleanName(b.title, 'Название события'), String(b.description ?? '').slice(0, 20000), color(b.color),
      int(b.start ?? 0, 'начало'), Math.max(0, int(b.duration ?? 0, 'длительность')), JSON.stringify(noteIds(b.notes)),
      at, req.user.id, at, req.user.id);
    const e = getEvent(id);
    logEvent(e, 'создано', req.user);
    return eventOut(e);
  });

  app.patch<{ Params: { id: string }; Body: EventBody }>('/api/events/:id', async (req, reply) => {
    const e = getEvent(req.params.id);
    const b = req.body ?? {};
    if (b.baseVersion !== e.version) {
      return reply.code(409).send({ error: 'Событие уже изменили', current: eventOut(e) });
    }
    const next = { ...e };
    if (b.laneId !== undefined) {
      const lane = getLane(b.laneId);
      if (lane.timeline_id !== e.timeline_id) throw new HttpError(400, 'Дорожка из другого таймлайна');
      next.lane_id = lane.id;
    }
    if (b.title !== undefined) next.title = cleanName(b.title, 'Название события');
    if (b.description !== undefined) next.description = String(b.description).slice(0, 20000);
    if (b.color !== undefined) next.color = color(b.color);
    if (b.start !== undefined) next.start = int(b.start, 'начало');
    if (b.duration !== undefined) next.duration = Math.max(0, int(b.duration, 'длительность'));
    if (b.notes !== undefined) next.notes = JSON.stringify(noteIds(b.notes));
    run(`UPDATE events SET lane_id = ?, title = ?, description = ?, color = ?, start = ?, duration = ?, notes = ?,
         version = version + 1, updated_at = ?, updated_by = ? WHERE id = ?`,
      next.lane_id, next.title, next.description, next.color, next.start, next.duration, next.notes, now(), req.user.id, e.id);
    const fresh = getEvent(e.id);
    logEvent(fresh, 'изменено', req.user);
    return eventOut(fresh);
  });

  app.delete<{ Params: { id: string } }>('/api/events/:id', async (req) => {
    const e = getEvent(req.params.id);
    logEvent(e, 'удалено', req.user);
    run('DELETE FROM events WHERE id = ?', e.id);
    run("DELETE FROM comments WHERE target_type = 'event' AND target_id = ?", e.id);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/events/:id/history', async (req) =>
    all<{ version: number; action: string; snapshot: string; user_id: number; created_at: string }>(
      'SELECT version, action, snapshot, user_id, created_at FROM event_history WHERE event_id = ? ORDER BY id DESC', req.params.id,
    ).map((h) => ({ version: h.version, action: h.action, snapshot: JSON.parse(h.snapshot), userId: h.user_id, createdAt: h.created_at })));

  // На каких таймлайнах упоминается запись
  app.get<{ Params: { id: string } }>('/api/notes/:id/events', async (req) =>
    all<EventRow & { timeline_name: string }>(
      `SELECT events.*, timelines.name AS timeline_name FROM events JOIN timelines ON timelines.id = events.timeline_id
       WHERE events.notes LIKE ? ORDER BY timelines.name, events.start`, `%"${req.params.id.replace(/[%_"]/g, '')}"%`,
    ).map((e) => ({ ...eventOut(e), timelineName: e.timeline_name })));

  // Все события проекта (для «добавить с таймлайна» на пазлах)
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/events', async (req) =>
    all<EventRow & { timeline_name: string }>(
      `SELECT events.*, timelines.name AS timeline_name FROM events JOIN timelines ON timelines.id = events.timeline_id
       WHERE timelines.project_id = ? ORDER BY timelines.name, events.start`, getProject(req.params.pid).id,
    ).map((e) => ({ ...eventOut(e), timelineName: e.timeline_name })));
}

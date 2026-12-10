import crypto from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../auth.js';
import { all, get, now, run, tx } from '../db.js';
import { projectDir, writeAtomic } from '../storage.js';
import { parseJson } from '../fields.js';
import { getProject } from './projects.js';

type BoardRow = { id: string; project_id: string; name: string; legend: string; position: number | null; created_at: string; created_by: number | null; updated_at: string };
/** Легенда цветов: kind card — цвет события, edge — цвет связи */
type LegendItem = { color: string; label: string; kind: 'card' | 'edge' };
type CardRow = {
  id: string; board_id: string; title: string; description: string; color: string | null;
  x: number; y: number; notes: string; event_id: string | null;
  updated_at: string; updated_by: number | null;
};
/** Карточка вместе с данными события таймлайна (если оно ещё живо) */
type CardWithEvent = CardRow & {
  ev_title: string | null; ev_start: number | null; ev_duration: number | null;
  ev_timeline_id: string | null; ev_timeline_name: string | null;
};
type EdgeRow = {
  id: string; board_id: string; from_id: string; to_id: string; label: string; color: string | null;
  dashed: number; arrow: string; bend: number | null; updated_at: string; updated_by: number | null;
};

export const ARROWS = ['none', 'end', 'both'] as const;
const CARD_SELECT = `SELECT bc.*, e.title AS ev_title, e.start AS ev_start, e.duration AS ev_duration,
  e.timeline_id AS ev_timeline_id, t.name AS ev_timeline_name
  FROM board_cards bc
  LEFT JOIN events e ON e.id = bc.event_id
  LEFT JOIN timelines t ON t.id = e.timeline_id`;

const boardOut = (b: BoardRow) => ({
  id: b.id, projectId: b.project_id, name: b.name, position: b.position, legend: legendOf(b.legend), createdAt: b.created_at, updatedAt: b.updated_at,
});
const legendOf = (json: string): LegendItem[] =>
  parseJson<Partial<LegendItem>[]>(json, []).filter((l) => l.kind === 'card' || l.kind === 'edge') as LegendItem[];
const cardOut = (c: CardWithEvent) => ({
  id: c.id, title: c.title, description: c.description, color: c.color, x: c.x, y: c.y,
  notes: parseJson<string[]>(c.notes, []), eventId: c.event_id,
  event: c.event_id ? (c.ev_title != null
    ? { title: c.ev_title, start: c.ev_start!, duration: c.ev_duration!, timelineId: c.ev_timeline_id, timelineName: c.ev_timeline_name }
    : null) : undefined,
  updatedAt: c.updated_at, updatedBy: c.updated_by,
});
const edgeOut = (e: EdgeRow) => ({
  id: e.id, from: e.from_id, to: e.to_id, label: e.label, color: e.color, dashed: !!e.dashed, arrow: e.arrow, bend: e.bend,
  updatedAt: e.updated_at, updatedBy: e.updated_by,
});

function getBoard(id: string): BoardRow {
  const b = get<BoardRow>('SELECT * FROM boards WHERE id = ?', id);
  if (!b) throw new HttpError(404, 'Пазл не найден');
  return b;
}
function getCard(id: string): CardWithEvent {
  const c = get<CardWithEvent>(`${CARD_SELECT} WHERE bc.id = ?`, id);
  if (!c) throw new HttpError(404, 'Событие не найдено (возможно, его удалили)');
  return c;
}
function getEdge(id: string): EdgeRow {
  const e = get<EdgeRow>('SELECT * FROM board_edges WHERE id = ?', id);
  if (!e) throw new HttpError(404, 'Связь не найдена (возможно, её удалили)');
  return e;
}

const cleanName = (v: unknown) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!s) throw new HttpError(400, 'Название не может быть пустым');
  return s;
};
const cleanTitle = (v: unknown) => cleanName(v);
const cleanDesc = (v: unknown) => String(v ?? '').slice(0, 20000);
const cleanLabel = (v: unknown, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const coord = (v: unknown, what: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1e6) throw new HttpError(400, `Неверное значение: ${what}`);
  return Math.round(n * 10) / 10;
};
const color = (v: unknown) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : null);
const arrow = (v: unknown, fallback: string) => ((ARROWS as readonly string[]).includes(String(v)) ? String(v) : fallback);
const bendOf = (v: unknown) => (v === null ? null : Math.max(-5000, Math.min(5000, coord(v, 'изгиб'))));
const touch = (boardId: string) => run('UPDATE boards SET updated_at = ? WHERE id = ?', now(), boardId);

/** Записи этого проекта, не в корзине */
function checkNotes(projectId: string, ids: string[]) {
  for (const id of ids) {
    const n = get<{ project_id: string; kind: string; deleted_at: string | null }>('SELECT project_id, kind, deleted_at FROM nodes WHERE id = ?', id);
    if (!n || n.project_id !== projectId || n.kind !== 'note' || n.deleted_at) throw new HttpError(400, 'Запись не найдена');
  }
}

/** Событие таймлайна этого проекта */
function checkEvent(projectId: string, eventId: string) {
  const e = get<{ project_id: string }>('SELECT t.project_id FROM events e JOIN timelines t ON t.id = e.timeline_id WHERE e.id = ?', eventId);
  if (!e || e.project_id !== projectId) throw new HttpError(400, 'Событие таймлайна не найдено');
}

export function boardRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/boards', async (req) => {
    getProject(req.params.pid);
    return all<BoardRow>('SELECT * FROM boards WHERE project_id = ? ORDER BY created_at', req.params.pid).map(boardOut);
  });

  app.post<{ Params: { pid: string }; Body: { name?: string } }>('/api/projects/:pid/boards', async (req) => {
    const p = getProject(req.params.pid);
    const id = crypto.randomUUID();
    run('INSERT INTO boards (id, project_id, name, created_at, created_by, updated_at, position) VALUES (?, ?, ?, ?, ?, ?, (SELECT MAX(position) + 1 FROM boards WHERE project_id = ?))', id, p.id, cleanName(req.body?.name), now(), req.user.id, now(), p.id);
    return boardOut(getBoard(id));
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; legend?: unknown } }>('/api/boards/:id', async (req) => {
    const b = getBoard(req.params.id);
    if (req.body?.name !== undefined) run('UPDATE boards SET name = ? WHERE id = ?', cleanName(req.body.name), b.id);
    if (req.body?.legend !== undefined) {
      if (!Array.isArray(req.body.legend)) throw new HttpError(400, 'Неверная легенда');
      const seen = new Set<string>();
      const legend: LegendItem[] = [];
      for (const it of req.body.legend.slice(0, 120) as { color?: unknown; label?: unknown; kind?: unknown }[]) {
        const kind = it?.kind === 'edge' ? 'edge' : 'card';
        const c = color(it?.color)?.toLowerCase();
        const label = cleanLabel(it?.label, 80);
        if (!c || !label || seen.has(kind + c)) continue;
        seen.add(kind + c);
        legend.push({ color: c, label, kind });
      }
      run('UPDATE boards SET legend = ? WHERE id = ?', JSON.stringify(legend), b.id);
    }
    run('UPDATE boards SET updated_at = ? WHERE id = ?', now(), b.id);
    return boardOut(getBoard(b.id));
  });

  // Удаление пазла: снимок сохраняется в _trash/boards на диске
  app.delete<{ Params: { id: string } }>('/api/boards/:id', async (req) => {
    const b = getBoard(req.params.id);
    const snapshot = {
      board: boardOut(b), deletedAt: now(), deletedBy: req.user.name,
      cards: all<CardWithEvent>(`${CARD_SELECT} WHERE bc.board_id = ?`, b.id).map(cardOut),
      edges: all<EdgeRow>('SELECT * FROM board_edges WHERE board_id = ?', b.id).map(edgeOut),
    };
    writeAtomic(path.join(projectDir(b.project_id), '_trash', 'boards', `${b.id}.json`), JSON.stringify(snapshot, null, 2));
    run('DELETE FROM boards WHERE id = ?', b.id);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/boards/:id', async (req) => {
    const b = getBoard(req.params.id);
    return {
      board: boardOut(b),
      cards: all<CardWithEvent>(`${CARD_SELECT} WHERE bc.board_id = ?`, b.id).map(cardOut),
      edges: all<EdgeRow>('SELECT * FROM board_edges WHERE board_id = ?', b.id).map(edgeOut),
    };
  });

  // ---------- События (карточки) ----------
  type CardBody = { title?: string; description?: string; color?: string | null; x?: number; y?: number; notes?: string[]; eventId?: string | null };

  app.post<{ Params: { id: string }; Body: CardBody }>('/api/boards/:id/cards', async (req) => {
    const b = getBoard(req.params.id);
    const body = req.body ?? {};
    const title = cleanTitle(body.title);
    const notes = (Array.isArray(body.notes) ? body.notes.filter((x): x is string => typeof x === 'string').slice(0, 50) : []);
    checkNotes(b.project_id, notes);
    const eventId = body.eventId ? String(body.eventId) : null;
    if (eventId) checkEvent(b.project_id, eventId);
    const id = crypto.randomUUID();
    run('INSERT INTO board_cards (id, board_id, title, description, color, x, y, notes, event_id, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, b.id, title, cleanDesc(body.description), color(body.color), coord(body.x ?? 0, 'x'), coord(body.y ?? 0, 'y'),
      JSON.stringify(notes), eventId, now(), req.user.id);
    touch(b.id);
    return cardOut(getCard(id));
  });

  app.patch<{ Params: { id: string }; Body: CardBody }>('/api/board-cards/:id', async (req) => {
    const c = getCard(req.params.id);
    const b = req.body ?? {};
    const next = {
      title: b.title !== undefined ? cleanTitle(b.title) : c.title,
      description: b.description !== undefined ? cleanDesc(b.description) : c.description,
      color: b.color !== undefined ? color(b.color) : c.color,
      x: b.x !== undefined ? coord(b.x, 'x') : c.x,
      y: b.y !== undefined ? coord(b.y, 'y') : c.y,
      notes: c.notes,
      event_id: c.event_id,
    };
    if (b.notes !== undefined) {
      const notes = Array.isArray(b.notes) ? [...new Set(b.notes.filter((x): x is string => typeof x === 'string'))].slice(0, 50) : [];
      checkNotes(getBoard(c.board_id).project_id, notes);
      next.notes = JSON.stringify(notes);
    }
    if (b.eventId !== undefined) {
      if (b.eventId === null) next.event_id = null;
      else {
        checkEvent(getBoard(c.board_id).project_id, String(b.eventId));
        next.event_id = String(b.eventId);
      }
    }
    run('UPDATE board_cards SET title = ?, description = ?, color = ?, x = ?, y = ?, notes = ?, event_id = ?, updated_at = ?, updated_by = ? WHERE id = ?',
      next.title, next.description, next.color, next.x, next.y, next.notes, next.event_id, now(), req.user.id, c.id);
    touch(c.board_id);
    return cardOut(getCard(c.id));
  });

  // Перемещение нескольких карточек сразу (например, после «выровнять по датам»)
  app.post<{ Params: { id: string }; Body: { positions?: { id: string; x: number; y: number }[] } }>('/api/boards/:id/positions', async (req) => {
    const b = getBoard(req.params.id);
    const list = Array.isArray(req.body?.positions) ? req.body!.positions!.slice(0, 2000) : [];
    tx(() => {
      for (const p of list) {
        run('UPDATE board_cards SET x = ?, y = ?, updated_at = ?, updated_by = ? WHERE id = ? AND board_id = ?',
          coord(p.x, 'x'), coord(p.y, 'y'), now(), req.user.id, String(p.id), b.id);
      }
    });
    touch(b.id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/board-cards/:id', async (req) => {
    const c = getCard(req.params.id);
    tx(() => {
      run('DELETE FROM board_edges WHERE from_id = ? OR to_id = ?', c.id, c.id);
      run('DELETE FROM board_cards WHERE id = ?', c.id);
    });
    touch(c.board_id);
    return { ok: true };
  });

  // ---------- Связи ----------
  type EdgeBody = { from?: string; to?: string; label?: string; color?: string | null; dashed?: boolean; arrow?: string; bend?: number | null };

  app.post<{ Params: { id: string }; Body: EdgeBody }>('/api/boards/:id/edges', async (req) => {
    const b = getBoard(req.params.id);
    const body = req.body ?? {};
    const from = getCard(String(body.from ?? ''));
    const to = getCard(String(body.to ?? ''));
    if (from.board_id !== b.id || to.board_id !== b.id) throw new HttpError(400, 'События с другого пазла');
    if (from.id === to.id) throw new HttpError(400, 'Нельзя связать событие с самим собой');
    const id = crypto.randomUUID();
    run('INSERT INTO board_edges (id, board_id, from_id, to_id, label, color, dashed, arrow, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, b.id, from.id, to.id, cleanLabel(body.label, 120), color(body.color), body.dashed ? 1 : 0, arrow(body.arrow, 'end'), now(), req.user.id);
    touch(b.id);
    return edgeOut(getEdge(id));
  });

  app.patch<{ Params: { id: string }; Body: EdgeBody & { reverse?: boolean } }>('/api/board-edges/:id', async (req) => {
    const e = getEdge(req.params.id);
    const b = req.body ?? {};
    const [from, to] = b.reverse ? [e.to_id, e.from_id] : [e.from_id, e.to_id];
    let bend = b.bend !== undefined ? bendOf(b.bend) : e.bend;
    if (b.reverse && bend !== null) bend = -bend; // дуга остаётся на той же стороне
    run('UPDATE board_edges SET from_id = ?, to_id = ?, label = ?, color = ?, dashed = ?, arrow = ?, bend = ?, updated_at = ?, updated_by = ? WHERE id = ?',
      from, to,
      b.label !== undefined ? cleanLabel(b.label, 120) : e.label,
      b.color !== undefined ? color(b.color) : e.color,
      b.dashed !== undefined ? (b.dashed ? 1 : 0) : e.dashed,
      b.arrow !== undefined ? arrow(b.arrow, e.arrow) : e.arrow,
      bend, now(), req.user.id, e.id);
    touch(e.board_id);
    return edgeOut(getEdge(e.id));
  });

  app.delete<{ Params: { id: string } }>('/api/board-edges/:id', async (req) => {
    const e = getEdge(req.params.id);
    run('DELETE FROM board_edges WHERE id = ?', e.id);
    touch(e.board_id);
    return { ok: true };
  });

  // На каких пазлах упоминается запись (для блока «Где упоминается»)
  app.get<{ Params: { id: string } }>('/api/notes/:id/boards', async (req) => {
    const rows = all<{ id: string; name: string }>(
      'SELECT DISTINCT boards.id, boards.name FROM boards JOIN board_cards ON board_cards.board_id = boards.id WHERE boards.project_id = (SELECT project_id FROM nodes WHERE id = ?) AND board_cards.notes LIKE ? ORDER BY boards.name',
      req.params.id, `%"${req.params.id.replace(/[%_"]/g, '')}"%`);
    return rows;
  });
}

/** Для экспорта: пазлы проекта (карточки с данными событий для дат) */
export function boardsForExport(projectId: string) {
  return all<BoardRow>('SELECT * FROM boards WHERE project_id = ? ORDER BY name', projectId).map((b) => ({
    board: boardOut(b),
    cards: all<CardWithEvent>(`${CARD_SELECT} WHERE bc.board_id = ?`, b.id).map(cardOut),
    edges: all<EdgeRow>('SELECT * FROM board_edges WHERE board_id = ?', b.id).map(edgeOut),
  }));
}

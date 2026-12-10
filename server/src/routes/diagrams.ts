import crypto from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../auth.js';
import { all, get, now, run, tx } from '../db.js';
import { projectDir, writeAtomic } from '../storage.js';
import { parseJson, type Field } from '../fields.js';
import { getProject } from './projects.js';

type DiagramRow = { id: string; project_id: string; name: string; legend: string; position: number | null; created_at: string; created_by: number | null; updated_at: string };
/** kind: card — цвет рамки карточки, edge — цвет связи; у каждого вида своя легенда */
/** kind badge — значок: icon — id иконки, color — цвет значка */
type LegendItem = { color: string; label: string; kind: 'card' | 'edge' | 'badge'; icon?: string };
const ICON_ID = /^[a-z0-9-]{1,40}$/;
const cleanBadges = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && ICON_ID.test(x)))].slice(0, 6) : []);
/** Старая легенда (без kind) относилась к обоим видам — показываем её в обоих разделах */
const legendOf = (json: string): LegendItem[] =>
  parseJson<Partial<LegendItem>[]>(json, []).flatMap((l) =>
    l.kind === 'card' || l.kind === 'edge' || l.kind === 'badge' ? [l as LegendItem] : [{ ...l, kind: 'card' } as LegendItem, { ...l, kind: 'edge' } as LegendItem]);
type CardRow = { id: string; diagram_id: string; note_id: string | null; label: string; color: string | null; dashed: number; color2: string | null; dashed2: number; badges: string; x: number; y: number; updated_at: string; updated_by: number | null };
type EdgeRow = {
  id: string; diagram_id: string; from_id: string; to_id: string; label: string; color: string | null;
  dashed: number; arrow: string; bend: number | null; updated_at: string; updated_by: number | null;
};
type NoteInfoRow = { id: string; name: string; status: string | null; fields: string; deleted_at: string | null; variant_of: string | null };

export const ARROWS = ['none', 'end', 'both'] as const;

const diagramOut = (d: DiagramRow) => ({
  id: d.id, projectId: d.project_id, name: d.name, position: d.position, legend: legendOf(d.legend), createdAt: d.created_at, updatedAt: d.updated_at,
});
const edgeOut = (e: EdgeRow) => ({
  id: e.id, from: e.from_id, to: e.to_id, label: e.label, color: e.color, dashed: !!e.dashed, arrow: e.arrow, bend: e.bend,
  updatedAt: e.updated_at, updatedBy: e.updated_by,
});

/** Первая картинка из полей записи — портрет персонажа на карточке */
function firstImage(fieldsJson: string): string | null {
  for (const f of parseJson<Field[]>(fieldsJson, [])) {
    if (f.type === 'image' && Array.isArray(f.value) && f.value.length) {
      const v = String(f.value[0]);
      return v.startsWith('media:') ? v.slice(6) : v;
    }
  }
  return null;
}

function cardsOut(cards: CardRow[]) {
  const ids = [...new Set(cards.map((c) => c.note_id).filter((x): x is string => !!x))];
  const info = new Map<string, NoteInfoRow>();
  if (ids.length) {
    for (const n of all<NoteInfoRow>(`SELECT id, name, status, fields, deleted_at, variant_of FROM nodes WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)) info.set(n.id, n);
  }
  return cards.map((c) => {
    const n = c.note_id ? info.get(c.note_id) : undefined;
    return {
      id: c.id, noteId: c.note_id, label: c.label, color: c.color, dashed: !!c.dashed, color2: c.color2, dashed2: !!c.dashed2, badges: parseJson<string[]>(c.badges, []), x: c.x, y: c.y, updatedAt: c.updated_at, updatedBy: c.updated_by,
      note: c.note_id ? (n && !n.deleted_at ? { name: n.name, status: n.status, image: firstImage(n.fields) } : null) : undefined,
    };
  });
}

function getDiagram(id: string): DiagramRow {
  const d = get<DiagramRow>('SELECT * FROM diagrams WHERE id = ?', id);
  if (!d) throw new HttpError(404, 'Схема не найдена');
  return d;
}
function getCard(id: string): CardRow {
  const c = get<CardRow>('SELECT * FROM diagram_cards WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Карточка не найдена (возможно, её удалили)');
  return c;
}
function getEdge(id: string): EdgeRow {
  const e = get<EdgeRow>('SELECT * FROM diagram_edges WHERE id = ?', id);
  if (!e) throw new HttpError(404, 'Связь не найдена (возможно, её удалили)');
  return e;
}

const cleanName = (v: unknown) => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!s) throw new HttpError(400, 'Название не может быть пустым');
  return s;
};
const cleanLabel = (v: unknown, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const coord = (v: unknown, what: string) => {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > 1e6) throw new HttpError(400, `Неверное значение: ${what}`);
  return Math.round(n * 10) / 10;
};
const color = (v: unknown) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : null);
const touch = (diagramId: string) => run('UPDATE diagrams SET updated_at = ? WHERE id = ?', now(), diagramId);

/** Запись этого проекта, не в корзине и не вариант */
function checkNote(projectId: string, noteId: string) {
  const n = get<{ project_id: string; kind: string; deleted_at: string | null; variant_of: string | null }>('SELECT project_id, kind, deleted_at, variant_of FROM nodes WHERE id = ?', noteId);
  if (!n || n.project_id !== projectId || n.kind !== 'note' || n.deleted_at) throw new HttpError(400, 'Запись не найдена');
  if (n.variant_of) throw new HttpError(400, 'На схему можно добавить только основную запись, не вариант');
}

export function diagramRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/diagrams', async (req) => {
    getProject(req.params.pid);
    return all<DiagramRow>('SELECT * FROM diagrams WHERE project_id = ? ORDER BY created_at', req.params.pid).map(diagramOut);
  });

  app.post<{ Params: { pid: string }; Body: { name?: string } }>('/api/projects/:pid/diagrams', async (req) => {
    const p = getProject(req.params.pid);
    const id = crypto.randomUUID();
    run('INSERT INTO diagrams (id, project_id, name, created_at, created_by, updated_at, position) VALUES (?, ?, ?, ?, ?, ?, (SELECT MAX(position) + 1 FROM diagrams WHERE project_id = ?))', id, p.id, cleanName(req.body?.name), now(), req.user.id, now(), p.id);
    return diagramOut(getDiagram(id));
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; legend?: unknown } }>('/api/diagrams/:id', async (req) => {
    const d = getDiagram(req.params.id);
    if (req.body?.name !== undefined) run('UPDATE diagrams SET name = ? WHERE id = ?', cleanName(req.body.name), d.id);
    if (req.body?.legend !== undefined) {
      if (!Array.isArray(req.body.legend)) throw new HttpError(400, 'Неверная легенда');
      const seen = new Set<string>();
      const legend: LegendItem[] = [];
      for (const it of req.body.legend.slice(0, 120) as { color?: unknown; label?: unknown; kind?: unknown; icon?: unknown }[]) {
        const c = color(it?.color)?.toLowerCase();
        const label = cleanLabel(it?.label, 80);
        if (it?.kind === 'badge') {
          // значок: уникален по иконке; цвет необязателен
          const icon = typeof it.icon === 'string' && ICON_ID.test(it.icon) ? it.icon : null;
          if (!icon || !label || seen.has('badge' + icon)) continue;
          seen.add('badge' + icon);
          legend.push({ kind: 'badge', icon, color: c ?? '', label });
          continue;
        }
        const kind = it?.kind === 'edge' ? 'edge' : 'card';
        if (!c || !label || seen.has(kind + c)) continue;
        seen.add(kind + c);
        legend.push({ color: c, label, kind });
      }
      run('UPDATE diagrams SET legend = ? WHERE id = ?', JSON.stringify(legend), d.id);
    }
    run('UPDATE diagrams SET updated_at = ? WHERE id = ?', now(), d.id);
    return diagramOut(getDiagram(d.id));
  });

  // Удаление схемы: снимок сохраняется в _trash/diagrams на диске
  app.delete<{ Params: { id: string } }>('/api/diagrams/:id', async (req) => {
    const d = getDiagram(req.params.id);
    const snapshot = {
      diagram: diagramOut(d), deletedAt: now(), deletedBy: req.user.name,
      cards: cardsOut(all<CardRow>('SELECT * FROM diagram_cards WHERE diagram_id = ?', d.id)),
      edges: all<EdgeRow>('SELECT * FROM diagram_edges WHERE diagram_id = ?', d.id).map(edgeOut),
    };
    writeAtomic(path.join(projectDir(d.project_id), '_trash', 'diagrams', `${d.id}.json`), JSON.stringify(snapshot, null, 2));
    run('DELETE FROM diagrams WHERE id = ?', d.id);
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/diagrams/:id', async (req) => {
    const d = getDiagram(req.params.id);
    const cards = all<CardRow>('SELECT * FROM diagram_cards WHERE diagram_id = ?', d.id);
    const noteIds = [...new Set(cards.map((c) => c.note_id).filter((x): x is string => !!x))];
    // Ссылки [[...]] между записями, которые есть на схеме
    const links = noteIds.length
      ? all<{ from_id: string; to_id: string }>(
        `SELECT from_id, to_id FROM note_links WHERE from_id IN (${noteIds.map(() => '?').join(',')}) AND to_id IN (${noteIds.map(() => '?').join(',')}) AND from_id != to_id`,
        ...noteIds, ...noteIds).map((l) => ({ from: l.from_id, to: l.to_id }))
      : [];
    return {
      diagram: diagramOut(d),
      cards: cardsOut(cards),
      edges: all<EdgeRow>('SELECT * FROM diagram_edges WHERE diagram_id = ?', d.id).map(edgeOut),
      links,
    };
  });

  // Записи, связанные ссылками с данной (в обе стороны) — для «добавить связанные»
  app.get<{ Params: { id: string } }>('/api/notes/:id/neighbors', async (req) => {
    const rows = all<{ id: string; name: string }>(
      `SELECT n.id, n.name FROM nodes n
       WHERE n.deleted_at IS NULL AND n.variant_of IS NULL AND n.kind = 'note' AND n.id != ?
         AND n.id IN (SELECT to_id FROM note_links WHERE from_id = ? UNION SELECT from_id FROM note_links WHERE to_id = ?)`,
      req.params.id, req.params.id, req.params.id);
    return rows;
  });

  // ---------- Карточки ----------
  type CardBody = { noteId?: string | null; label?: string; color?: string | null; dashed?: boolean; color2?: string | null; dashed2?: boolean; badges?: string[]; x?: number; y?: number };

  app.post<{ Params: { id: string }; Body: CardBody }>('/api/diagrams/:id/cards', async (req) => {
    const d = getDiagram(req.params.id);
    const b = req.body ?? {};
    const noteId = b.noteId ? String(b.noteId) : null;
    if (noteId) {
      checkNote(d.project_id, noteId);
      if (get('SELECT 1 FROM diagram_cards WHERE diagram_id = ? AND note_id = ?', d.id, noteId)) throw new HttpError(409, 'Эта запись уже есть на схеме');
    } else if (!cleanLabel(b.label)) throw new HttpError(400, 'Подпись карточки не может быть пустой');
    const id = crypto.randomUUID();
    run('INSERT INTO diagram_cards (id, diagram_id, note_id, label, color, x, y, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, d.id, noteId, cleanLabel(b.label), color(b.color), coord(b.x ?? 0, 'x'), coord(b.y ?? 0, 'y'), now(), req.user.id);
    touch(d.id);
    return cardsOut([getCard(id)])[0];
  });

  app.patch<{ Params: { id: string }; Body: CardBody }>('/api/cards/:id', async (req) => {
    const c = getCard(req.params.id);
    const b = req.body ?? {};
    const next = {
      label: b.label !== undefined ? cleanLabel(b.label) : c.label,
      color: b.color !== undefined ? color(b.color) : c.color,
      dashed: b.dashed !== undefined ? (b.dashed ? 1 : 0) : c.dashed,
      color2: b.color2 !== undefined ? color(b.color2) : c.color2,
      dashed2: b.dashed2 !== undefined ? (b.dashed2 ? 1 : 0) : c.dashed2,
      badges: b.badges !== undefined ? JSON.stringify(cleanBadges(b.badges)) : c.badges,
      x: b.x !== undefined ? coord(b.x, 'x') : c.x,
      y: b.y !== undefined ? coord(b.y, 'y') : c.y,
    };
    if (!c.note_id && !next.label) throw new HttpError(400, 'Подпись карточки не может быть пустой');
    run('UPDATE diagram_cards SET label = ?, color = ?, dashed = ?, color2 = ?, dashed2 = ?, badges = ?, x = ?, y = ?, updated_at = ?, updated_by = ? WHERE id = ?',
      next.label, next.color, next.dashed, next.color2, next.dashed2, next.badges, next.x, next.y, now(), req.user.id, c.id);
    touch(c.diagram_id);
    return cardsOut([getCard(c.id)])[0];
  });

  // Перемещение нескольких карточек сразу (например, после «упорядочить»)
  app.post<{ Params: { id: string }; Body: { positions?: { id: string; x: number; y: number }[] } }>('/api/diagrams/:id/positions', async (req) => {
    const d = getDiagram(req.params.id);
    const list = Array.isArray(req.body?.positions) ? req.body!.positions!.slice(0, 2000) : [];
    tx(() => {
      for (const p of list) {
        run('UPDATE diagram_cards SET x = ?, y = ?, updated_at = ?, updated_by = ? WHERE id = ? AND diagram_id = ?',
          coord(p.x, 'x'), coord(p.y, 'y'), now(), req.user.id, String(p.id), d.id);
      }
    });
    touch(d.id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/cards/:id', async (req) => {
    const c = getCard(req.params.id);
    tx(() => {
      run('DELETE FROM diagram_edges WHERE from_id = ? OR to_id = ?', c.id, c.id);
      run('DELETE FROM diagram_cards WHERE id = ?', c.id);
    });
    touch(c.diagram_id);
    return { ok: true };
  });

  // ---------- Связи ----------
  type EdgeBody = { from?: string; to?: string; label?: string; color?: string | null; dashed?: boolean; arrow?: string; bend?: number | null };
  const bendOf = (v: unknown) => (v === null ? null : Math.max(-5000, Math.min(5000, coord(v, 'изгиб'))));
  const arrow = (v: unknown, fallback: string) => ((ARROWS as readonly string[]).includes(String(v)) ? String(v) : fallback);

  app.post<{ Params: { id: string }; Body: EdgeBody }>('/api/diagrams/:id/edges', async (req) => {
    const d = getDiagram(req.params.id);
    const b = req.body ?? {};
    const from = getCard(String(b.from ?? ''));
    const to = getCard(String(b.to ?? ''));
    if (from.diagram_id !== d.id || to.diagram_id !== d.id) throw new HttpError(400, 'Карточки с другой схемы');
    if (from.id === to.id) throw new HttpError(400, 'Нельзя связать карточку саму с собой');
    const id = crypto.randomUUID();
    run('INSERT INTO diagram_edges (id, diagram_id, from_id, to_id, label, color, dashed, arrow, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, d.id, from.id, to.id, cleanLabel(b.label, 120), color(b.color), b.dashed ? 1 : 0, arrow(b.arrow, 'end'), now(), req.user.id);
    touch(d.id);
    return edgeOut(getEdge(id));
  });

  app.patch<{ Params: { id: string }; Body: EdgeBody & { reverse?: boolean } }>('/api/edges/:id', async (req) => {
    const e = getEdge(req.params.id);
    const b = req.body ?? {};
    const [from, to] = b.reverse ? [e.to_id, e.from_id] : [e.from_id, e.to_id];
    let bend = b.bend !== undefined ? bendOf(b.bend) : e.bend;
    if (b.reverse && bend !== null) bend = -bend; // дуга остаётся на той же стороне
    run('UPDATE diagram_edges SET from_id = ?, to_id = ?, label = ?, color = ?, dashed = ?, arrow = ?, bend = ?, updated_at = ?, updated_by = ? WHERE id = ?',
      from, to,
      b.label !== undefined ? cleanLabel(b.label, 120) : e.label,
      b.color !== undefined ? color(b.color) : e.color,
      b.dashed !== undefined ? (b.dashed ? 1 : 0) : e.dashed,
      b.arrow !== undefined ? arrow(b.arrow, e.arrow) : e.arrow,
      bend, now(), req.user.id, e.id);
    touch(e.diagram_id);
    return edgeOut(getEdge(e.id));
  });

  app.delete<{ Params: { id: string } }>('/api/edges/:id', async (req) => {
    const e = getEdge(req.params.id);
    run('DELETE FROM diagram_edges WHERE id = ?', e.id);
    touch(e.diagram_id);
    return { ok: true };
  });
}

/** Для экспорта: схемы проекта в виде текста (Mermaid) и JSON */
export function diagramsForExport(projectId: string) {
  return all<DiagramRow>('SELECT * FROM diagrams WHERE project_id = ? ORDER BY name', projectId).map((d) => ({
    diagram: diagramOut(d),
    cards: cardsOut(all<CardRow>('SELECT * FROM diagram_cards WHERE diagram_id = ?', d.id)),
    edges: all<EdgeRow>('SELECT * FROM diagram_edges WHERE diagram_id = ?', d.id).map(edgeOut),
  }));
}

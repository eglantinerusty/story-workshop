// Корзина схем, таймлайнов и пазлов: при удалении в _trash лежит JSON-снимок,
// здесь — список снимков и восстановление из них (id сохраняются, ссылки и
// история событий остаются в базе и снова «подключаются»).
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../auth.js';
import { all, get, now, run, tx } from '../db.js';
import { getProject } from './projects.js';
import { projectDir } from '../storage.js';

export type TrashObjectKind = 'diagram' | 'timeline' | 'board';
const DIRS: Record<TrashObjectKind, string> = { diagram: 'diagrams', timeline: 'timelines', board: 'boards' };
const KIND_NAMES: Record<TrashObjectKind, string> = { diagram: 'Схема', timeline: 'Таймлайн', board: 'Пазл' };

type Snap = { id: string; name: string; deletedAt: string; deletedBy: string | null };

const snapDir = (pid: string, kind: TrashObjectKind) => path.join(projectDir(pid), '_trash', DIRS[kind]);

function readSnapshot(pid: string, kind: TrashObjectKind, id: string): { file: string; snap: any } {
  const file = path.join(snapDir(pid, kind), `${id}.json`);
  if (!fs.existsSync(file)) throw new HttpError(404, 'Снимок не найден');
  let snap: any;
  try {
    snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new HttpError(500, 'Снимок повреждён');
  }
  return { file, snap };
}

function listKind(pid: string, kind: TrashObjectKind): Snap[] {
  const dir = snapDir(pid, kind);
  if (!fs.existsSync(dir)) return [];
  const out: Snap[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const head = s.diagram ?? s.timeline ?? s.board;
      out.push({ id: head?.id ?? f.slice(0, -5), name: String(head?.name ?? ''), deletedAt: String(s.deletedAt ?? ''), deletedBy: s.deletedBy ?? null });
    } catch {
      out.push({ id: f.slice(0, -5), name: '(повреждённый снимок)', deletedAt: '', deletedBy: null });
    }
  }
  return out.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

const b = (v: unknown) => (v ? 1 : 0);
const j = (v: unknown, fallback: unknown = []) => JSON.stringify(v ?? fallback);

export function trashObjectRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/trash/objects', async (req) => {
    getProject(req.params.pid);
    return (Object.keys(DIRS) as TrashObjectKind[]).flatMap((kind) =>
      listKind(req.params.pid, kind).map((s) => ({ ...s, kind, kindName: KIND_NAMES[kind] })));
  });

  app.post<{ Params: { pid: string; kind: string; id: string } }>('/api/projects/:pid/trash/objects/:kind/:id/restore', async (req) => {
    const pid = req.params.pid;
    getProject(pid);
    const kind = req.params.kind as TrashObjectKind;
    if (!(kind in DIRS)) throw new HttpError(404, 'Неизвестный тип');
    const { file, snap } = readSnapshot(pid, kind, req.params.id);
    const head = snap.diagram ?? snap.timeline ?? snap.board;
    if (!head?.id) throw new HttpError(500, 'Снимок повреждён');
    const exists = get(`SELECT 1 FROM ${kind === 'diagram' ? 'diagrams' : kind === 'timeline' ? 'timelines' : 'boards'} WHERE id = ?`, head.id);
    if (exists) throw new HttpError(409, 'Такой объект уже существует');

    tx(() => {
      if (kind === 'diagram') {
        run('INSERT INTO diagrams (id, project_id, name, legend, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          head.id, pid, head.name, j(head.legend), head.position ?? null, head.createdAt ?? snap.deletedAt, head.updatedAt ?? snap.deletedAt);
        for (const c of snap.cards ?? []) {
          run('INSERT INTO diagram_cards (id, diagram_id, note_id, label, color, dashed, color2, dashed2, badges, x, y, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            c.id, head.id, c.noteId ?? null, c.label ?? '', c.color ?? null, b(c.dashed), c.color2 ?? null, b(c.dashed2), j(c.badges), c.x ?? 0, c.y ?? 0, c.updatedAt ?? snap.deletedAt, c.updatedBy ?? null);
        }
        for (const e of snap.edges ?? []) {
          run('INSERT INTO diagram_edges (id, diagram_id, from_id, to_id, label, color, dashed, arrow, bend, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            e.id, head.id, e.from, e.to, e.label ?? '', e.color ?? null, b(e.dashed), e.arrow ?? 'none', e.bend ?? null, e.updatedAt ?? snap.deletedAt, e.updatedBy ?? null);
        }
      } else if (kind === 'timeline') {
        run('INSERT INTO timelines (id, project_id, name, view, legend, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          head.id, pid, head.name, head.view ? j(head.view) : null, j(head.legend), head.position ?? null, head.createdAt ?? snap.deletedAt);
        for (const l of snap.lanes ?? []) {
          run('INSERT INTO lanes (id, timeline_id, name, color, position) VALUES (?, ?, ?, ?, ?)',
            l.id, head.id, l.name ?? 'Дорожка', l.color ?? '#8a5a2b', l.position ?? 0);
        }
        for (const e of snap.events ?? []) {
          run(`INSERT INTO events (id, timeline_id, lane_id, title, description, color, start, duration, notes, version, created_at, created_by, updated_at, updated_by)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            e.id, head.id, e.laneId, e.title ?? '', e.description ?? '', e.color ?? null, e.start ?? 0, e.duration ?? 0,
            j(e.notes), e.version ?? 1, e.updatedAt ?? snap.deletedAt, e.updatedBy ?? null, e.updatedAt ?? snap.deletedAt, e.updatedBy ?? null);
        }
      } else {
        run('INSERT INTO boards (id, project_id, name, legend, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          head.id, pid, head.name, j(head.legend), head.position ?? null, head.createdAt ?? snap.deletedAt, head.updatedAt ?? snap.deletedAt);
        for (const c of snap.cards ?? []) {
          run('INSERT INTO board_cards (id, board_id, title, description, color, x, y, notes, event_id, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            c.id, head.id, c.title ?? '', c.description ?? '', c.color ?? null, c.x ?? 0, c.y ?? 0, j(c.notes), c.eventId ?? null, c.updatedAt ?? snap.deletedAt, c.updatedBy ?? null);
        }
        for (const e of snap.edges ?? []) {
          run('INSERT INTO board_edges (id, board_id, from_id, to_id, label, color, dashed, arrow, bend, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            e.id, head.id, e.from, e.to, e.label ?? '', e.color ?? null, b(e.dashed), e.arrow ?? 'none', e.bend ?? null, e.updatedAt ?? snap.deletedAt, e.updatedBy ?? null);
        }
      }
    });

    fs.rmSync(file, { force: true });
    return { ok: true };
  });
}

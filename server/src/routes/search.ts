import type { FastifyInstance } from 'fastify';
import { all } from '../db.js';
import { type Field, fieldsText, parseJson } from '../fields.js';
import { type NodeRow, parentPath, readNoteBody } from '../storage.js';
import { queryStems, snippet, stemText } from '../stem.js';
import { getProject } from './projects.js';

type Q = { q?: string; tag?: string; template?: string; status?: string };

export function searchRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string }; Querystring: Q }>('/api/projects/:pid/search', async (req) => {
    const project = getProject(req.params.pid);
    const stems = queryStems(String(req.query.q ?? ''));
    const tag = String(req.query.tag ?? '').trim();
    const template = String(req.query.template ?? '').trim();
    const status = String(req.query.status ?? '').trim();
    if (!stems.length && !tag && !template && !status) return { notes: [], events: [] };

    // ---- Записи ----
    let rows: (NodeRow & { rank?: number })[];
    if (stems.length) {
      // Каждое слово — префикс основы; все слова должны встретиться (в любом поле записи)
      const match = stems.map((s) => `"${s.replace(/"/g, '')}"*`).join(' AND ');
      rows = all<NodeRow & { rank: number }>(
        `SELECT nodes.*, bm25(notes_fts, 0, 0, 8, 1, 3) AS rank FROM notes_fts JOIN nodes ON nodes.id = notes_fts.note_id
         WHERE notes_fts MATCH ? AND notes_fts.project_id = ? AND nodes.deleted_at IS NULL ORDER BY rank LIMIT 100`,
        match, project.id);
    } else {
      rows = all<NodeRow>("SELECT * FROM nodes WHERE project_id = ? AND kind = 'note' AND deleted_at IS NULL ORDER BY name LIMIT 500", project.id);
    }
    const notes = rows
      .filter((n) => !tag || parseJson<string[]>(n.tags, []).some((t) => t.toLowerCase() === tag.toLowerCase()))
      .filter((n) => !template || n.template_id === template)
      .filter((n) => !status || n.status === status)
      .map((n) => {
        const body = readNoteBody(n);
        const fields = parseJson<Field[]>(n.fields, []);
        let snip = stems.length ? snippet(body, stems) : snippet(body, [], 80);
        if (stems.length && !snip.some((p) => p.hit)) {
          const alt = snippet(fieldsText(fields), stems);
          if (alt.some((p) => p.hit)) snip = alt;
        }
        return {
          id: n.id, name: n.name, path: parentPath(n), tags: parseJson<string[]>(n.tags, []),
          templateId: n.template_id, updatedAt: n.updated_at, snippet: snip,
          status: n.status, variantOf: n.variant_of, variantLabel: n.variant_of ? n.variant_label : null,
        };
      });

    // ---- События таймлайнов (их немного — ищем прямо в памяти) ----
    let events: unknown[] = [];
    if (stems.length && !tag && !template && !status) {
      events = all<{ id: string; title: string; description: string; start: number; duration: number; timeline_id: string; timeline_name: string }>(
        `SELECT events.id, events.title, events.description, events.start, events.duration, events.timeline_id, timelines.name AS timeline_name
         FROM events JOIN timelines ON timelines.id = events.timeline_id WHERE timelines.project_id = ?`, project.id,
      ).filter((e) => {
        const words = stemText(`${e.title} ${e.description}`).split(' ');
        return stems.every((s) => words.some((w) => w.startsWith(s)));
      }).slice(0, 50).map((e) => ({
        id: e.id, title: e.title, start: e.start, duration: e.duration, timelineId: e.timeline_id, timelineName: e.timeline_name,
        snippet: snippet(e.description, stems, 60),
      }));
    }
    // ---- События пазлов (тоже немного — ищем прямо в памяти) ----
    let boardCards: unknown[] = [];
    if (stems.length && !tag && !template && !status) {
      boardCards = all<{ id: string; title: string; description: string; board_id: string; board_name: string; start: number | null; duration: number | null }>(
        `SELECT bc.id, bc.title, bc.description, b.id AS board_id, b.name AS board_name, e.start, e.duration
         FROM board_cards bc JOIN boards b ON b.id = bc.board_id LEFT JOIN events e ON e.id = bc.event_id
         WHERE b.project_id = ?`, project.id,
      ).filter((c) => {
        const words = stemText(`${c.title} ${c.description}`).split(' ');
        return stems.every((s) => words.some((w) => w.startsWith(s)));
      }).slice(0, 50).map((c) => ({
        id: c.id, title: c.title, start: c.start, duration: c.duration, boardId: c.board_id, boardName: c.board_name,
        snippet: snippet(c.description, stems, 60),
      }));
    }
    return { notes, events, boards: boardCards };
  });
}

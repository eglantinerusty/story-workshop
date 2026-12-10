import type { FastifyInstance } from 'fastify';
import { HttpError } from '../auth.js';
import { all, run, tx } from '../db.js';
import { getProject } from './projects.js';

type Body = { kind?: string; parentId?: string | null; ids?: unknown };

/** Ручной порядок в левой панели. position = NULL — порядок ещё не задан, список идёт по алфавиту. */
export function orderRoutes(app: FastifyInstance) {
  app.post<{ Params: { pid: string }; Body: Body }>('/api/projects/:pid/order', async (req) => {
    const p = getProject(req.params.pid);
    const { kind, ids: raw, parentId } = req.body ?? {};
    if (!Array.isArray(raw) || raw.length > 10_000) throw new HttpError(400, 'Неверный порядок');
    if (kind !== 'nodes' && kind !== 'timelines' && kind !== 'diagrams' && kind !== 'boards') throw new HttpError(400, 'Неизвестный список');
    const rows = kind === 'nodes'
      ? all<{ id: string }>(
        'SELECT id FROM nodes WHERE project_id = ? AND parent_id IS ? AND variant_of IS NULL AND deleted_at IS NULL ORDER BY position IS NULL, position, name',
        p.id, typeof parentId === 'string' ? parentId : null)
      : all<{ id: string }>(`SELECT id FROM ${kind} WHERE project_id = ? ORDER BY position IS NULL, position, name`, p.id);
    const known = new Set(rows.map((r) => r.id));
    // чужие и удалённые id пропускаем; то, чего клиент ещё не видел, остаётся в конце
    const ids = new Set((raw as unknown[]).filter((x): x is string => typeof x === 'string' && known.has(x)));
    const full = [...ids, ...rows.map((r) => r.id).filter((id) => !ids.has(id))];
    tx(() => full.forEach((id, i) => run(`UPDATE ${kind} SET position = ? WHERE id = ?`, i, id)));
    return { ok: true };
  });
}

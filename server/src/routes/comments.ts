// Комментарии к записям (в том числе к выделенному фрагменту) и к событиям таймлайна.
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../auth.js';
import { all, get, now, run } from '../db.js';
import { getNode } from '../storage.js';
import { parseJson } from '../fields.js';
import { getProject } from './projects.js';

type CommentRow = {
  id: string; project_id: string; target_type: 'note' | 'event'; target_id: string; parent_id: string | null;
  anchor: string | null; body: string; resolved: number; resolved_by: number | null; deleted: number;
  created_at: string; created_by: number; updated_at: string;
};
export type Anchor = { exact: string; prefix: string; suffix: string };

const out = (c: CommentRow) => ({
  id: c.id, targetType: c.target_type, targetId: c.target_id, parentId: c.parent_id,
  anchor: parseJson<Anchor | null>(c.anchor, null), body: c.deleted ? '' : c.body, deleted: !!c.deleted,
  resolved: !!c.resolved, resolvedBy: c.resolved_by, createdAt: c.created_at, createdBy: c.created_by, updatedAt: c.updated_at,
});

function projectOfTarget(type: string, id: string): string {
  if (type === 'note') {
    const n = getNode(id);
    if (!n || n.kind !== 'note') throw new HttpError(404, 'Запись не найдена');
    return n.project_id;
  }
  if (type === 'event') {
    const e = get<{ project_id: string }>('SELECT timelines.project_id FROM events JOIN timelines ON timelines.id = events.timeline_id WHERE events.id = ?', id);
    if (!e) throw new HttpError(404, 'Событие не найдено');
    return e.project_id;
  }
  throw new HttpError(400, 'Неизвестный тип объекта');
}

function getComment(id: string): CommentRow {
  const c = get<CommentRow>('SELECT * FROM comments WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Комментарий не найден');
  return c;
}

const cleanBody = (v: unknown) => {
  const s = String(v ?? '').trim().slice(0, 10_000);
  if (!s) throw new HttpError(400, 'Комментарий пустой');
  return s;
};
const cleanAnchor = (v: any): Anchor | null => {
  if (!v || typeof v.exact !== 'string' || !v.exact.trim()) return null;
  return { exact: v.exact.slice(0, 2000), prefix: String(v.prefix ?? '').slice(-64), suffix: String(v.suffix ?? '').slice(0, 64) };
};

const markRead = (userId: number, targetId: string) =>
  run(`INSERT INTO comment_reads (user_id, target_id, read_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id, target_id) DO UPDATE SET read_at = excluded.read_at`, userId, targetId, now());

export function commentRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { type?: string; id?: string } }>('/api/comments', async (req) => {
    const type = String(req.query.type);
    const id = String(req.query.id);
    projectOfTarget(type, id);
    return all<CommentRow>('SELECT * FROM comments WHERE target_type = ? AND target_id = ? ORDER BY created_at', type, id).map(out);
  });

  app.post<{ Body: { targetType?: string; targetId?: string; parentId?: string | null; body?: string; anchor?: unknown } }>('/api/comments', async (req) => {
    const type = String(req.body?.targetType);
    const targetId = String(req.body?.targetId);
    const projectId = projectOfTarget(type, targetId);
    let parentId: string | null = null;
    let anchor: Anchor | null = null;
    if (req.body?.parentId) {
      const parent = getComment(req.body.parentId);
      if (parent.target_id !== targetId) throw new HttpError(400, 'Ответ не к тому обсуждению');
      parentId = parent.parent_id ?? parent.id; // ответы всегда к корню ветки
    } else if (type === 'note') {
      anchor = cleanAnchor(req.body?.anchor);
    }
    const id = crypto.randomUUID();
    const at = now();
    run(`INSERT INTO comments (id, project_id, target_type, target_id, parent_id, anchor, body, created_at, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, projectId, type, targetId, parentId, anchor ? JSON.stringify(anchor) : null, cleanBody(req.body?.body), at, req.user.id, at);
    // Ответ в решённой ветке снова её открывает
    if (parentId) run('UPDATE comments SET resolved = 0, resolved_by = NULL WHERE id = ?', parentId);
    markRead(req.user.id, targetId);
    return out(getComment(id));
  });

  app.patch<{ Params: { id: string }; Body: { body?: string; resolved?: boolean } }>('/api/comments/:id', async (req) => {
    const c = getComment(req.params.id);
    if (req.body?.body !== undefined) {
      if (c.created_by !== req.user.id) throw new HttpError(403, 'Изменять можно только свои комментарии');
      run('UPDATE comments SET body = ?, updated_at = ? WHERE id = ?', cleanBody(req.body.body), now(), c.id);
    }
    if (req.body?.resolved !== undefined) {
      const root = c.parent_id ? getComment(c.parent_id) : c;
      run('UPDATE comments SET resolved = ?, resolved_by = ? WHERE id = ?', req.body.resolved ? 1 : 0, req.body.resolved ? req.user.id : null, root.id);
    }
    return out(getComment(c.id));
  });

  app.delete<{ Params: { id: string } }>('/api/comments/:id', async (req) => {
    const c = getComment(req.params.id);
    if (c.created_by !== req.user.id) throw new HttpError(403, 'Удалять можно только свои комментарии');
    const replies = get<{ n: number }>('SELECT COUNT(*) AS n FROM comments WHERE parent_id = ? AND deleted = 0', c.id)?.n ?? 0;
    // Если на комментарий уже ответили — оставляем ветку, но скрываем текст
    if (replies > 0) run('UPDATE comments SET deleted = 1, body = \'\', updated_at = ? WHERE id = ?', now(), c.id);
    else run('DELETE FROM comments WHERE id = ?', c.id);
    return { ok: true };
  });

  app.post<{ Body: { targetId?: string } }>('/api/comments/read', async (req) => {
    if (req.body?.targetId) markRead(req.user.id, String(req.body.targetId));
    return { ok: true };
  });

  // Новые чужие комментарии в нерешённых ветках, по записям и событиям проекта
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/unread', async (req) => {
    getProject(req.params.pid);
    const rows = all<{ target_id: string; n: number }>(
      `SELECT c.target_id, COUNT(*) AS n FROM comments c
       LEFT JOIN comments root ON root.id = c.parent_id
       LEFT JOIN comment_reads r ON r.user_id = ? AND r.target_id = c.target_id
       WHERE c.project_id = ? AND c.created_by != ? AND c.deleted = 0
         AND COALESCE(root.resolved, c.resolved) = 0
         AND (r.read_at IS NULL OR c.created_at > r.read_at)
       GROUP BY c.target_id`, req.user.id, req.params.pid, req.user.id);
    const open = all<{ target_id: string; n: number }>(
      `SELECT target_id, COUNT(*) AS n FROM comments WHERE project_id = ? AND parent_id IS NULL AND resolved = 0 AND deleted = 0 GROUP BY target_id`, req.params.pid);
    return {
      unread: Object.fromEntries(rows.map((r) => [r.target_id, r.n])),
      open: Object.fromEntries(open.map((r) => [r.target_id, r.n])),
    };
  });
}

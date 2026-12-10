import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError, userById, type User } from '../auth.js';
import { all, get, now, run, tx } from '../db.js';
import {
  type NodeRow, appendHistory, archiveDir, archiveVersion, displayPath, filesDir, fsName, getNode, moveOnDisk,
  nodePath, parentPath, parseFrontmatter, pruneEmptyDirs, readNoteBody, trashDir, variantsDir, withFrontmatter, writeAtomic,
} from '../storage.js';
import { type Field, type FieldDef, cleanFields, cleanTags, emptyValue, parseJson } from '../fields.js';
import { indexNote, unindexNote } from '../search-index.js';
import { getProject } from './projects.js';

const nodeOut = (n: NodeRow) => ({
  id: n.id, parentId: n.parent_id, kind: n.kind, name: n.name, version: n.version,
  updatedAt: n.updated_at, updatedBy: n.updated_by, status: n.status,
  variantOf: n.variant_of, variantLabel: n.variant_label, position: n.position,
});

export const STATUSES: Record<string, string> = { draft: 'черновик', wip: 'в работе', canon: 'канон' };

/** Основная запись и все её варианты (основная — первой). */
function variantGroup(n: NodeRow): NodeRow[] {
  const mainId = n.variant_of ?? n.id;
  const main = getNode(mainId);
  const rest = all<NodeRow>('SELECT * FROM nodes WHERE variant_of = ? AND deleted_at IS NULL ORDER BY created_at', mainId);
  return main ? [main, ...rest] : rest;
}
const variantOut = (n: NodeRow) => ({ id: n.id, label: n.variant_label || (n.variant_of ? 'вариант' : 'основной'), isMain: !n.variant_of, version: n.version, updatedAt: n.updated_at, updatedBy: n.updated_by });

function liveNode(id: string): NodeRow {
  const n = getNode(id);
  if (!n) throw new HttpError(404, 'Не найдено');
  if (n.deleted_at) throw new HttpError(410, 'Запись в корзине');
  return n;
}

function liveNote(id: string): NodeRow {
  const n = liveNode(id);
  if (n.kind !== 'note') throw new HttpError(400, 'Это папка, а не запись');
  return n;
}

function cleanName(v: unknown): string {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!s) throw new HttpError(400, 'Название не может быть пустым');
  return s;
}

function siblings(projectId: string, parentId: string | null): NodeRow[] {
  return parentId
    ? all<NodeRow>('SELECT * FROM nodes WHERE project_id = ? AND parent_id = ? AND deleted_at IS NULL', projectId, parentId)
    : all<NodeRow>('SELECT * FROM nodes WHERE project_id = ? AND parent_id IS NULL AND deleted_at IS NULL', projectId);
}

/** Место для нового узла: в конце, если порядок в папке задан вручную, иначе NULL (по алфавиту) */
function endPosition(projectId: string, parentId: string | null): number | null {
  const ps = siblings(projectId, parentId).flatMap((s) => (s.position === null ? [] : [s.position]));
  return ps.length ? Math.max(...ps) + 1 : null;
}

function assertNameFree(projectId: string, parentId: string | null, kind: string, name: string, exceptId?: string) {
  const key = fsName(name).toLowerCase();
  const clash = siblings(projectId, parentId).find((s) => s.id !== exceptId && s.kind === kind && fsName(s.name).toLowerCase() === key);
  if (clash) throw new HttpError(409, `${kind === 'folder' ? 'Папка' : 'Запись'} «${clash.name}» здесь уже есть`);
}

function uniqueName(projectId: string, parentId: string | null, kind: string, name: string): string {
  const taken = new Set(siblings(projectId, parentId).filter((s) => s.kind === kind).map((s) => fsName(s.name).toLowerCase()));
  if (!taken.has(fsName(name).toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const n = `${name} (${i})`;
    if (!taken.has(fsName(n).toLowerCase())) return n;
  }
}

function checkParent(projectId: string, parentId: string | null | undefined): string | null {
  if (!parentId) return null;
  const p = liveNode(parentId);
  if (p.project_id !== projectId) throw new HttpError(400, 'Папка из другого проекта');
  if (p.kind !== 'folder') throw new HttpError(400, 'Класть можно только в папку');
  return p.id;
}

function subtree(rootId: string): NodeRow[] {
  return all<NodeRow>(`
    WITH RECURSIVE t(id) AS (SELECT ? UNION ALL SELECT n.id FROM nodes n JOIN t ON n.parent_id = t.id)
    SELECT nodes.* FROM nodes JOIN t ON nodes.id = t.id`, rootId);
}

function noteMeta(n: NodeRow) {
  const u = userById(n.updated_by);
  return {
    id: n.id, title: n.name, version: n.version, updated: n.updated_at, author: u?.name ?? null,
    template: n.template_id, status: n.status ? STATUSES[n.status] ?? null : null,
    ...(n.variant_of ? { variant_of: n.variant_of, variant: n.variant_label } : n.variant_label ? { variant: n.variant_label } : {}),
    tags: parseJson<string[]>(n.tags, []), fields: parseJson<Field[]>(n.fields, []),
  };
}

type NoteState = { body: string; fields: Field[]; tags: string[] };
const stateOf = (n: NodeRow, body = readNoteBody(n)): NoteState =>
  ({ body, fields: parseJson<Field[]>(n.fields, []), tags: parseJson<string[]>(n.tags, []) });
const sameState = (a: NoteState, b: NoteState) =>
  a.body === b.body && JSON.stringify(a.fields) === JSON.stringify(b.fields) && JSON.stringify(a.tags) === JSON.stringify(b.tags);

function writeNoteFile(n: NodeRow, body: string) {
  writeAtomic(nodePath(n), withFrontmatter(noteMeta(n), body));
}

/** Кто сейчас смотрит запись: noteId -> userId -> время последнего сигнала */
const presence = new Map<string, Map<number, number>>();
function othersPresent(noteId: string, me: number) {
  const m = presence.get(noteId);
  if (!m) return [];
  const cutoff = Date.now() - 60_000;
  return [...m.entries()].filter(([uid, t]) => uid !== me && t > cutoff).map(([uid]) => userById(uid)?.name ?? '?');
}

function saveNote(n: NodeRow, state: NoteState, user: User, message: string | null, action: string) {
  const at = now();
  const version = n.version + 1;
  const { body, fields, tags } = state;
  return tx(() => {
    run('UPDATE nodes SET version = ?, updated_at = ?, updated_by = ?, fields = ?, tags = ? WHERE id = ?',
      version, at, user.id, JSON.stringify(fields), JSON.stringify(tags), n.id);
    const fresh = getNode(n.id)!;
    writeNoteFile(fresh, body);
    indexNote(fresh, body);
    const file = archiveVersion({ node: fresh, version, body, at, author: user, message, action, extra: { tags, fields } });
    run('INSERT INTO note_versions (note_id, version, created_at, user_id, message, title, file) VALUES (?, ?, ?, ?, ?, ?, ?)',
      n.id, version, at, user.id, message, fresh.name, file);
    run('DELETE FROM drafts WHERE note_id = ? AND user_id = ?', n.id, user.id);
    return fresh;
  });
}

export function nodeRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/tree', async (req) => {
    getProject(req.params.pid);
    return all<NodeRow>('SELECT * FROM nodes WHERE project_id = ? AND deleted_at IS NULL AND variant_of IS NULL', req.params.pid).map(nodeOut);
  });

  app.post<{ Params: { pid: string }; Body: { parentId?: string | null; kind?: string; name?: string; templateId?: string | null } }>(
    '/api/projects/:pid/nodes', async (req) => {
      const project = getProject(req.params.pid);
      const kind = req.body?.kind === 'folder' ? 'folder' : 'note';
      const parentId = checkParent(project.id, req.body?.parentId);
      const name = cleanName(req.body?.name);
      assertNameFree(project.id, parentId, kind, name);
      const id = crypto.randomUUID();
      const at = now();
      // Запись по шаблону: поля и начальный текст берутся из шаблона
      let fields: Field[] = [];
      let body = '';
      let templateId: string | null = null;
      if (kind === 'note' && req.body?.templateId) {
        const t = get<{ id: string; fields: string; body: string; project_id: string }>('SELECT * FROM templates WHERE id = ?', req.body.templateId);
        if (t && t.project_id === project.id) {
          templateId = t.id;
          body = t.body;
          fields = parseJson<FieldDef[]>(t.fields, []).map((d) => ({ ...d, value: emptyValue(d.type) }));
        }
      }
      run(`INSERT INTO nodes (id, project_id, parent_id, kind, name, version, created_at, created_by, updated_at, updated_by, fields, tags, template_id, position)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, '[]', ?, ?)`, id, project.id, parentId, kind, name, at, req.user.id, at, req.user.id, JSON.stringify(fields), templateId, endPosition(project.id, parentId));
      const n = getNode(id)!;
      if (kind === 'folder') fs.mkdirSync(nodePath(n), { recursive: true });
      else {
        writeNoteFile(n, body);
        indexNote(n, body);
        appendHistory(n, `## создано — ${at.slice(0, 16).replace('T', ' ')} — ${req.user.name}\nПуть: ${displayPath(n)}\n`);
      }
      return nodeOut(n);
    });

  // Переименование, перемещение, статус, подпись варианта
  app.patch<{ Params: { id: string }; Body: { name?: string; parentId?: string | null; status?: string | null; variantLabel?: string } }>('/api/nodes/:id', async (req) => {
    let n = liveNode(req.params.id);
    const stamp0 = () => `${now().slice(0, 16).replace('T', ' ')} — ${req.user.name}`;
    if (req.body && 'status' in req.body && n.kind === 'note') {
      const st = req.body.status && STATUSES[req.body.status] ? req.body.status : null;
      if (st !== n.status) {
        run('UPDATE nodes SET status = ? WHERE id = ?', st, n.id);
        appendHistory(n, `## статус: ${st ? STATUSES[st] : 'не задан'} — ${stamp0()}\n`);
        n = getNode(n.id)!;
        writeNoteFile(n, readNoteBody(n));
      }
    }
    if (req.body?.variantLabel !== undefined && n.kind === 'note') {
      const label = String(req.body.variantLabel).replace(/\s+/g, ' ').trim().slice(0, 80) || null;
      if (label !== n.variant_label) {
        run('UPDATE nodes SET variant_label = ? WHERE id = ?', label, n.id);
        appendHistory(n, `## подпись варианта: «${label ?? ''}» — ${stamp0()}\n`);
        n = getNode(n.id)!;
        writeNoteFile(n, readNoteBody(n));
      }
    }
    if (n.variant_of) return nodeOut(n); // варианты не переименовываются и не перемещаются отдельно
    const name = req.body?.name !== undefined ? cleanName(req.body.name) : n.name;
    let parentId = n.parent_id;
    if (req.body && 'parentId' in req.body) {
      parentId = checkParent(n.project_id, req.body.parentId);
      // нельзя переместить папку внутрь самой себя
      for (let p = parentId; p; p = getNode(p)?.parent_id ?? null) {
        if (p === n.id) throw new HttpError(400, 'Нельзя переместить папку внутрь самой себя');
      }
    }
    if (name === n.name && parentId === n.parent_id) return nodeOut(n);
    assertNameFree(n.project_id, parentId, n.kind, name, n.id);
    const oldPath = nodePath(n);
    const oldDisplay = displayPath(n);
    const at = now();
    const position = parentId === n.parent_id ? n.position : endPosition(n.project_id, parentId);
    run('UPDATE nodes SET name = ?, parent_id = ?, position = ?, updated_at = ?, updated_by = ? WHERE id = ?', name, parentId, position, at, req.user.id, n.id);
    const fresh = getNode(n.id)!;
    moveOnDisk(oldPath, nodePath(fresh));
    pruneEmptyDirs(path.dirname(oldPath), filesDir(n.project_id));
    const stamp = `${at.slice(0, 16).replace('T', ' ')} — ${req.user.name}`;
    const notes = fresh.kind === 'note' ? [fresh] : subtree(fresh.id).filter((x) => x.kind === 'note');
    for (const note of notes) {
      appendHistory(note, `## ${name !== n.name && note.id === n.id ? 'переименовано' : 'перемещено'} — ${stamp}\nБыло: ${note.id === n.id ? oldDisplay : '(в папке ' + oldDisplay + ')'}\nСтало: ${displayPath(note)}\n`);
    }
    if (fresh.kind === 'note') {
      const body = readNoteBody(fresh);
      writeNoteFile(fresh, body);
      indexNote(fresh, body);
    }
    return nodeOut(fresh);
  });

  // Удаление — в корзину
  app.delete<{ Params: { id: string } }>('/api/nodes/:id', async (req) => {
    const n = liveNode(req.params.id);
    const oldPath = nodePath(n);
    const oldDisplay = displayPath(n);
    const at = now();
    const items = subtree(n.id);
    tx(() => {
      for (const x of items) {
        run('UPDATE nodes SET trash_root = ?, deleted_at = ?, deleted_by = ? WHERE id = ?', n.id, at, req.user.id, x.id);
      }
    });
    moveOnDisk(oldPath, nodePath(getNode(n.id)!));
    pruneEmptyDirs(path.dirname(oldPath), filesDir(n.project_id));
    for (const x of items.filter((i) => i.kind === 'note')) {
      appendHistory(x, `## удалено в корзину — ${at.slice(0, 16).replace('T', ' ')} — ${req.user.name}\nБыл путь: ${x.id === n.id ? oldDisplay : '(в папке ' + oldDisplay + ')'}\n`);
    }
    return { ok: true };
  });

  // ---------- Корзина ----------
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/trash', async (req) => {
    getProject(req.params.pid);
    const roots = all<NodeRow>('SELECT * FROM nodes WHERE project_id = ? AND id = trash_root ORDER BY deleted_at DESC', req.params.pid);
    return roots.map((r) => {
      const parent = r.parent_id ? getNode(r.parent_id) : undefined;
      const inner = subtree(r.id).filter((x) => x.id !== r.id);
      return {
        id: r.id, kind: r.kind, name: r.variant_of ? `${r.name} — вариант «${r.variant_label ?? ''}»` : r.name,
        deletedAt: r.deleted_at, deletedBy: r.deleted_by,
        from: parent ? displayPath(parent) : '(корень)', innerCount: inner.filter((x) => !x.variant_of).length,
      };
    });
  });

  app.post<{ Params: { id: string } }>('/api/trash/:id/restore', async (req) => {
    const n = getNode(req.params.id);
    if (!n || n.trash_root !== n.id) throw new HttpError(404, 'В корзине такого нет');
    const parent = n.parent_id ? getNode(n.parent_id) : undefined;
    const fromPath = nodePath(n);
    const items = subtree(n.id);
    if (n.variant_of && parent && !parent.deleted_at) {
      // Вариант возвращается к своей основной записи
      tx(() => { for (const x of items) run('UPDATE nodes SET trash_root = NULL, deleted_at = NULL, deleted_by = NULL WHERE id = ?', x.id); });
    } else {
      // Обычное восстановление; вариант без живой основной записи становится самостоятельной записью
      const realParent = n.variant_of ? (parent?.parent_id ? getNode(parent.parent_id) : undefined) : parent;
      const parentId = realParent && !realParent.deleted_at && realParent.kind === 'folder' ? realParent.id : null;
      const baseName = n.variant_of ? `${n.name} (${n.variant_label || 'вариант'})` : n.name;
      const name = uniqueName(n.project_id, parentId, n.kind, baseName);
      const position = endPosition(n.project_id, parentId);
      tx(() => {
        for (const x of items) run('UPDATE nodes SET trash_root = NULL, deleted_at = NULL, deleted_by = NULL WHERE id = ?', x.id);
        run('UPDATE nodes SET parent_id = ?, name = ?, variant_of = NULL, position = ? WHERE id = ?', parentId, name, position, n.id);
      });
    }
    const fresh = getNode(n.id)!;
    moveOnDisk(fromPath, nodePath(fresh));
    fs.rmSync(path.join(trashDir(n.project_id), n.id), { recursive: true, force: true });
    const at = now();
    for (const x of items.filter((i) => i.kind === 'note')) {
      appendHistory(getNode(x.id)!, `## восстановлено из корзины — ${at.slice(0, 16).replace('T', ' ')} — ${req.user.name}\nПуть: ${displayPath(getNode(x.id)!)}\n`);
    }
    return nodeOut(fresh);
  });

  // Окончательное удаление (вместе с архивом версий)
  app.delete<{ Params: { id: string } }>('/api/trash/:id', async (req) => {
    const n = getNode(req.params.id);
    if (!n || n.trash_root !== n.id) throw new HttpError(404, 'В корзине такого нет');
    const items = subtree(n.id);
    fs.rmSync(path.join(trashDir(n.project_id), n.id), { recursive: true, force: true });
    tx(() => {
      for (const x of items) {
        if (x.kind === 'note') {
          fs.rmSync(archiveDir(n.project_id, x.id), { recursive: true, force: true });
          if (x.variant_of) fs.rmSync(nodePath(x), { force: true });
          fs.rmSync(variantsDir(n.project_id, x.id), { recursive: true, force: true });
          run("DELETE FROM comments WHERE target_type = 'note' AND target_id = ?", x.id);
          run('DELETE FROM note_versions WHERE note_id = ?', x.id);
          unindexNote(x.id);
          run('DELETE FROM drafts WHERE note_id = ?', x.id);
        }
        run('DELETE FROM nodes WHERE id = ?', x.id);
      }
    });
    return { ok: true };
  });

  // ---------- Записи ----------
  app.get<{ Params: { id: string } }>('/api/notes/:id', async (req) => {
    const n = liveNote(req.params.id);
    const draft = get<{ base_version: number; content: string; extra: string | null; updated_at: string }>(
      'SELECT base_version, content, extra, updated_at FROM drafts WHERE note_id = ? AND user_id = ?', n.id, req.user.id);
    const st = stateOf(n);
    const dx = parseJson<{ fields?: Field[]; tags?: string[] }>(draft?.extra, {});
    return {
      ...nodeOut(n),
      projectId: n.project_id,
      templateId: n.template_id,
      path: displayPath(n),
      body: st.body,
      fields: st.fields,
      tags: st.tags,
      draft: draft ? {
        baseVersion: draft.base_version, content: draft.content, updatedAt: draft.updated_at,
        fields: dx.fields ?? st.fields, tags: dx.tags ?? st.tags,
      } : null,
      presence: othersPresent(n.id, req.user.id),
      variants: variantGroup(n).map(variantOut),
    };
  });

  // ---------- Альтернативные варианты ----------
  app.post<{ Params: { id: string }; Body: { label?: string; from?: string } }>('/api/notes/:id/variants', async (req) => {
    const src = liveNote(req.params.id);
    const main = src.variant_of ? liveNote(src.variant_of) : src;
    const label = String(req.body?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!label) throw new HttpError(400, 'Подпишите вариант, например «Б: она погибает»');
    if (variantGroup(main).length >= 12) throw new HttpError(400, 'Слишком много вариантов у одной записи');
    const id = crypto.randomUUID();
    const at = now();
    // Новый вариант начинается с копии той записи, из которой его создали
    run(`INSERT INTO nodes (id, project_id, parent_id, kind, name, version, created_at, created_by, updated_at, updated_by, fields, tags, template_id, status, variant_of, variant_label)
         VALUES (?, ?, ?, 'note', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, main.project_id, main.id, main.name, at, req.user.id, at, req.user.id, src.fields, src.tags, src.template_id, 'draft', main.id, label);
    if (!main.variant_label) {
      run('UPDATE nodes SET variant_label = ? WHERE id = ?', 'основной', main.id);
      writeNoteFile(getNode(main.id)!, readNoteBody(main));
    }
    const v = getNode(id)!;
    appendHistory(v, `## создан вариант «${label}» записи «${main.name}» — ${at.slice(0, 16).replace('T', ' ')} — ${req.user.name}\n`);
    saveNote(v, stateOf(src), req.user, `Создан из «${src.variant_label || 'основной'}»`, 'создан вариант');
    return nodeOut(getNode(id)!);
  });

  // Сделать вариант основным: содержимое и подписи меняются местами, id основной записи (и ссылки на неё) остаются
  app.post<{ Params: { id: string }; Body: { variantVersion?: number; mainVersion?: number } }>('/api/notes/:id/make-main', async (req, reply) => {
    const v = liveNote(req.params.id);
    if (!v.variant_of) throw new HttpError(400, 'Это уже основной вариант');
    const main = liveNote(v.variant_of);
    if (req.body?.variantVersion !== v.version || req.body?.mainVersion !== main.version) {
      return reply.code(409).send({ error: 'Один из вариантов только что изменили. Обновите страницу и повторите.' });
    }
    const vs = stateOf(v);
    const ms = stateOf(main);
    const vLabel = v.variant_label || 'вариант';
    const mLabel = main.variant_label || 'основной';
    tx(() => {
      saveNote(main, vs, req.user, `Основным сделан вариант «${vLabel}»`, `основным сделан вариант «${vLabel}»`);
      saveNote(v, ms, req.user, `Сюда перенесён бывший основной вариант «${mLabel}»`, 'перенесён бывший основной вариант');
      run('UPDATE nodes SET variant_label = ?, status = ? WHERE id = ?', vLabel, v.status, main.id);
      run('UPDATE nodes SET variant_label = ?, status = ? WHERE id = ?', mLabel, main.status, v.id);
    });
    for (const id of [main.id, v.id]) { const n = getNode(id)!; writeNoteFile(n, readNoteBody(n)); }
    return { ok: true, mainId: main.id };
  });

  type NoteBody = { content?: string; fields?: unknown; tags?: unknown; baseVersion?: number; message?: string };

  app.put<{ Params: { id: string }; Body: NoteBody }>(
    '/api/notes/:id', async (req, reply) => {
      const n = liveNote(req.params.id);
      const current = stateOf(n);
      const next: NoteState = {
        body: String(req.body?.content ?? ''),
        fields: req.body?.fields === undefined ? current.fields : cleanFields(req.body.fields),
        tags: req.body?.tags === undefined ? current.tags : cleanTags(req.body.tags),
      };
      const message = String(req.body?.message ?? '').trim().slice(0, 300) || null;
      if (req.body?.baseVersion !== n.version) {
        return reply.code(409).send({
          error: 'Запись уже изменили',
          current: { ...current, version: n.version, updatedAt: n.updated_at, updatedBy: n.updated_by },
        });
      }
      if (sameState(next, current)) {
        run('DELETE FROM drafts WHERE note_id = ? AND user_id = ?', n.id, req.user.id);
        return { ...nodeOut(n), ...current, unchanged: true };
      }
      const fresh = saveNote(n, next, req.user, message, 'сохранено');
      return { ...nodeOut(fresh), ...next };
    });

  app.put<{ Params: { id: string }; Body: NoteBody }>('/api/notes/:id/draft', async (req) => {
    const n = liveNote(req.params.id);
    const extra = JSON.stringify({ fields: cleanFields(req.body?.fields ?? []), tags: cleanTags(req.body?.tags ?? []) });
    run(`INSERT INTO drafts (note_id, user_id, base_version, content, extra, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(note_id, user_id) DO UPDATE SET base_version = excluded.base_version, content = excluded.content,
           extra = excluded.extra, updated_at = excluded.updated_at`,
      n.id, req.user.id, Number(req.body?.baseVersion ?? n.version), String(req.body?.content ?? ''), extra, now());
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/notes/:id/draft', async (req) => {
    run('DELETE FROM drafts WHERE note_id = ? AND user_id = ?', req.params.id, req.user.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { leaving?: boolean } }>('/api/notes/:id/presence', async (req) => {
    let m = presence.get(req.params.id);
    if (!m) presence.set(req.params.id, (m = new Map()));
    if (req.body?.leaving) m.delete(req.user.id);
    else m.set(req.user.id, Date.now());
    return { presence: othersPresent(req.params.id, req.user.id) };
  });

  // ---------- Версии ----------
  app.get<{ Params: { id: string } }>('/api/notes/:id/versions', async (req) => {
    const n = getNode(req.params.id);
    if (!n) throw new HttpError(404, 'Не найдено');
    return all<{ version: number; created_at: string; user_id: number; message: string | null; title: string }>(
      'SELECT version, created_at, user_id, message, title FROM note_versions WHERE note_id = ? ORDER BY version DESC', n.id,
    ).map((v) => ({ version: v.version, createdAt: v.created_at, userId: v.user_id, message: v.message, title: v.title }));
  });

  function readVersion(n: NodeRow, version: number): NoteState {
    const v = get<{ file: string }>('SELECT file FROM note_versions WHERE note_id = ? AND version = ?', n.id, version);
    if (!v) throw new HttpError(404, 'Такой версии нет');
    const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(archiveDir(n.project_id, n.id), v.file), 'utf8'));
    // В версиях первого этапа полей и тегов не было
    return { body, fields: Array.isArray(meta.fields) ? cleanFields(meta.fields) : [], tags: cleanTags(meta.tags) };
  }

  app.get<{ Params: { id: string; v: string } }>('/api/notes/:id/versions/:v', async (req) => {
    const n = getNode(req.params.id);
    if (!n) throw new HttpError(404, 'Не найдено');
    return { version: Number(req.params.v), ...readVersion(n, Number(req.params.v)) };
  });

  app.post<{ Params: { id: string; v: string }; Body: { baseVersion?: number } }>('/api/notes/:id/versions/:v/restore', async (req, reply) => {
    const n = liveNote(req.params.id);
    const v = Number(req.params.v);
    const state = readVersion(n, v);
    if (req.body?.baseVersion !== n.version) {
      return reply.code(409).send({ error: 'Запись изменили, пока вы смотрели историю. Обновите страницу.' });
    }
    const fresh = saveNote(n, state, req.user, `Возврат к версии v${v}`, `возврат к версии v${v}`);
    return { ...nodeOut(fresh), ...state };
  });

  // Какие записи ссылаются на эту
  app.get<{ Params: { id: string } }>('/api/notes/:id/backlinks', async (req) =>
    all<NodeRow>(`SELECT nodes.* FROM note_links JOIN nodes ON nodes.id = note_links.from_id
                  WHERE note_links.to_id = ? AND nodes.deleted_at IS NULL ORDER BY nodes.name`, req.params.id)
      .map((n) => ({ ...nodeOut(n), path: parentPath(n) })));

  // Недавние изменения в проекте (для главной страницы проекта)
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/recent', async (req) => {
    getProject(req.params.pid);
    return all<NodeRow>(
      `SELECT * FROM nodes WHERE project_id = ? AND deleted_at IS NULL AND kind = 'note' AND variant_of IS NULL ORDER BY updated_at DESC LIMIT 15`, req.params.pid,
    ).map((n) => ({ ...nodeOut(n), path: displayPath(n) }));
  });
}

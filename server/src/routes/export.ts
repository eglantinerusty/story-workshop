// Экспорт: проект, папка или запись — в ZIP (Markdown + картинки + архив версий + таймлайны), запись — в .md.
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { HttpError, userById } from '../auth.js';
import { all } from '../db.js';
import { formatDay, formatRange } from '../calendar.js';
import { type Field, parseJson } from '../fields.js';
import { type NodeRow, archiveDir, fsName, getNode, projectDir, readNoteBody } from '../storage.js';
import { zipStream, type ZipEntry } from '../zip.js';
import { STATUSES } from './nodes.js';
import { getProject, type ProjectRow } from './projects.js';
import { diagramsForExport } from './diagrams.js';
import { boardsForExport } from './boards.js';
import { timelineLegend } from './timelines.js';

type MediaRow = { id: string; file: string };
type Ctx = {
  project: ProjectRow;
  cal: any;
  byId: Map<string, NodeRow>;
  media: Map<string, string>;
  /** Путь файла записи внутри архива (только для экспортируемых записей) */
  pathOf: Map<string, string>;
  usedMedia: Set<string>;
};

const posix = path.posix;
const angle = (p: string) => `<${p}>`;

function segmentsOf(n: NodeRow, byId: Map<string, NodeRow>): string[] {
  const segs: string[] = [];
  let cur: NodeRow | undefined = n;
  while (cur) { segs.unshift(fsName(cur.name)); cur = cur.parent_id ? byId.get(cur.parent_id) : undefined; }
  return segs;
}

function notePathInZip(n: NodeRow, ctx: Ctx, baseSegs: string[]): string {
  if (n.variant_of) {
    const main = ctx.byId.get(n.variant_of);
    const mainSegs = main ? segmentsOf(main, ctx.byId).slice(baseSegs.length) : [fsName(n.name)];
    const last = mainSegs.pop()!;
    return posix.join(...mainSegs, `${last} (вариант «${fsName(n.variant_label || 'вариант')}»).md`);
  }
  const segs = segmentsOf(n, ctx.byId).slice(baseSegs.length);
  return posix.join(...segs.slice(0, -1), `${segs[segs.length - 1]}.md`);
}

function renderNote(n: NodeRow, ctx: Ctx, mode: 'zip' | 'text'): string {
  const here = ctx.pathOf.get(n.id) ?? '';
  const dir = posix.dirname(here);
  const rel = (target: string) => posix.relative(dir, target) || posix.basename(target);
  const noteLink = (id: string, text: string) => {
    const t = ctx.pathOf.get(id);
    return mode === 'zip' && t ? `[${text}](${angle(rel(t))})` : text;
  };
  const mediaLink = (id: string, alt: string) => {
    const f = ctx.media.get(id);
    if (!f || mode === 'text') return alt ? `[картинка: ${alt}]` : '[картинка]';
    ctx.usedMedia.add(id);
    return `![${alt}](${angle(rel(`_media/${f}`))})`;
  };
  const rewrite = (md: string) => md
    .replace(/!\[([^\]]*)\]\(media:([0-9a-f-]{36})\)/g, (_m, alt, id) => mediaLink(id, alt))
    .replace(/\[([^\]]*)\]\(note:([0-9a-f-]{36})\)/g, (_m, text, id) => noteLink(id, text));

  const lines: string[] = [`# ${n.name}${n.variant_of ? ` — вариант «${n.variant_label ?? ''}»` : ''}`, ''];
  const tags = parseJson<string[]>(n.tags, []);
  const meta = [n.status ? `Статус: ${STATUSES[n.status]}` : '', tags.length ? `Теги: ${tags.map((t) => '#' + t.replace(/\s+/g, '_')).join(' ')}` : '']
    .filter(Boolean);
  if (meta.length) lines.push(`_${meta.join(' · ')}_`, '');
  const fields = parseJson<Field[]>(n.fields, []);
  for (const f of fields) {
    const v = f.value as any;
    if (v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    let text: string;
    switch (f.type) {
      case 'date': text = formatDay(ctx.cal, v); break;
      case 'link': text = (v as string[]).map((id) => noteLink(id, ctx.byId.get(id)?.name ?? '(удалена)')).join(', '); break;
      case 'image': text = '\n\n' + (v as string[]).map((id) => mediaLink(id, f.name)).join('\n'); break;
      case 'list': case 'color': text = (v as string[]).join(', '); break;
      case 'longtext': text = '\n\n' + rewrite(String(v)); break;
      default: text = String(v);
    }
    lines.push(`**${f.name}:** ${text}`, '');
  }
  if (fields.some((f) => f.value !== null && f.value !== '' && !(Array.isArray(f.value) && !f.value.length))) lines.push('---', '');
  lines.push(rewrite(readNoteBody(n)));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function commentsMd(notes: NodeRow[], ctx: Ctx): string | null {
  const parts: string[] = [];
  for (const n of notes) {
    const cs = all<{ id: string; parent_id: string | null; anchor: string | null; body: string; resolved: number; deleted: number; created_at: string; created_by: number }>(
      "SELECT * FROM comments WHERE target_type = 'note' AND target_id = ? ORDER BY created_at", n.id);
    if (!cs.length) continue;
    parts.push(`## ${ctx.pathOf.get(n.id)}`, '');
    for (const root of cs.filter((c) => !c.parent_id)) {
      const a = parseJson<{ exact: string } | null>(root.anchor, null);
      if (a) parts.push(`> ${a.exact.replace(/\n/g, '\n> ')}`, '');
      for (const c of [root, ...cs.filter((x) => x.parent_id === root.id)]) {
        parts.push(`- **${userById(c.created_by)?.name ?? '?'}**, ${c.created_at.slice(0, 16).replace('T', ' ')}: ${c.deleted ? '_(удалён)_' : c.body.replace(/\n/g, ' ')}`);
      }
      parts.push(root.resolved ? '- _обсуждение решено_' : '', '');
    }
  }
  return parts.length ? `# Комментарии\n\n${parts.join('\n')}` : null;
}

function timelineEntries(ctx: Ctx): ZipEntry[] {
  const out: ZipEntry[] = [];
  for (const t of all<{ id: string; name: string; legend: string }>('SELECT id, name, legend FROM timelines WHERE project_id = ? ORDER BY name', ctx.project.id)) {
    const lanes = all<{ id: string; name: string; color: string; position: number }>('SELECT * FROM lanes WHERE timeline_id = ? ORDER BY position', t.id);
    const events = all<{ id: string; lane_id: string; title: string; description: string; start: number; duration: number; notes: string; color: string | null }>(
      'SELECT * FROM events WHERE timeline_id = ? ORDER BY start', t.id);
    const md: string[] = [`# ${t.name}`, ''];
    const legend = timelineLegend(t);
    if (legend.length) {
      md.push('## Легенда цветов', '', ...legend.map((l) => `- ${l.color} — ${l.label}`), '');
    }
    const legendName = (c: string | null) => (c ? legend.find((l) => l.color.toLowerCase() === c.toLowerCase())?.label : undefined);
    for (const l of lanes) {
      const evs = events.filter((e) => e.lane_id === l.id);
      md.push(`## ${l.name}`, '');
      if (!evs.length) md.push('_(нет событий)_', '');
      for (const e of evs) {
        const notes = parseJson<string[]>(e.notes, []).map((id) => {
          const p = ctx.pathOf.get(id);
          return p ? `[${ctx.byId.get(id)?.name}](${angle(posix.relative('Таймлайны', p))})` : ctx.byId.get(id)?.name;
        }).filter(Boolean);
        md.push(`- **${formatRange(ctx.cal, e.start, e.duration)}** — ${e.title}${legendName(e.color ?? l.color) ? ` _[${legendName(e.color ?? l.color)}]_` : ''}${notes.length ? ` (${notes.join(', ')})` : ''}`);
        if (e.description.trim()) md.push(`  ${e.description.trim().replace(/\n/g, '\n  ')}`);
      }
      md.push('');
    }
    const name = fsName(t.name);
    out.push({ name: `Таймлайны/${name}.md`, data: md.join('\n') });
    out.push({
      name: `Таймлайны/${name}.json`,
      data: JSON.stringify({ timeline: t.name, legend, lanes: lanes.map((l) => ({ id: l.id, name: l.name, color: l.color })),
        events: events.map((e) => ({ ...e, notes: parseJson(e.notes, []), date: formatRange(ctx.cal, e.start, e.duration) })) }, null, 2),
    });
  }
  return out;
}

/** Схемы: список связей в Markdown + диаграмма Mermaid (её показывают GitHub, Obsidian и др.) + JSON */
function diagramEntries(ctx: Ctx): ZipEntry[] {
  const out: ZipEntry[] = [];
  const q = (t: string) => t.replace(/"/g, "'").replace(/[[\]{}<>]/g, ' ');
  for (const { diagram, cards, edges } of diagramsForExport(ctx.project.id)) {
    const title = (c: (typeof cards)[number]) => (c.noteId ? (c.note?.name ?? '(запись удалена)') : c.label) + (c.noteId && c.label ? ` (${c.label})` : '');
    const byId = new Map(cards.map((c, i) => [c.id, { c, key: 'c' + i }]));
    const md: string[] = [`# ${diagram.name}`, ''];
    for (const [kind, title] of [['card', 'Легенда: рамки карточек'], ['edge', 'Легенда: связи'], ['badge', 'Легенда: значки']] as const) {
      const items = diagram.legend.filter((l) => l.kind === kind);
      if (!items.length) continue;
      md.push(`## ${title}`, '');
      for (const l of items) md.push(`- ${kind === 'badge' ? `[${l.icon}]` : l.color} — ${l.label}`);
      md.push('');
    }
    // Принадлежность по рамкам: цвет из легенды, пунктир — тайно
    const frameName = (c: string) => diagram.legend.find((l) => l.kind === 'card' && l.color.toLowerCase() === c.toLowerCase())?.label ?? c;
    const badgeName = (icon: string) => diagram.legend.find((l) => l.kind === 'badge' && l.icon === icon)?.label ?? icon;
    const members = cards.filter((c) => c.color || c.color2 || c.badges.length).map((c) => {
      const fr = [[c.color, c.dashed], [c.color2, c.dashed2]].filter(([col]) => col)
        .map(([col, d]) => `${frameName(col as string)}${d ? ' (тайно)' : ''}`);
      const bs = c.badges.length ? [`значки: ${c.badges.map(badgeName).join(', ')}`] : [];
      return `- **${title(c)}**: ${[...fr, ...bs].join('; ')}`;
    });
    if (members.length) md.push('## Принадлежность', '', ...members, '');
    md.push('## Связи', '');
    if (!edges.length) md.push('_(нет связей)_');
    for (const e of edges) {
      const a = byId.get(e.from)?.c, b = byId.get(e.to)?.c;
      if (!a || !b) continue;
      const arrow = e.arrow === 'both' ? '↔' : e.arrow === 'end' ? '→' : '—';
      md.push(`- **${title(a)}** ${arrow} **${title(b)}**${e.label ? `: ${e.label}` : ''}`);
    }
    md.push('', '## Схема', '', '```mermaid', 'graph LR');
    for (const { c, key } of byId.values()) md.push(`  ${key}["${q(title(c))}"]`);
    for (const e of edges) {
      const a = byId.get(e.from)?.key, b = byId.get(e.to)?.key;
      if (!a || !b) continue;
      const line = e.dashed ? (e.arrow === 'none' ? '-.-' : e.arrow === 'both' ? '<-.->' : '-.->') : (e.arrow === 'none' ? '---' : e.arrow === 'both' ? '<-->' : '-->');
      md.push(`  ${a} ${line}${e.label ? `|"${q(e.label)}"|` : ''} ${b}`);
    }
    md.push('```', '');
    const name = fsName(diagram.name);
    out.push({ name: `Схемы/${name}.md`, data: md.join('\n') });
    out.push({ name: `Схемы/${name}.json`, data: JSON.stringify({ diagram: diagram.name, legend: diagram.legend, cards, edges }, null, 2) });
  }
  return out;
}

/** Пазлы: события (с датами из таймлайнов) и связи между ними в Markdown + Mermaid + JSON */
function boardEntries(ctx: Ctx): ZipEntry[] {
  const out: ZipEntry[] = [];
  const q = (t: string) => t.replace(/"/g, "'").replace(/[[\]{}<>]/g, ' ');
  for (const { board, cards, edges } of boardsForExport(ctx.project.id)) {
    const byId = new Map(cards.map((c, i) => [c.id, { c, key: 'c' + i }]));
    const md: string[] = [`# ${board.name}`, ''];
    for (const [kind, title] of [['card', 'Легенда: цвета событий'], ['edge', 'Легенда: цвета связей']] as const) {
      const items = board.legend.filter((l) => l.kind === kind);
      if (!items.length) continue;
      md.push(`## ${title}`, '', ...items.map((l) => `- ${l.color} — ${l.label}`), '');
    }
    md.push('## События', '');
    if (!cards.length) md.push('_(нет событий)_');
    const sorted = [...cards].sort((a, b) => (a.event?.start ?? Infinity) - (b.event?.start ?? Infinity));
    for (const c of sorted) {
      const date = c.event ? formatRange(ctx.cal, c.event.start, c.event.duration) : null;
      const notes = c.notes.map((id) => {
        const p = ctx.pathOf.get(id);
        return p ? `[${ctx.byId.get(id)?.name}](${angle(posix.relative('Пазлы', p))})` : ctx.byId.get(id)?.name;
      }).filter(Boolean);
      md.push(`- **${c.title}**${date ? ` — ${date}` : ''}${c.event ? ` _[${c.event.timelineName}]_` : ''}${notes.length ? ` (${notes.join(', ')})` : ''}`);
      if (c.description.trim()) md.push(`  ${c.description.trim().replace(/\n/g, '\n  ')}`);
    }
    md.push('', '## Связи', '');
    if (!edges.length) md.push('_(нет связей)_');
    for (const e of edges) {
      const a = byId.get(e.from)?.c, b = byId.get(e.to)?.c;
      if (!a || !b) continue;
      const ar = e.arrow === 'both' ? '↔' : e.arrow === 'none' ? '—' : '→';
      md.push(`- **${a.title}** ${ar} **${b.title}**${e.label ? `: ${e.label}` : ''}`);
    }
    md.push('', '## Схема', '', '```mermaid', 'graph LR');
    for (const { c, key } of byId.values()) md.push(`  ${key}["${q(c.title)}"]`);
    for (const e of edges) {
      const a = byId.get(e.from)?.key, b = byId.get(e.to)?.key;
      if (!a || !b) continue;
      const line = e.dashed ? (e.arrow === 'none' ? '-.-' : e.arrow === 'both' ? '<-.->' : '-.->') : (e.arrow === 'none' ? '---' : e.arrow === 'both' ? '<-->' : '-->');
      md.push(`  ${a} ${line}${e.label ? `|"${q(e.label)}"|` : ''} ${b}`);
    }
    md.push('```', '');
    const name = fsName(board.name);
    out.push({ name: `Пазлы/${name}.md`, data: md.join('\n') });
    out.push({ name: `Пазлы/${name}.json`, data: JSON.stringify({ board: board.name, legend: board.legend, cards, edges }, null, 2) });
  }
  return out;
}

function archiveEntries(notes: NodeRow[], ctx: Ctx): ZipEntry[] {
  const out: ZipEntry[] = [];
  for (const n of notes) {
    const dir = archiveDir(ctx.project.id, n.id);
    if (!fs.existsSync(dir)) continue;
    const label = fsName(`${posix.basename(ctx.pathOf.get(n.id) ?? n.name, '.md')}__${n.id.slice(0, 8)}`);
    for (const f of fs.readdirSync(dir)) out.push({ name: `_архив_версий/${label}/${f}`, file: path.join(dir, f) });
  }
  return out;
}

function buildCtx(project: ProjectRow): Ctx {
  const nodes = all<NodeRow>('SELECT * FROM nodes WHERE project_id = ? AND deleted_at IS NULL', project.id);
  return {
    project,
    cal: JSON.parse(project.calendar),
    byId: new Map(nodes.map((n) => [n.id, n])),
    media: new Map(all<MediaRow>('SELECT id, file FROM media WHERE project_id = ?', project.id).map((m) => [m.id, m.file])),
    pathOf: new Map(),
    usedMedia: new Set(),
  };
}

/** Узел и всё внутри него (включая варианты записей); без узла — весь проект. */
function under(root: NodeRow | null, ctx: Ctx): NodeRow[] {
  const nodes = [...ctx.byId.values()];
  if (!root) return nodes;
  const ids = new Set([root.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of nodes) if (n.parent_id && ids.has(n.parent_id) && !ids.has(n.id)) { ids.add(n.id); grew = true; }
  }
  return nodes.filter((n) => ids.has(n.id));
}

function* entriesFor(root: NodeRow | null, ctx: Ctx): Generator<ZipEntry> {
  // Пути внутри архива начинаются с самого выгружаемого узла (папки или записи)
  const baseSegs = root ? segmentsOf(root, ctx.byId).slice(0, -1) : [];
  const inside = under(root, ctx);
  const notes = inside.filter((n) => n.kind === 'note');
  for (const n of notes) ctx.pathOf.set(n.id, notePathInZip(n, ctx, baseSegs));
  for (const n of notes) yield { name: ctx.pathOf.get(n.id)!, data: renderNote(n, ctx, 'zip'), mtime: new Date(n.updated_at) };
  // Пустые папки тоже переносим (в ZIP папка — имя с «/» на конце)
  const notePaths = [...ctx.pathOf.values()];
  for (const f of inside.filter((n) => n.kind === 'folder')) {
    const rel = segmentsOf(f, ctx.byId).slice(baseSegs.length).join('/');
    if (!notePaths.some((p) => p.startsWith(rel + '/'))) yield { name: rel + '/', data: '' };
  }
  const comments = commentsMd(notes, ctx);
  if (comments) yield { name: 'Комментарии.md', data: comments };
  if (!root) {
    yield* timelineEntries(ctx);
    yield* diagramEntries(ctx);
    yield* boardEntries(ctx);
    yield {
      name: 'проект.json',
      data: JSON.stringify({
        name: ctx.project.name, calendar: ctx.cal,
        templates: all<{ name: string; fields: string; body: string }>('SELECT name, fields, body FROM templates WHERE project_id = ?', ctx.project.id)
          .map((t) => ({ name: t.name, fields: parseJson(t.fields, []), body: t.body })),
      }, null, 2),
    };
  }
  yield* archiveEntries(notes, ctx);
  const mediaDir = path.join(projectDir(ctx.project.id), '_media');
  for (const id of ctx.usedMedia) yield { name: `_media/${ctx.media.get(id)}`, file: path.join(mediaDir, ctx.media.get(id)!) };
  yield {
    name: 'ПРОЧТИ.txt',
    data: [
      `Выгрузка из «Сюжетной мастерской»: ${ctx.project.name}${root ? ` / ${root.name}` : ''}`,
      `Дата выгрузки: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
      '',
      'Записи — файлы .md (Markdown), открываются любым текстовым редактором, Obsidian, Typora и т.п.',
      'Ссылки между записями и картинки работают как относительные ссылки на файлы.',
      '_media — картинки, _архив_версий — все сохранённые версии записей и журнал изменений (history.md),',
      'Таймлайны — события с датами в календаре мира (.md для чтения, .json — полные данные).',
      'Пазлы — события на доске со связями между ними (.md для чтения, .json — полные данные).',
    ].join('\n'),
  };
}

function sendZip(reply: FastifyReply, name: string, entries: Iterable<ZipEntry>) {
  const fname = `${fsName(name)}.zip`;
  return reply
    .header('Content-Type', 'application/zip')
    .header('Content-Disposition', `attachment; filename="export.zip"; filename*=UTF-8''${encodeURIComponent(fname)}`)
    .header('Cache-Control', 'no-store')
    .send(zipStream(entries));
}

export function exportRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/export', async (req, reply) => {
    const project = getProject(req.params.pid);
    const ctx = buildCtx(project);
    return sendZip(reply, project.name, entriesFor(null, ctx));
  });

  app.get<{ Params: { id: string } }>('/api/nodes/:id/export', async (req, reply) => {
    const n = getNode(req.params.id);
    if (!n || n.deleted_at) throw new HttpError(404, 'Не найдено');
    const ctx = buildCtx(getProject(n.project_id));
    return sendZip(reply, n.name, entriesFor(ctx.byId.get(n.id)!, ctx));
  });

  // Одна запись — только текст (.md), без картинок
  app.get<{ Params: { id: string } }>('/api/notes/:id/export.md', async (req, reply) => {
    const n = getNode(req.params.id);
    if (!n || n.deleted_at || n.kind !== 'note') throw new HttpError(404, 'Не найдено');
    const ctx = buildCtx(getProject(n.project_id));
    const fname = `${fsName(n.name)}.md`;
    return reply
      .header('Content-Type', 'text/markdown; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="note.md"; filename*=UTF-8''${encodeURIComponent(fname)}`)
      .send(renderNote(n, ctx, 'text'));
  });
}

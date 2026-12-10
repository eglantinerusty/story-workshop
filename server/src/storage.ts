// Файловое хранилище: записи лежат на диске как .md в дереве папок проекта,
// архив версий — в _archive/<id записи>/, удалённое — в _trash/<id корня удаления>/.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { get } from './db.js';

export type NodeRow = {
  id: string;
  project_id: string;
  parent_id: string | null;
  kind: 'folder' | 'note';
  name: string;
  version: number;
  created_at: string;
  created_by: number | null;
  updated_at: string;
  updated_by: number | null;
  trash_root: string | null;
  deleted_at: string | null;
  deleted_by: number | null;
  fields: string;
  tags: string;
  template_id: string | null;
  status: string | null;
  variant_of: string | null;
  variant_label: string | null;
  position: number | null;
};

export const variantsDir = (projectId: string, mainId: string) => path.join(projectDir(projectId), '_variants', mainId);

export const projectDir = (projectId: string) => path.join(config.dataDir, 'projects', projectId);
export const filesDir = (projectId: string) => path.join(projectDir(projectId), 'files');
export const archiveDir = (projectId: string, noteId: string) => path.join(projectDir(projectId), '_archive', noteId);
export const trashDir = (projectId: string) => path.join(projectDir(projectId), '_trash');

export function ensureProjectDirs(projectId: string) {
  for (const d of [filesDir(projectId), path.join(projectDir(projectId), '_archive'), trashDir(projectId)]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

/** Имя, безопасное для файловой системы (и для выгрузки на Windows). */
export function fsName(name: string): string {
  let s = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
  s = s.replace(/^\.+/, '_').replace(/[. ]+$/, '');
  if (!s) s = 'Без названия';
  return s.slice(0, 120);
}

export function getNode(id: string): NodeRow | undefined {
  return get<NodeRow>('SELECT * FROM nodes WHERE id = ?', id);
}

/** Абсолютный путь узла на диске (учитывает корзину). */
export function nodePath(node: NodeRow): string {
  // Альтернативные варианты лежат отдельно от дерева: _variants/<id основной записи>/<id варианта>.md
  if (node.variant_of) return path.join(variantsDir(node.project_id, node.variant_of), `${node.id}.md`);
  const segs: string[] = [];
  let cur: NodeRow | undefined = node;
  let base = filesDir(node.project_id);
  while (cur) {
    segs.push(cur.kind === 'note' ? fsName(cur.name) + '.md' : fsName(cur.name));
    if (node.trash_root && cur.id === node.trash_root) {
      base = path.join(trashDir(node.project_id), node.trash_root);
      break;
    }
    cur = cur.parent_id ? getNode(cur.parent_id) : undefined;
  }
  return path.join(base, ...segs.reverse());
}

/** Путь относительно папки files (для отображения и архива). */
export function displayPath(node: NodeRow): string {
  const segs: string[] = [];
  let cur: NodeRow | undefined = node;
  while (cur) {
    segs.push(cur.name);
    cur = cur.parent_id ? getNode(cur.parent_id) : undefined;
  }
  return segs.reverse().join(' / ');
}

/** Путь к папке, где лежит узел («корень», если на верхнем уровне). */
export function parentPath(node: NodeRow): string {
  return displayPath(node).split(" / ").slice(0, -1).join(" / ") || "корень";
}

export function writeAtomic(file: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

const yamlStr = (v: unknown) => JSON.stringify(v ?? null);

export function withFrontmatter(meta: Record<string, unknown>, body: string): string {
  const head = Object.entries(meta).map(([k, v]) => `${k}: ${yamlStr(v)}`).join('\n');
  return `---\n${head}\n---\n\n${body.replace(/^\n+/, '')}${body.endsWith('\n') ? '' : '\n'}`;
}

/** Разбор шапки, которую пишет withFrontmatter (значения — JSON). */
export function parseFrontmatter(text: string): { meta: Record<string, unknown>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, unknown> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(': ');
    if (i < 0) continue;
    try { meta[line.slice(0, i)] = JSON.parse(line.slice(i + 2)); } catch { meta[line.slice(0, i)] = line.slice(i + 2); }
  }
  return { meta, body: text.slice(m[0].length) };
}

export function stripFrontmatter(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n\r?\n?/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

export function readNoteBody(node: NodeRow): string {
  try {
    return stripFrontmatter(fs.readFileSync(nodePath(node), 'utf8'));
  } catch {
    return '';
  }
}

export function moveOnDisk(from: string, to: string) {
  if (from === to || !fs.existsSync(from)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
}

/** Удаляет пустые папки вверх по дереву до границы base. */
export function pruneEmptyDirs(dir: string, base: string) {
  let d = dir;
  while (d.startsWith(base) && d !== base) {
    try {
      if (fs.readdirSync(d).length) return;
      fs.rmdirSync(d);
    } catch {
      return;
    }
    d = path.dirname(d);
  }
}

const stamp = (iso: string) => iso.replace('T', '_').replace(/:/g, '-').slice(0, 19);

/** Кладёт версию записи в архив и дописывает журнал history.md. Возвращает имя файла версии. */
export function archiveVersion(opts: {
  node: NodeRow;
  version: number;
  body: string;
  at: string;
  author: { login: string; name: string };
  message: string | null;
  action: string;
  extra?: Record<string, unknown>;
}): string {
  const { node, version, body, at, author, message, action, extra } = opts;
  const dir = archiveDir(node.project_id, node.id);
  const file = `v${String(version).padStart(4, '0')}__${stamp(at)}__${fsName(author.login)}.md`;
  const where = displayPath(node);
  writeAtomic(
    path.join(dir, file),
    withFrontmatter({ id: node.id, title: node.name, path: where, version, author: author.name, date: at, message, ...extra }, body),
  );
  appendHistory(node, `## v${version} — ${at.slice(0, 16).replace('T', ' ')} — ${author.name}\n` +
    `Действие: ${action}\nПуть: ${where}\n` + (message ? `Что изменили: ${message}\n` : '') + `Файл версии: ${file}\n`);
  return file;
}

export function appendHistory(node: NodeRow, entry: string) {
  const dir = archiveDir(node.project_id, node.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'history.md');
  if (!fs.existsSync(file)) fs.writeFileSync(file, `# История записи (id ${node.id})\n\n`, 'utf8');
  fs.appendFileSync(file, entry + '\n', 'utf8');
}

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(config.dataDir, 'app.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  login TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  calendar TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by INTEGER
);
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('folder','note')),
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by INTEGER,
  updated_at TEXT NOT NULL,
  updated_by INTEGER,
  trash_root TEXT,
  deleted_at TEXT,
  deleted_by INTEGER
);
CREATE INDEX IF NOT EXISTS nodes_project ON nodes(project_id);
CREATE INDEX IF NOT EXISTS nodes_parent ON nodes(parent_id);
CREATE TABLE IF NOT EXISTS note_versions (
  note_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  user_id INTEGER,
  message TEXT,
  title TEXT NOT NULL,
  file TEXT NOT NULL,
  PRIMARY KEY (note_id, version)
);
CREATE TABLE IF NOT EXISTS drafts (
  note_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  base_version INTEGER NOT NULL,
  content TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (note_id, user_id)
);
CREATE TABLE IF NOT EXISTS timelines (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  view TEXT,
  created_at TEXT NOT NULL,
  created_by INTEGER
);
CREATE TABLE IF NOT EXISTS lanes (
  id TEXT PRIMARY KEY,
  timeline_id TEXT NOT NULL REFERENCES timelines(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  timeline_id TEXT NOT NULL REFERENCES timelines(id) ON DELETE CASCADE,
  lane_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT,
  start INTEGER NOT NULL,
  duration INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by INTEGER,
  updated_at TEXT NOT NULL,
  updated_by INTEGER
);
CREATE INDEX IF NOT EXISTS events_timeline ON events(timeline_id);
CREATE TABLE IF NOT EXISTS event_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL,
  timeline_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  user_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS event_history_event ON event_history(event_id);
`);

// ---- Миграции: новые столбцы и таблицы (этап 2) ----
function addColumn(table: string, col: string, def: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('nodes', 'fields', "TEXT NOT NULL DEFAULT '[]'");
addColumn('nodes', 'tags', "TEXT NOT NULL DEFAULT '[]'");
addColumn('nodes', 'template_id', 'TEXT');
addColumn('drafts', 'extra', 'TEXT');
// Этап 3: статусы и варианты записей
addColumn('nodes', 'status', 'TEXT');
addColumn('nodes', 'variant_of', 'TEXT');
addColumn('nodes', 'variant_label', 'TEXT');

// Схемы отношений: карточки (запись или просто подпись) и стрелки между ними
db.exec(`
CREATE TABLE IF NOT EXISTS diagrams (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by INTEGER,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS diagram_cards (
  id TEXT PRIMARY KEY,
  diagram_id TEXT NOT NULL REFERENCES diagrams(id) ON DELETE CASCADE,
  note_id TEXT,
  label TEXT NOT NULL DEFAULT '',
  color TEXT,
  x REAL NOT NULL,
  y REAL NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER
);
CREATE INDEX IF NOT EXISTS diagram_cards_diagram ON diagram_cards(diagram_id);
CREATE TABLE IF NOT EXISTS diagram_edges (
  id TEXT PRIMARY KEY,
  diagram_id TEXT NOT NULL REFERENCES diagrams(id) ON DELETE CASCADE,
  from_id TEXT NOT NULL REFERENCES diagram_cards(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES diagram_cards(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  color TEXT,
  dashed INTEGER NOT NULL DEFAULT 0,
  arrow TEXT NOT NULL DEFAULT 'end',
  updated_at TEXT NOT NULL,
  updated_by INTEGER
);
CREATE INDEX IF NOT EXISTS diagram_edges_diagram ON diagram_edges(diagram_id);
`);
// Изгиб связи: смещение середины дуги от прямой (null — автоматически)
addColumn('diagram_edges', 'bend', 'REAL');
// Легенда схемы: [{ color, label }] — что означает каждый цвет
addColumn('diagrams', 'legend', "TEXT NOT NULL DEFAULT '[]'");
// Рамки карточки: основная (color, dashed) и вторая — двойная принадлежность (color2, dashed2); пунктир — тайно
addColumn('diagram_cards', 'dashed', 'INTEGER NOT NULL DEFAULT 0');
addColumn('diagram_cards', 'color2', 'TEXT');
addColumn('diagram_cards', 'dashed2', 'INTEGER NOT NULL DEFAULT 0');
// Значки на рамке карточки: id иконок, например ["crown","hourglass"]
addColumn('diagram_cards', 'badges', "TEXT NOT NULL DEFAULT '[]'");
// Легенда таймлайна: [{ color, label }] — что означает цвет события
addColumn('timelines', 'legend', "TEXT NOT NULL DEFAULT '[]'");
// Ручной порядок в левой панели; NULL — не задан (по алфавиту)
for (const t of ['nodes', 'timelines', 'diagrams']) addColumn(t, 'position', 'INTEGER');

// Пазлы: доска со свободным холстом; карточки-события и связи-стрелки между ними.
// event_id без внешнего ключа: событие таймлайна могут удалить — карточка остаётся, но без даты.
db.exec(`
CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  legend TEXT NOT NULL DEFAULT '[]',
  position INTEGER,
  created_at TEXT NOT NULL,
  created_by INTEGER,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS board_cards (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  color TEXT,
  x REAL NOT NULL,
  y REAL NOT NULL,
  notes TEXT NOT NULL DEFAULT '[]',
  event_id TEXT,
  updated_at TEXT NOT NULL,
  updated_by INTEGER
);
CREATE INDEX IF NOT EXISTS board_cards_board ON board_cards(board_id);
CREATE TABLE IF NOT EXISTS board_edges (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  from_id TEXT NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES board_cards(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  color TEXT,
  dashed INTEGER NOT NULL DEFAULT 0,
  arrow TEXT NOT NULL DEFAULT 'end',
  bend REAL,
  updated_at TEXT NOT NULL,
  updated_by INTEGER
);
CREATE INDEX IF NOT EXISTS board_edges_board ON board_edges(board_id);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('note','event')),
  target_id TEXT NOT NULL,
  parent_id TEXT,
  anchor TEXT,
  body TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolved_by INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_target ON comments(target_type, target_id);
CREATE TABLE IF NOT EXISTS comment_reads (
  user_id INTEGER NOT NULL,
  target_id TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (user_id, target_id)
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '[]',
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file TEXT NOT NULL,
  thumb TEXT,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  original_name TEXT,
  created_at TEXT NOT NULL,
  created_by INTEGER
);
CREATE TABLE IF NOT EXISTS note_links (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id)
);
CREATE INDEX IF NOT EXISTS note_links_to ON note_links(to_id);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  note_id UNINDEXED, project_id UNINDEXED, title, body, extra, tokenize = 'unicode61 remove_diacritics 2'
);
`);

type Params = SQLInputValue[];

export function all<T>(sql: string, ...params: Params): T[] {
  return db.prepare(sql).all(...params) as T[];
}
export function get<T>(sql: string, ...params: Params): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
export function run(sql: string, ...params: Params) {
  return db.prepare(sql).run(...params);
}
let txDepth = 0;
/** Транзакция; вложенные вызовы выполняются внутри внешней. */
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) {
    txDepth++;
    try { return fn(); } finally { txDepth--; }
  }
  db.exec('BEGIN');
  txDepth = 1;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth = 0;
  }
}

export const now = () => new Date().toISOString();

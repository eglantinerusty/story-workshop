// Поисковый индекс (FTS5 по основам слов) и таблица ссылок между записями.
import { all, run, tx } from './db.js';
import { type Field, fieldsText, linkedNoteIds, parseJson } from './fields.js';
import { type NodeRow, readNoteBody } from './storage.js';
import { stemText } from './stem.js';

export function indexNote(n: NodeRow, body?: string) {
  const text = body ?? readNoteBody(n);
  const fields = parseJson<Field[]>(n.fields, []);
  const tags = parseJson<string[]>(n.tags, []);
  run('DELETE FROM notes_fts WHERE note_id = ?', n.id);
  run('INSERT INTO notes_fts (note_id, project_id, title, body, extra) VALUES (?, ?, ?, ?, ?)',
    n.id, n.project_id, stemText(n.name), stemText(text), stemText(fieldsText(fields) + '\n' + tags.join(' ')));
  run('DELETE FROM note_links WHERE from_id = ?', n.id);
  for (const to of linkedNoteIds(text, fields)) {
    if (to !== n.id) run('INSERT OR IGNORE INTO note_links (from_id, to_id) VALUES (?, ?)', n.id, to);
  }
}

export function unindexNote(id: string) {
  run('DELETE FROM notes_fts WHERE note_id = ?', id);
  run('DELETE FROM note_links WHERE from_id = ?', id);
}

/** Полная переиндексация при запуске сервера: дешево даже для тысяч записей. */
export function reindexAll() {
  const notes = all<NodeRow>("SELECT * FROM nodes WHERE kind = 'note'");
  tx(() => {
    run('DELETE FROM notes_fts');
    run('DELETE FROM note_links');
    for (const n of notes) indexNote(n);
  });
  return notes.length;
}

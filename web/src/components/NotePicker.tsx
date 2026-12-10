import { useState } from 'react';
import { useEditorEnv } from './EditorEnv';

/** Выбор записи из проекта по названию. */
export function NotePicker({ exclude = [], onPick, onClose }: { exclude?: string[]; onPick: (id: string) => void; onClose?: () => void }) {
  const env = useEditorEnv();
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const list = (env?.notes ?? [])
    .filter((n) => !exclude.includes(n.id) && n.name.toLowerCase().includes(query))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(query)) - Number(!b.name.toLowerCase().startsWith(query)) || a.name.localeCompare(b.name, 'ru'))
    .slice(0, 30);
  return (
    <div className="note-picker">
      <input autoFocus placeholder="Найти запись по названию…" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); if (list[0]) onPick(list[0].id); }
          if (e.key === 'Escape') onClose?.();
        }} />
      <ul>
        {list.map((n) => (
          <li key={n.id}><button type="button" onClick={() => onPick(n.id)}><span>{n.name}</span><span className="muted small">{n.path}</span></button></li>
        ))}
        {list.length === 0 && <li className="muted small">Ничего не найдено</li>}
      </ul>
    </div>
  );
}

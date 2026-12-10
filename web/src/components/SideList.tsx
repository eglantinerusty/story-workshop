import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { Icon } from './Icon';
import { moved } from '../lib/util';

/** Список ссылок в левой панели с ручным порядком: строки перетаскиваются */
export function SideList<T extends { id: string; name: string }>({ items, icon, href, onMenu, onOrder }: {
  items: T[]; icon: 'timeline' | 'diagram' | 'puzzle'; href: (t: T) => string;
  onMenu: (e: React.MouseEvent, t: T) => void; onOrder: (ids: string[]) => void;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  const ids = items.map((i) => i.id);
  const reset = () => { setDragId(null); setOver(null); };
  const isAfter = (e: React.DragEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  return (
    <>
      {items.map((t) => (
        <NavLink key={t.id} to={href(t)} draggable
          className={({ isActive }) => `side-link ${isActive ? 'active' : ''} ${dragId === t.id ? 'dragging' : ''} ${over?.id === t.id ? (over.after ? 'drop-after' : 'drop-before') : ''}`}
          onContextMenu={(e) => onMenu(e, t)}
          onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.name); setDragId(t.id); }}
          onDragEnd={reset}
          onDragOver={(e) => {
            if (!dragId || dragId === t.id) return;
            e.preventDefault();
            const after = isAfter(e);
            if (over?.id !== t.id || over.after !== after) setOver({ id: t.id, after });
          }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
          onDrop={(e) => {
            if (!dragId) return;
            e.preventDefault();
            const next = dragId === t.id ? ids : moved(ids, dragId, t.id, isAfter(e));
            reset();
            if (next.join() !== ids.join()) onOrder(next);
          }}>
          <Icon name={icon} size={15} /> <span className="truncate">{t.name}</span>
          <button className="icon-btn sm row-action" title="Действия" onClick={(e) => onMenu(e, t)}><Icon name="more" size={14} /></button>
        </NavLink>
      ))}
    </>
  );
}

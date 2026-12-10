import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { formatDate } from '../lib/util';
import { useUserName } from '../App';
import { useProject } from './ProjectLayout';
import { Icon } from '../components/Icon';
import { useConfirm, useToast } from '../components/ui';

type TrashItem = { id: string; kind: 'folder' | 'note'; name: string; deletedAt: string; deletedBy: number; from: string; innerCount: number };
type TrashObject = { kind: 'diagram' | 'timeline' | 'board'; kindName: string; id: string; name: string; deletedAt: string; deletedBy: string | null };

export function TrashPage() {
  const { project, reloadTree, reloadTimelines, reloadDiagrams, reloadBoards } = useProject();
  const userName = useUserName();
  const toast = useToast();
  const confirm = useConfirm();
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [objects, setObjects] = useState<TrashObject[] | null>(null);

  const load = useCallback(() => api.get<TrashItem[]>(`/projects/${project.id}/trash`).then(setItems).catch((e) => toast(e.message, 'error')), [project.id, toast]);
  const loadObjects = useCallback(() => api.get<TrashObject[]>(`/projects/${project.id}/trash/objects`).then(setObjects).catch((e) => toast(e.message, 'error')), [project.id, toast]);
  useEffect(() => { load(); loadObjects(); }, [load, loadObjects]);

  const restore = async (it: TrashItem) => {
    try {
      await api.post(`/trash/${it.id}/restore`);
      toast(`«${it.name}» восстановлено`);
      await Promise.all([load(), reloadTree()]);
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  const restoreObject = async (o: TrashObject) => {
    try {
      await api.post(`/projects/${project.id}/trash/objects/${o.kind}/${o.id}/restore`);
      toast(`Восстановлено: «${o.name}»`);
      await Promise.all([loadObjects(), o.kind === 'timeline' ? reloadTimelines() : o.kind === 'diagram' ? reloadDiagrams() : reloadBoards()]);
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  const purge = async (it: TrashItem) => {
    const ok = await confirm({
      title: 'Удалить навсегда?',
      text: <p>«{it.name}»{it.innerCount ? ` и всё внутри (${it.innerCount})` : ''} будет удалено безвозвратно — вместе с историей версий.</p>,
      ok: 'Удалить навсегда', danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/trash/${it.id}`);
      await load();
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  return (
    <div className="page-pad">
      <h1>Корзина</h1>
      {items === null ? <p className="muted">Загрузка…</p> : items.length === 0 ? <p className="muted">Корзина пуста.</p> : (
        <ul className="trash-list">
          {items.map((it) => (
            <li key={it.id} className="trash-item">
              <Icon name={it.kind} size={18} />
              <div className="trash-info">
                <strong>{it.name}</strong>
                <span className="muted small">
                  из «{it.from}» · удалил(а) {userName(it.deletedBy)}, {formatDate(it.deletedAt)}{it.innerCount ? ` · внутри: ${it.innerCount}` : ''}
                </span>
              </div>
              <button className="btn btn-sm" onClick={() => restore(it)}>Восстановить</button>
              <button className="btn btn-sm btn-danger-ghost" onClick={() => purge(it)}>Удалить навсегда</button>
            </li>
          ))}
        </ul>
      )}
      {objects !== null && objects.length > 0 && (
        <>
          <h2 className="trash-subhead">Схемы, таймлайны и пазлы</h2>
          <ul className="trash-list">
            {objects.map((o) => (
              <li key={`${o.kind}-${o.id}`} className="trash-item">
                <Icon name={o.kind} size={18} />
                <div className="trash-info">
                  <strong>{o.name}</strong>
                  <span className="muted small">
                    {o.kindName} · {o.deletedBy ? `удалил(а) ${o.deletedBy}, ` : ''}{o.deletedAt ? formatDate(o.deletedAt) : ''}
                  </span>
                </div>
                <button className="btn btn-sm" onClick={() => restoreObject(o)}>Восстановить</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

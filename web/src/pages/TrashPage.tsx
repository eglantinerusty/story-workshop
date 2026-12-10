import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { formatDate } from '../lib/util';
import { useUserName } from '../App';
import { useProject } from './ProjectLayout';
import { Icon } from '../components/Icon';
import { useConfirm, useToast } from '../components/ui';

type TrashItem = { id: string; kind: 'folder' | 'note'; name: string; deletedAt: string; deletedBy: number; from: string; innerCount: number };

export function TrashPage() {
  const { project, reloadTree } = useProject();
  const userName = useUserName();
  const toast = useToast();
  const confirm = useConfirm();
  const [items, setItems] = useState<TrashItem[] | null>(null);

  const load = useCallback(() => api.get<TrashItem[]>(`/projects/${project.id}/trash`).then(setItems).catch((e) => toast(e.message, 'error')), [project.id, toast]);
  useEffect(() => { load(); }, [load]);

  const restore = async (it: TrashItem) => {
    try {
      await api.post(`/trash/${it.id}/restore`);
      toast(`«${it.name}» восстановлено`);
      await Promise.all([load(), reloadTree()]);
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
    </div>
  );
}

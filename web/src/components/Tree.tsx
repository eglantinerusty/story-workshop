import { useMemo, useState } from 'react';
import { NavLink, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { STATUS_NAMES, type TreeNode } from '../lib/types';
import { BASE } from '../lib/api';
import { byOrder, collator, loadLocal, moved, saveLocal, shifted } from '../lib/util';
import { useProject } from '../pages/ProjectLayout';
import { Icon } from './Icon';
import { Menu, Modal, PromptModal, useConfirm, useToast, type MenuItem } from './ui';

function CreateNoteModal({ onClose, onSubmit }: { onClose: () => void; onSubmit: (name: string, templateId: string | null) => Promise<void> }) {
  const { templates } = useProject();
  const [name, setName] = useState('');
  const [tpl, setTpl] = useState<string>(() => loadLocal<string>('sw-last-template', ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = templates.some((t) => t.id === tpl) ? tpl : '';
  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    try {
      saveLocal('sw-last-template', valid);
      await onSubmit(name.trim(), valid || null);
      onClose();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Modal title="Новая запись" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Отмена</button><button className="btn btn-primary" disabled={busy || !name.trim()} onClick={submit}>Создать</button></>}>
      <label className="field"><span>Название</span>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      </label>
      {templates.length > 0 && (
        <div className="field">
          <span>Шаблон</span>
          <div className="tpl-choice">
            <button type="button" className={`btn btn-sm ${valid === '' ? 'active' : ''}`} onClick={() => setTpl('')}>Пустая запись</button>
            {templates.map((t) => (
              <button type="button" key={t.id} className={`btn btn-sm ${valid === t.id ? 'active' : ''}`} onClick={() => setTpl(t.id)} title={t.fields.map((f) => f.name).join(', ')}>
                {t.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && <p className="error-text">{error}</p>}
    </Modal>
  );
}

type Dialog =
  | { type: 'create'; kind: 'folder' | 'note'; parentId: string | null }
  | { type: 'rename'; node: TreeNode }
  | { type: 'move'; node: TreeNode };

/** Выбор папки для перемещения — замена перетаскиванию на телефоне */
function MoveModal({ node, onClose, onSubmit }: { node: TreeNode; onClose: () => void; onSubmit: (parentId: string | null) => Promise<void> }) {
  const { nodes, pathOf } = useProject();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const insideSelf = (id: string) => {
    for (let cur = byId.get(id); cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) if (cur.id === node.id) return true;
    return false;
  };
  const folders = nodes.filter((n) => n.kind === 'folder' && !insideSelf(n.id))
    .map((n) => ({ id: n.id, path: pathOf(n.id) }))
    .sort((a, b) => collator.compare(a.path, b.path));
  const pick = async (parentId: string | null) => {
    setBusy(true);
    setError('');
    try { await onSubmit(parentId); onClose(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const Item = ({ id, label }: { id: string | null; label: string }) => (
    <li><button className="move-item" disabled={busy || node.parentId === id} onClick={() => pick(id)}>
      <Icon name="folder" size={15} /> <span>{label}</span>{node.parentId === id && <span className="muted small"> — сейчас здесь</span>}
    </button></li>
  );
  return (
    <Modal title={`Переместить «${node.name}»`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Отмена</button>}>
      <ul className="move-list">
        <Item id={null} label="Материалы (корень)" />
        {folders.map((f) => <Item key={f.id} id={f.id} label={f.path} />)}
      </ul>
      {error && <p className="error-text">{error}</p>}
    </Modal>
  );
}

export function Tree() {
  const { project, nodes, reloadTree, comments } = useProject();
  const { nid } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const storeKey = `sw-expanded-${project.id}`;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(loadLocal<string[]>(storeKey, [])));
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null | undefined>(undefined); // null — корень
  const [dropLine, setDropLine] = useState<{ id: string; after: boolean } | null>(null); // вставка между строками

  const children = useMemo(() => {
    const m = new Map<string | null, TreeNode[]>();
    for (const n of nodes) {
      const k = n.parentId;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(n);
    }
    for (const list of m.values()) {
      // пока порядок не задан вручную — сначала папки, затем записи
      list.sort((a, b) => (a.kind !== b.kind && a.position === b.position ? (a.kind === 'folder' ? -1 : 1) : byOrder(a, b)));
    }
    return m;
  }, [nodes]);

  const setExp = (next: Set<string>) => {
    setExpanded(next);
    saveLocal(storeKey, [...next]);
  };
  const toggle = (id: string) => {
    const next = new Set(expanded);
    next.has(id) ? next.delete(id) : next.add(id);
    setExp(next);
  };
  const expand = (id: string | null) => {
    if (id && !expanded.has(id)) setExp(new Set(expanded).add(id));
  };

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await reloadTree();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const remove = async (n: TreeNode) => {
    const inner = n.kind === 'folder' ? countInside(n.id) : 0;
    const ok = await confirm({
      title: n.kind === 'folder' ? 'Удалить папку?' : 'Удалить запись?',
      text: <p>«{n.name}»{inner ? ` и всё внутри (${inner})` : ''} попадёт в корзину. Оттуда можно восстановить.</p>,
      ok: 'В корзину', danger: true,
    });
    if (!ok) return;
    await run(() => api.del(`/nodes/${n.id}`));
    if (nid && (nid === n.id || isInside(nid, n.id))) nav(`/p/${project.id}`);
  };

  const countInside = (id: string): number =>
    (children.get(id) ?? []).reduce((s, c) => s + 1 + (c.kind === 'folder' ? countInside(c.id) : 0), 0);
  const isInside = (id: string, ancestor: string): boolean => {
    let cur = nodes.find((n) => n.id === id);
    while (cur?.parentId) {
      if (cur.parentId === ancestor) return true;
      cur = nodes.find((n) => n.id === cur!.parentId);
    }
    return false;
  };

  const openMenu = (e: React.MouseEvent, n: TreeNode | null) => {
    e.preventDefault();
    e.stopPropagation();
    const items: MenuItem[] = [];
    if (!n || n.kind === 'folder') {
      const parentId = n?.id ?? null;
      items.push({ label: 'Новая запись', onClick: () => setDialog({ type: 'create', kind: 'note', parentId }) });
      items.push({ label: 'Новая папка', onClick: () => setDialog({ type: 'create', kind: 'folder', parentId }) });
    }
    if (n) {
      if (items.length) items.push('sep');
      items.push({ label: 'Переименовать', onClick: () => setDialog({ type: 'rename', node: n }) });
      const ids = (children.get(n.parentId) ?? []).map((x) => x.id);
      const up = shifted(ids, n.id, -1), down = shifted(ids, n.id, 1);
      if (up) items.push({ label: 'Выше', onClick: () => { saveOrder(n.parentId, up); } });
      if (down) items.push({ label: 'Ниже', onClick: () => { saveOrder(n.parentId, down); } });
      items.push({ label: 'Переместить в папку…', onClick: () => setDialog({ type: 'move', node: n }) });
      items.push({ label: n.kind === 'folder' ? 'Скачать папку (ZIP)' : 'Скачать запись (ZIP)', onClick: () => { window.location.href = `${BASE}/api/nodes/${n.id}/export`; } });
      items.push('sep');
      items.push({ label: 'Удалить', danger: true, onClick: () => remove(n) });
    }
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const saveOrder = (parentId: string | null, ids: string[]) =>
    run(() => api.post(`/projects/${project.id}/order`, { kind: 'nodes', parentId, ids }));

  const resetDrag = () => { setDragId(null); setDropTarget(undefined); setDropLine(null); };

  /** Куда попадёт строка: верх и низ строки — вставка рядом, середина папки — внутрь */
  const dropSpot = (e: React.DragEvent, n: TreeNode): 'before' | 'after' | 'into' | null => {
    if (!dragId || dragId === n.id || isInside(n.id, dragId)) return null;
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    if (n.kind === 'note') return y < 0.5 ? 'before' : 'after';
    if (y < 0.28) return 'before';
    // под раскрытой папкой видно её содержимое, поэтому «после» там не предлагаем
    if (y > 0.72 && !expanded.has(n.id)) return 'after';
    return canDrop(n.id) ? 'into' : null;
  };
  const dropBeside = async (n: TreeNode, after: boolean) => {
    const dragged = nodes.find((x) => x.id === dragId);
    resetDrag();
    if (!dragged) return;
    const ids = (children.get(n.parentId) ?? []).map((x) => x.id);
    const next = moved(ids, dragged.id, n.id, after);
    if (next.join() === ids.join()) return;
    try {
      if (dragged.parentId !== n.parentId) await api.patch(`/nodes/${dragged.id}`, { parentId: n.parentId });
      await api.post(`/projects/${project.id}/order`, { kind: 'nodes', parentId: n.parentId, ids: next });
    } catch (e) { toast((e as Error).message, 'error'); }
    await reloadTree().catch(() => {});
  };
  const rowDropProps = (n: TreeNode) => ({
    onDragOver: (e: React.DragEvent) => {
      const spot = dropSpot(e, n);
      const line = spot === 'before' || spot === 'after' ? { id: n.id, after: spot === 'after' } : null;
      if (line?.id !== dropLine?.id || line?.after !== dropLine?.after) setDropLine(line);
      setDropTarget(spot === 'into' ? n.id : undefined);
      if (!spot) return;
      e.preventDefault();
      e.stopPropagation();
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!(e.currentTarget as Node).contains(e.relatedTarget as Node)) { setDropTarget(undefined); setDropLine(null); }
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const spot = dropSpot(e, n);
      if (spot === 'into') drop(n.id);
      else if (spot) dropBeside(n, spot === 'after');
      else resetDrag();
    },
  });

  const canDrop = (target: string | null) => {
    if (!dragId) return false;
    if (target === dragId) return false;
    const dragged = nodes.find((n) => n.id === dragId);
    if (!dragged || dragged.parentId === target) return false;
    if (target && isInside(target, dragId)) return false;
    return true;
  };
  const drop = (target: string | null) => {
    const id = dragId;
    resetDrag();
    if (!id || !canDrop(target)) return;
    expand(target);
    run(() => api.patch(`/nodes/${id}`, { parentId: target }));
  };

  const dropProps = (target: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!canDrop(target)) return;
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(target);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!(e.currentTarget as Node).contains(e.relatedTarget as Node)) setDropTarget(undefined);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      drop(target);
    },
  });

  const renderLevel = (parentId: string | null, depth: number): React.ReactNode =>
    (children.get(parentId) ?? []).map((n) => {
      const isOpen = expanded.has(n.id);
      const rowCls = `tree-row ${dropTarget === n.id ? 'drop-target' : ''} ${dragId === n.id ? 'dragging' : ''} ${dropLine?.id === n.id ? (dropLine.after ? 'drop-after' : 'drop-before') : ''}`;
      const common = {
        draggable: true,
        onDragStart: (e: React.DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', n.name); setDragId(n.id); },
        onDragEnd: resetDrag,
        ...rowDropProps(n),
        onContextMenu: (e: React.MouseEvent) => openMenu(e, n),
        style: { paddingLeft: 8 + depth * 14 },
      };
      const actions = (
        <span className="row-actions">
          {n.kind === 'folder' && (
            <button className="icon-btn sm" title="Создать внутри" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, items: [
              { label: 'Новая запись', onClick: () => setDialog({ type: 'create', kind: 'note', parentId: n.id }) },
              { label: 'Новая папка', onClick: () => setDialog({ type: 'create', kind: 'folder', parentId: n.id }) },
            ] }); }}><Icon name="plus" size={13} /></button>
          )}
          <button className="icon-btn sm" title="Действия" onClick={(e) => openMenu(e, n)}><Icon name="more" size={13} /></button>
        </span>
      );
      if (n.kind === 'folder') {
        return (
          <div key={n.id}>
            <div className={rowCls} {...common} onClick={() => toggle(n.id)} role="treeitem" aria-expanded={isOpen}>
              <Icon name="chevron" size={12} className={`chev ${isOpen ? 'open' : ''}`} />
              <Icon name="folder" size={15} className="tree-icon" />
              <span className="truncate">{n.name}</span>
              {actions}
            </div>
            {isOpen && renderLevel(n.id, depth + 1)}
            {isOpen && !(children.get(n.id)?.length) && (
              <div className="tree-empty muted small" style={{ paddingLeft: 30 + depth * 14 }}>пусто</div>
            )}
          </div>
        );
      }
      return (
        <NavLink key={n.id} to={`/p/${project.id}/n/${n.id}`} className={({ isActive }) => `${rowCls} ${isActive ? 'active' : ''}`} {...common} role="treeitem">
          <span className="chev-space" />
          <Icon name="note" size={15} className="tree-icon" />
          <span className="truncate">{n.name}</span>
          {n.status && <span className={`status-dot status-${n.status}`} title={STATUS_NAMES[n.status]} />}
          {comments.unread[n.id] ? <span className="unread-badge" title="Новые комментарии">{comments.unread[n.id]}</span> : null}
          {actions}
        </NavLink>
      );
    });

  return (
    <div className="side-section">
      <div className={`side-section-head ${dropTarget === null ? 'drop-target' : ''}`} {...dropProps(null)}>
        <span>Материалы</span>
        <button className="icon-btn sm" title="Новая запись" onClick={() => setDialog({ type: 'create', kind: 'note', parentId: null })}><Icon name="note" size={14} /></button>
        <button className="icon-btn sm" title="Новая папка" onClick={() => setDialog({ type: 'create', kind: 'folder', parentId: null })}><Icon name="folder" size={14} /></button>
      </div>
      <div className="tree" role="tree" onContextMenu={(e) => openMenu(e, null)}>
        {renderLevel(null, 0)}
        {nodes.length === 0 && <p className="muted small side-empty">Создайте первую папку или запись</p>}
        <div className={`tree-root-drop ${dropTarget === null ? 'drop-target' : ''}`} {...dropProps(null)}>
          {dragId && 'Перетащите сюда, чтобы переместить в корень'}
        </div>
      </div>

      {menu && <Menu anchor={menu} items={menu.items} onClose={() => setMenu(null)} />}
      {dialog?.type === 'create' && dialog.kind === 'folder' && (
        <PromptModal title="Новая папка" label="Название" ok="Создать" onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await api.post<TreeNode>(`/projects/${project.id}/nodes`, { kind: 'folder', name, parentId: dialog.parentId });
            expand(dialog.parentId);
            await reloadTree();
          }} />
      )}
      {dialog?.type === 'create' && dialog.kind === 'note' && (
        <CreateNoteModal onClose={() => setDialog(null)}
          onSubmit={async (name, templateId) => {
            const n = await api.post<TreeNode>(`/projects/${project.id}/nodes`, { kind: 'note', name, parentId: dialog.parentId, templateId });
            expand(dialog.parentId);
            await reloadTree();
            nav(`/p/${project.id}/n/${n.id}`);
          }} />
      )}
      {dialog?.type === 'move' && (
        <MoveModal node={dialog.node} onClose={() => setDialog(null)}
          onSubmit={async (parentId) => { await api.patch(`/nodes/${dialog.node.id}`, { parentId }); expand(parentId); await reloadTree(); }} />
      )}
      {dialog?.type === 'rename' && (
        <PromptModal title="Переименовать" label="Название" initial={dialog.node.name} onClose={() => setDialog(null)}
          onSubmit={async (name) => { await api.patch(`/nodes/${dialog.node.id}`, { name }); await reloadTree(); }} />
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import type { Comment, CommentAnchor } from '../lib/types';
import { formatDate, onReturnToTab, timeAgo } from '../lib/util';
import { useAuth, useUserName } from '../App';
import { Icon } from './Icon';
import { useConfirm, useToast } from './ui';

export type Thread = { root: Comment; replies: Comment[] };

export function useComments(targetType: 'note' | 'event', targetId: string, onChanged?: () => void) {
  const [comments, setComments] = useState<Comment[]>([]);
  const reload = useCallback(async () => {
    setComments(await api.get<Comment[]>(`/comments?type=${targetType}&id=${targetId}`));
  }, [targetType, targetId]);
  useEffect(() => {
    reload().catch(() => {});
    return onReturnToTab(() => reload().catch(() => {}));
  }, [reload]);
  const threads = useMemo<Thread[]>(() => comments.filter((c) => !c.parentId).map((root) => ({
    root, replies: comments.filter((c) => c.parentId === root.id),
  })), [comments]);
  const markRead = useCallback(() => api.post('/comments/read', { targetId }).then(() => onChanged?.()).catch(() => {}), [targetId, onChanged]);
  return { comments, threads, reload, markRead };
}

type PanelProps = {
  targetType: 'note' | 'event';
  targetId: string;
  threads: Thread[];
  reload: () => Promise<void>;
  /** id веток, чей фрагмент найден в текущем тексте (для записей) */
  found?: Set<string>;
  activeId?: string | null;
  onActivate?: (id: string | null) => void;
  /** Новый комментарий к выделенному фрагменту */
  pending?: CommentAnchor | null;
  onPendingDone?: () => void;
  onChanged?: () => void;
  compact?: boolean;
};

export function CommentsList(p: PanelProps) {
  const toast = useToast();
  const [showResolved, setShowResolved] = useState(false);
  const [general, setGeneral] = useState('');
  const [pendingText, setPendingText] = useState('');

  const open = p.threads.filter((t) => !t.root.resolved);
  const resolved = p.threads.filter((t) => t.root.resolved);
  const list = showResolved ? resolved : open;

  const create = async (body: string, anchor: CommentAnchor | null, parentId: string | null = null) => {
    try {
      await api.post('/comments', { targetType: p.targetType, targetId: p.targetId, body, anchor, parentId });
      await p.reload();
      p.onChanged?.();
      return true;
    } catch (e) { toast((e as Error).message, 'error'); return false; }
  };

  return (
    <div className={`comments ${p.compact ? 'comments-compact' : ''}`}>
      {p.pending && (
        <div className="thread thread-new">
          <blockquote className="thread-quote">{p.pending.exact}</blockquote>
          <textarea autoFocus rows={3} placeholder="Ваш комментарий к фрагменту…" value={pendingText} onChange={(e) => setPendingText(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && pendingText.trim()) { if (await create(pendingText.trim(), p.pending!)) { setPendingText(''); p.onPendingDone?.(); } }
              if (e.key === 'Escape') p.onPendingDone?.();
            }} />
          <div className="row">
            <button className="btn btn-sm btn-primary" disabled={!pendingText.trim()} onClick={async () => { if (await create(pendingText.trim(), p.pending!)) { setPendingText(''); p.onPendingDone?.(); } }}>Отправить</button>
            <button className="btn btn-sm" onClick={() => { setPendingText(''); p.onPendingDone?.(); }}>Отмена</button>
            <span className="muted small">Ctrl+Enter — отправить</span>
          </div>
        </div>
      )}

      {(open.length > 0 || resolved.length > 0) && (
        <div className="comments-tabs">
          <button className={`btn btn-sm ${!showResolved ? 'active' : ''}`} onClick={() => setShowResolved(false)}>Открытые ({open.length})</button>
          <button className={`btn btn-sm ${showResolved ? 'active' : ''}`} onClick={() => setShowResolved(true)}>Решённые ({resolved.length})</button>
        </div>
      )}
      {list.length === 0 && !p.pending && (
        <p className="muted small">{showResolved ? 'Решённых обсуждений нет.' : p.targetType === 'note'
          ? 'Обсуждений пока нет. Выделите фрагмент текста и нажмите 💬 на панели (или Ctrl+Alt+M), либо напишите комментарий ко всей записи ниже.'
          : 'Обсуждений пока нет.'}</p>
      )}
      {list.map((t) => (
        <ThreadView key={t.root.id} t={t} active={p.activeId === t.root.id} orphan={!!t.root.anchor && !!p.found && !p.found.has(t.root.id)}
          onActivate={() => p.onActivate?.(p.activeId === t.root.id ? null : t.root.id)}
          reply={(body) => create(body, null, t.root.id)} reload={async () => { await p.reload(); p.onChanged?.(); }} />
      ))}

      {!showResolved && (
        <div className="comment-general">
          <textarea rows={2} placeholder={p.targetType === 'note' ? 'Комментарий ко всей записи…' : 'Комментарий к событию…'} value={general} onChange={(e) => setGeneral(e.target.value)}
            onKeyDown={async (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && general.trim()) { if (await create(general.trim(), null)) setGeneral(''); } }} />
          {general.trim() && <button className="btn btn-sm btn-primary" onClick={async () => { if (await create(general.trim(), null)) setGeneral(''); }}>Отправить</button>}
        </div>
      )}
    </div>
  );
}

function ThreadView({ t, active, orphan, onActivate, reply, reload }: { t: Thread; active: boolean; orphan: boolean; onActivate: () => void; reply: (body: string) => Promise<boolean>; reload: () => Promise<void> }) {
  const userName = useUserName();
  const toast = useToast();
  const [text, setText] = useState('');
  const [replying, setReplying] = useState(false);

  const setResolved = async (resolved: boolean) => {
    try { await api.patch(`/comments/${t.root.id}`, { resolved }); await reload(); } catch (e) { toast((e as Error).message, 'error'); }
  };

  return (
    <div className={`thread ${active ? 'active' : ''} ${t.root.resolved ? 'resolved' : ''}`}>
      {t.root.anchor && (
        <button className={`thread-quote ${orphan ? 'orphan' : ''}`} onClick={onActivate} title={orphan ? '' : 'Показать в тексте'}>
          {orphan && <span className="small muted">Фрагмент изменён или удалён. Было: </span>}
          {t.root.anchor.exact.length > 220 ? t.root.anchor.exact.slice(0, 220) + '…' : t.root.anchor.exact}
        </button>
      )}
      {[t.root, ...t.replies].map((c) => <CommentView key={c.id} c={c} reload={reload} />)}
      {t.root.resolved && <p className="small muted">Решено: {userName(t.root.resolvedBy)}</p>}
      {replying ? (
        <div className="reply-box">
          <textarea autoFocus rows={2} placeholder="Ответ…" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) { if (await reply(text.trim())) { setText(''); setReplying(false); } }
              if (e.key === 'Escape') setReplying(false);
            }} />
          <div className="row">
            <button className="btn btn-sm btn-primary" disabled={!text.trim()} onClick={async () => { if (await reply(text.trim())) { setText(''); setReplying(false); } }}>Ответить</button>
            <button className="btn btn-sm" onClick={() => setReplying(false)}>Отмена</button>
          </div>
        </div>
      ) : (
        <div className="thread-actions">
          <button className="btn btn-sm" onClick={() => setReplying(true)}>Ответить</button>
          {t.root.resolved
            ? <button className="btn btn-sm" onClick={() => setResolved(false)}>Открыть снова</button>
            : <button className="btn btn-sm" onClick={() => setResolved(true)}><Icon name="check" size={13} /> Решено</button>}
        </div>
      )}
    </div>
  );
}

function CommentView({ c, reload }: { c: Comment; reload: () => Promise<void> }) {
  const { user } = useAuth();
  const userName = useUserName();
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.body);
  const mine = c.createdBy === user.id;
  if (c.deleted) return <div className="comment deleted small muted">Комментарий удалён</div>;
  return (
    <div className="comment">
      <div className="comment-head small">
        <strong>{userName(c.createdBy)}</strong>
        <span className="muted" title={formatDate(c.createdAt)}>{timeAgo(c.createdAt)}{c.updatedAt !== c.createdAt ? ' · изм.' : ''}</span>
        {mine && !editing && <>
          <button className="link-btn" onClick={() => setEditing(true)}>изменить</button>
          <button className="link-btn" onClick={async () => {
            if (!(await confirm({ title: 'Удалить комментарий?', ok: 'Удалить', danger: true }))) return;
            try { await api.del(`/comments/${c.id}`); await reload(); } catch (e) { toast((e as Error).message, 'error'); }
          }}>удалить</button>
        </>}
      </div>
      {editing ? (
        <div>
          <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="row">
            <button className="btn btn-sm btn-primary" disabled={!text.trim()} onClick={async () => {
              try { await api.patch(`/comments/${c.id}`, { body: text.trim() }); setEditing(false); await reload(); } catch (e) { toast((e as Error).message, 'error'); }
            }}>Сохранить</button>
            <button className="btn btn-sm" onClick={() => { setText(c.body); setEditing(false); }}>Отмена</button>
          </div>
        </div>
      ) : <div className="comment-body">{c.body}</div>}
    </div>
  );
}

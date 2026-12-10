import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, BASE } from '../lib/api';
import type { Calendar, CommentAnchor, Field, Note, NoteState, NoteVersion, Status, TEvent, TreeNode } from '../lib/types';
import { STATUS_NAMES, emptyValue } from '../lib/types';
import { CommentsList, useComments } from '../components/Comments';
import { formatDate, timeAgo } from '../lib/util';
import { formatDay, formatRange } from '../lib/calendar';
import { useUserName } from '../App';
import { useProject } from './ProjectLayout';
import { Editor, type EditorHandle } from '../components/Editor';
import { useEditorEnv, type LinkableNote } from '../components/EditorEnv';
import { FieldsBlock, TagsInput, isEmpty } from '../components/Fields';
import { DiffView } from '../components/DiffView';
import { Icon } from '../components/Icon';
import { Menu, Modal, PromptModal, useConfirm, useToast, type MenuItem } from '../components/ui';

type Conflict = { mine: NoteState; theirs: NoteState; version: number; updatedBy: number | null; updatedAt: string };

/** Текстовое представление записи для сравнения версий. */
function stateText(s: NoteState, cal: Calendar, notes: LinkableNote[]): string {
  const names = new Map(notes.map((n) => [n.id, n.name]));
  const lines: string[] = [];
  if (s.tags.length) lines.push(`Теги: ${s.tags.map((t) => '#' + t).join(' ')}`);
  for (const f of s.fields) {
    if (isEmpty(f)) continue;
    const v = f.value;
    let text = '';
    switch (f.type) {
      case 'date': text = formatDay(cal, v); break;
      case 'link': text = (v as string[]).map((id) => names.get(id) ?? '(удалена)').join(', '); break;
      case 'image': text = `картинок: ${(v as string[]).length}`; break;
      case 'list': case 'color': text = (v as string[]).join(', '); break;
      default: text = String(v);
    }
    lines.push(`${f.name}: ${text}`);
  }
  return (lines.length ? lines.join('\n') + '\n\n' : '') + s.body;
}

const stateDiffers = (d: { content: string; fields: Field[]; tags: string[] }, body: string, fields: Field[], tags: string[]) =>
  d.content.trim() !== body.trim() || JSON.stringify(d.fields) !== JSON.stringify(fields) || JSON.stringify(d.tags) !== JSON.stringify(tags);

export function NotePage() {
  const { nid } = useParams();
  const [note, setNote] = useState<Note | null>(null);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    setNote(null);
    setError('');
    api.get<Note>(`/notes/${nid}`).then(setNote).catch((e: ApiError) => setError(e.status === 410 ? 'Эта запись в корзине.' : e.message));
  }, [nid, reloadKey]);

  if (error) return <div className="page-pad"><p>{error}</p></div>;
  if (!note) return <div className="page-pad muted">Загрузка…</div>;
  return <NoteEditor key={`${note.id}-${reloadKey}`} initial={note} reload={() => setReloadKey((k) => k + 1)} />;
}

function NoteEditor({ initial, reload }: { initial: Note; reload: () => void }) {
  const { project, reloadTree, templates, reloadComments } = useProject();
  const env = useEditorEnv();
  const cal = project.calendar;
  const userName = useUserName();
  const toast = useToast();
  const confirm = useConfirm();
  const nav = useNavigate();
  const editorRef = useRef<EditorHandle>(null);

  const [meta, setMeta] = useState(initial);
  const [baseline, setBaseline] = useState<string | null>(null); // сохранённый текст в нормализованном виде
  const [current, setCurrent] = useState<string | null>(null);
  const [fields, setFields] = useState<Field[]>(initial.fields);
  const [baseFields, setBaseFields] = useState<Field[]>(initial.fields);
  const [tags, setTags] = useState<string[]>(initial.tags);
  const [baseTags, setBaseTags] = useState<string[]>(initial.tags);
  const [fieldsKey, setFieldsKey] = useState(0);
  const [allTags, setAllTags] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [presence, setPresence] = useState<string[]>(initial.presence);
  const [draftOffer, setDraftOffer] = useState(() => {
    const d = initial.draft;
    if (!d) return null;
    return stateDiffers(d, initial.body, initial.fields, initial.tags) ? d : null;
  });
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [mergeHint, setMergeHint] = useState<string | null>(null);
  const [panel, setPanel] = useState<'history' | 'comments' | null>(null);
  const [title, setTitle] = useState(initial.name);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  // ---- Комментарии ----
  const { threads, reload: reloadThreads, markRead } = useComments('note', initial.id, reloadComments);
  const [found, setFound] = useState<Set<string>>(new Set());
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const [pendingAnchor, setPendingAnchor] = useState<CommentAnchor | null>(null);
  const anchorItems = useMemo(() => threads.filter((t) => t.root.anchor && !t.root.resolved).map((t) => ({ id: t.root.id, anchor: t.root.anchor! })), [threads]);
  const editorComments = useMemo(() => ({
    items: anchorItems,
    activeId: activeComment,
    onClick: (id: string) => { setPanel('comments'); setActiveComment(id); },
    onResolved: (ids: string[]) => setFound((prev) => (prev.size === ids.length && ids.every((i) => prev.has(i)) ? prev : new Set(ids))),
  }), [anchorItems, activeComment]);
  const openThreads = threads.filter((t) => !t.root.resolved).length;
  useEffect(() => { if (panel === 'comments') markRead(); }, [panel, markRead, threads.length]);

  const setStatus = async (status: Status | '') => {
    try {
      const r = await api.patch<Note>(`/nodes/${meta.id}`, { status: status || null });
      setMeta((m) => ({ ...m, status: r.status }));
      reloadTree().catch(() => {});
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const fieldsDirty = JSON.stringify(fields) !== JSON.stringify(baseFields) || JSON.stringify(tags) !== JSON.stringify(baseTags);
  const dirty = (baseline !== null && current !== null && current !== baseline) || fieldsDirty;
  // Черновик, который отличается от записи только видом разметки, не предлагаем
  const offerDraft = draftOffer && stateDiffers({
    content: draftOffer.content.trim() === initial.body.trim() ? baseline ?? initial.body : draftOffer.content,
    // в старых черновиках часть полей могла остаться в исходном виде
    fields: draftOffer.fields.map((f, i) => (JSON.stringify(f) === JSON.stringify(initial.fields[i]) ? baseFields[i] ?? f : f)),
    tags: draftOffer.tags,
  }, baseline ?? initial.body, baseFields, baseTags) ? draftOffer : null;
  const versionRef = useRef(initial.version);
  versionRef.current = meta.version;
  const stateRef = useRef<NoteState>({ body: initial.body, fields, tags });
  stateRef.current = { body: current ?? initial.body, fields, tags };

  const template = templates.find((t) => t.id === meta.templateId);
  const missingFields = template ? template.fields.filter((d) => !fields.some((f) => f.name.toLowerCase() === d.name.toLowerCase())) : [];

  useEffect(() => {
    api.get<{ tag: string }[]>(`/projects/${project.id}/tags`).then((r) => setAllTags(r.map((x) => x.tag))).catch(() => {});
  }, [project.id]);

  // ---- Черновик правки: автосохранение через ~2 с после изменения ----
  const draftTimer = useRef<number>();
  const draftSaved = useRef(false); // в этом сеансе черновик уже отправлен на сервер
  const saveDraft = useCallback(() => {
    const s = stateRef.current;
    draftSaved.current = true;
    return api.put(`/notes/${meta.id}/draft`, { content: s.body, fields: s.fields, tags: s.tags, baseVersion: versionRef.current }).catch(() => {});
  }, [meta.id]);
  useEffect(() => {
    if (!dirty) {
      // правку вернули как было — черновик больше не нужен
      if (draftSaved.current) {
        draftSaved.current = false;
        api.del(`/notes/${meta.id}/draft`).catch(() => {});
      }
      return;
    }
    window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(saveDraft, 2000);
    return () => window.clearTimeout(draftTimer.current);
  }, [current, fields, tags, dirty, saveDraft, meta.id]);

  // ---- Кто ещё открыл запись ----
  useEffect(() => {
    const ping = () => api.post<{ presence: string[] }>(`/notes/${meta.id}/presence`, {}).then((r) => setPresence(r.presence)).catch(() => {});
    ping();
    // сервер считает запись открытой 60 с после сигнала — хватает сигнала раз в 30 с
    const t = window.setInterval(ping, 30_000);
    return () => {
      window.clearInterval(t);
      api.post(`/notes/${meta.id}/presence`, { leaving: true }).catch(() => {});
    };
  }, [meta.id]);

  // ---- Предупреждение при уходе с несохранёнными правками ----
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    confirm({
      title: 'Есть несохранённые правки',
      text: <p>Черновик правки сохранён автоматически — при следующем открытии записи его можно будет восстановить. Уйти со страницы?</p>,
      ok: 'Уйти',
    }).then((ok) => {
      if (ok) saveDraft();
      ok ? blocker.proceed() : blocker.reset();
    });
  }, [blocker, confirm, saveDraft]);

  /** Заменить всё содержимое (версия соавтора, черновик). */
  const replaceState = (s: NoteState, asBaseline: boolean) => {
    editorRef.current?.setMarkdown(s.body);
    const norm = editorRef.current?.getMarkdown() ?? s.body;
    setCurrent(norm);
    setFields(s.fields);
    setTags(s.tags);
    setFieldsKey((k) => k + 1);
    if (asBaseline) {
      setBaseline(norm);
      setBaseFields(s.fields);
      setBaseTags(s.tags);
    }
  };

  // ---- Сохранение ----
  const save = useCallback(async (state: NoteState, baseVersion: number) => {
    setSaving(true);
    try {
      const r = await api.put<Note & { unchanged?: boolean }>(`/notes/${meta.id}`, { content: state.body, fields: state.fields, tags: state.tags, baseVersion, message });
      setMeta((m) => ({ ...m, version: r.version, updatedAt: r.updatedAt, updatedBy: r.updatedBy }));
      setBaseline(editorRef.current?.getMarkdown() ?? state.body);
      setBaseFields(state.fields);
      setBaseTags(state.tags);
      setMessage('');
      setMergeHint(null);
      setConflict(null);
      if (!r.unchanged) toast(`Сохранено — версия ${r.version}`);
      reloadTree().catch(() => {});
      state.tags.forEach((t) => !allTags.includes(t) && setAllTags((a) => [...a, t]));
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409 && err.data?.current) {
        const c = err.data.current;
        setConflict({ mine: state, theirs: { body: c.body, fields: c.fields, tags: c.tags }, version: c.version, updatedBy: c.updatedBy, updatedAt: c.updatedAt });
      } else toast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }, [meta.id, message, reloadTree, toast, allTags]);

  const onSave = useCallback(() => {
    if (saving) return;
    save({ ...stateRef.current, body: editorRef.current?.getMarkdown() ?? stateRef.current.body }, meta.version);
  }, [meta.version, save, saving]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
        e.preventDefault();
        onSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onSave]);

  const rename = async () => {
    const t = title.trim();
    if (!t || t === meta.name) { setTitle(meta.name); return; }
    try {
      await api.patch(`/nodes/${meta.id}`, { name: t });
      setMeta((m) => ({ ...m, name: t }));
      reloadTree().catch(() => {});
    } catch (e) {
      toast((e as Error).message, 'error');
      setTitle(meta.name);
    }
  };

  // ---- Разрешение конфликта ----
  const resolve = (how: 'mine' | 'theirs' | 'merge') => {
    if (!conflict) return;
    const c = conflict;
    setMeta((m) => ({ ...m, version: c.version, updatedBy: c.updatedBy, updatedAt: c.updatedAt }));
    if (how === 'mine') {
      save(c.mine, c.version);
      return;
    }
    replaceState(c.theirs, true);
    setConflict(null);
    if (how === 'merge') setMergeHint(stateText(c.mine, cal, env?.notes ?? []));
    else api.del(`/notes/${meta.id}/draft`).catch(() => {});
  };

  // Нормализация текста поля редактором — не считается правкой
  const onNormalize = (fieldId: string, md: string) => {
    const upd = (list: Field[]) => list.map((f) => (f.id === fieldId ? { ...f, value: md } : f));
    setFields(upd);
    setBaseFields(upd);
  };

  return (
    <div className={`note-page ${panel ? 'with-panel' : ''}`}>
      <div className="note-main">
        <div className="note-head">
          <div className="crumbs muted small">{meta.path.split(' / ').slice(0, -1).join(' / ') || project.name}</div>
          <input className="note-title" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={rename}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setTitle(meta.name); (e.target as HTMLInputElement).blur(); } }}
            aria-label="Название записи" />
          <div className="note-meta small">
            <span className="muted">
              {meta.version === 0 ? 'Ещё не сохранялась' : <>Версия {meta.version} · {userName(meta.updatedBy)} · <span title={formatDate(meta.updatedAt)}>{timeAgo(meta.updatedAt)}</span></>}
              {template && <> · шаблон «{template.name}»</>}
            </span>
            <select className={`status-select status-${meta.status ?? 'none'}`} value={meta.status ?? ''} onChange={(e) => setStatus(e.target.value as Status | '')} aria-label="Статус записи">
              <option value="">без статуса</option>
              {(Object.keys(STATUS_NAMES) as Status[]).map((s) => <option key={s} value={s}>{STATUS_NAMES[s]}</option>)}
            </select>
            {presence.length > 0 && <span className="badge badge-warn">Сейчас открыто у: {presence.join(', ')}</span>}
            {dirty && <span className="badge">есть несохранённые правки</span>}
          </div>
          <TagsInput tags={tags} all={allTags} onChange={setTags} onTagClick={(t) => nav(`/p/${project.id}/search?tag=${encodeURIComponent(t)}`)} />
          <VariantsBar note={meta} dirty={dirty} current={stateRef.current} cal={cal} />
        </div>

        {offerDraft && draftOffer && (
          <div className="banner">
            <span>Есть несохранённые правки от {formatDate(draftOffer.updatedAt)}{draftOffer.baseVersion !== meta.version ? ' (сделаны поверх более старой версии)' : ''}.</span>
            <button className="btn btn-sm btn-primary" onClick={() => {
              replaceState({ body: draftOffer.content, fields: draftOffer.fields, tags: draftOffer.tags }, false);
              if (draftOffer.baseVersion !== meta.version) setMeta((m) => ({ ...m, version: draftOffer.baseVersion }));
              setDraftOffer(null);
            }}>Восстановить</button>
            <button className="btn btn-sm" onClick={() => { api.del(`/notes/${meta.id}/draft`).catch(() => {}); setDraftOffer(null); }}>Отбросить</button>
          </div>
        )}

        {mergeHint !== null && (
          <div className="banner banner-merge">
            <div>
              <strong>Ручное объединение.</strong> В редакторе — версия соавтора. Ваш вариант ниже: перенесите нужное и сохраните.
              <button className="btn btn-sm" onClick={() => setMergeHint(null)}>Скрыть</button>
            </div>
            <pre className="merge-text">{mergeHint}</pre>
          </div>
        )}

        {(fields.length > 0 || template) && (
          <div className="note-fields">
            <FieldsBlock key={fieldsKey} fields={fields} cal={cal} onChange={setFields} onNormalize={onNormalize} />
            {missingFields.length > 0 && (
              <button className="btn btn-sm" onClick={() => setFields([...fields, ...missingFields.map((d) => ({ ...d, value: emptyValue(d.type) }))])}>
                Добавить поля из шаблона ({missingFields.map((d) => d.name).join(', ')})
              </button>
            )}
          </div>
        )}

        <Editor ref={editorRef} initial={initial.body}
          onReady={(md) => { setBaseline(md); setCurrent(md); }}
          onChange={setCurrent}
          comments={editorComments}
          onComment={(a) => { setPendingAnchor(a); setPanel('comments'); }} />

        {fields.length === 0 && !template && (
          <div className="note-add-fields">
            <FieldsBlock key={`e${fieldsKey}`} fields={fields} cal={cal} onChange={setFields} />
          </div>
        )}

        <NoteLinks noteId={meta.id} version={meta.version} />
      </div>

      <div className={`savebar ${dirty ? 'has-changes' : ''}`}>
        <input className="savebar-msg" placeholder="Что изменили (необязательно)" value={message} onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onSave()} />
        <button className="btn btn-primary" disabled={saving || !dirty} onClick={onSave} title="Ctrl+S">
          {saving ? 'Сохранение…' : 'Сохранить'}
        </button>
        <button className={`btn ${panel === 'history' ? 'active' : ''}`} onClick={() => setPanel((p) => (p === 'history' ? null : 'history'))}><Icon name="history" /><span className="hide-narrow">История</span></button>
        <button className={`btn ${panel === 'comments' ? 'active' : ''}`} onClick={() => setPanel((p) => (p === 'comments' ? null : 'comments'))}>
          <Icon name="comment" /><span className="hide-narrow">Комментарии</span>{openThreads ? <span className="hide-narrow">({openThreads})</span> : null}{openThreads ? <span className="show-narrow">{openThreads}</span> : null}
        </button>
        <button className="icon-btn" title="Ещё" onClick={(e) => setMenu({
          x: e.clientX, y: e.clientY - 120, items: [
            { label: 'Скачать запись (ZIP с картинками)', onClick: () => { window.location.href = `${BASE}/api/nodes/${meta.id}/export`; } },
            { label: 'Скачать .md (только текст)', onClick: () => { window.location.href = `${BASE}/api/notes/${meta.id}/export.md`; } },
          ],
        })}><Icon name="more" /></button>
      </div>
      {menu && <Menu anchor={menu} items={menu.items} onClose={() => setMenu(null)} />}

      {panel === 'history' && (
        <HistoryPanel noteId={meta.id} currentVersion={meta.version} current={stateRef.current} cal={cal}
          onClose={() => setPanel(null)}
          onRestored={() => { reload(); reloadTree().catch(() => {}); }} dirty={dirty} />
      )}
      {panel === 'comments' && (
        <aside className="side-panel">
          <div className="side-panel-head">
            <h3>Комментарии</h3>
            <button className="icon-btn" onClick={() => { setPanel(null); setActiveComment(null); }} aria-label="Закрыть"><Icon name="close" /></button>
          </div>
          <CommentsList targetType="note" targetId={meta.id} threads={threads} reload={reloadThreads} found={found}
            activeId={activeComment} onActivate={(id) => {
              setActiveComment(id);
              // на телефоне панель закрывает текст — убираем её, чтобы показать фрагмент
              if (id && window.matchMedia('(max-width: 800px)').matches) setPanel(null);
            }}
            pending={pendingAnchor} onPendingDone={() => setPendingAnchor(null)} onChanged={reloadComments} />
        </aside>
      )}

      {conflict && (
        <Modal title="Запись успели изменить" wide onClose={() => setConflict(null)}
          footer={<>
            <button className="btn" onClick={() => resolve('theirs')}>Взять их версию</button>
            <button className="btn" onClick={() => resolve('merge')}>Объединить вручную</button>
            <button className="btn btn-primary" onClick={() => resolve('mine')}>Сохранить мою поверх</button>
          </>}>
          <p>
            Пока вы редактировали, <strong>{userName(conflict.updatedBy)}</strong> сохранил(а) версию {conflict.version} ({timeAgo(conflict.updatedAt)}).
            Ничего не потеряно: их версия уже в архиве. Выберите, что делать с вашей правкой.
          </p>
          <DiffView before={stateText(conflict.theirs, cal, env?.notes ?? [])} after={stateText(conflict.mine, cal, env?.notes ?? [])}
            beforeLabel={`версия ${conflict.version} (соавтор)`} afterLabel="ваша правка" />
        </Modal>
      )}
    </div>
  );
}

/** Альтернативные варианты записи: вкладки, создание, сравнение, «сделать основным». */
function VariantsBar({ note, dirty, current, cal }: { note: Note; dirty: boolean; current: NoteState; cal: Calendar }) {
  const { project, reloadTree } = useProject();
  const env = useEditorEnv();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  const [compare, setCompare] = useState<{ main: NoteState; label: string } | null>(null);
  const variants = note.variants;
  const me = variants.find((v) => v.id === note.id);
  const main = variants.find((v) => v.isMain);
  const go = (id: string) => nav(`/p/${project.id}/n/${id}`);

  const makeMain = async () => {
    if (!main || !me) return;
    if (dirty) { toast('Сначала сохраните правки этого варианта', 'error'); return; }
    if (!(await confirm({
      title: `Сделать «${me.label}» основным?`,
      text: <p>Содержимое этого варианта станет основной записью (ссылки на запись и её место в дереве сохранятся), а нынешний основной «{main.label}» станет альтернативным. Обе смены попадут в историю версий.</p>,
      ok: 'Сделать основным',
    }))) return;
    try {
      // Версия этого варианта — после наших сохранений; основного — перечитываем прямо сейчас
      const fresh = await api.get<Note>(`/notes/${main.id}`);
      await api.post(`/notes/${note.id}/make-main`, { variantVersion: note.version, mainVersion: fresh.version });
      toast(`«${me.label}» теперь основной вариант`);
      reloadTree().catch(() => {});
      go(main.id);
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const openCompare = async () => {
    if (!main) return;
    try {
      const m = await api.get<Note>(`/notes/${main.id}`);
      setCompare({ main: { body: m.body, fields: m.fields, tags: m.tags }, label: main.label });
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  return (
    <>
      {variants.length > 1 ? (
        <div className="variants">
          <Icon name="variants" size={14} className="muted" />
          {variants.map((v) => (
            <button key={v.id} className={`variant-tab ${v.id === note.id ? 'active' : ''}`} onClick={() => v.id !== note.id && go(v.id)}
              onDoubleClick={() => setRenaming({ id: v.id, label: v.label })} title={v.isMain ? 'Основной вариант (двойной щелчок — переименовать)' : 'Альтернативный вариант (двойной щелчок — переименовать)'}>
              {v.isMain && <span className="variant-star">★</span>}{v.label}
            </button>
          ))}
          <button className="btn btn-sm" onClick={() => setCreating(true)}><Icon name="plus" size={12} /> вариант</button>
        </div>
      ) : (
        <button className="link-btn small variants-add" onClick={() => setCreating(true)}><Icon name="variants" size={13} /> Добавить альтернативный вариант</button>
      )}
      {me && !me.isMain && (
        <div className="banner banner-variant">
          <span>Это альтернативный вариант <strong>«{me.label}»</strong>. Основной — «{main?.label}».</span>
          <button className="btn btn-sm" onClick={openCompare}>Сравнить с основным</button>
          <button className="btn btn-sm btn-primary" onClick={makeMain}>Сделать основным</button>
        </div>
      )}
      {creating && (
        <PromptModal title="Новый вариант" label="Подпись варианта (например, «Б: она погибает»)" ok="Создать"
          onClose={() => setCreating(false)}
          onSubmit={async (label) => {
            const v = await api.post<TreeNode>(`/notes/${note.id}/variants`, { label });
            toast('Вариант создан как копия текущего — меняйте его, основной останется прежним');
            go(v.id);
          }} />
      )}
      {renaming && (
        <PromptModal title="Подпись варианта" initial={renaming.label} onClose={() => setRenaming(null)}
          onSubmit={async (label) => { await api.patch(`/nodes/${renaming.id}`, { variantLabel: label }); go(note.id); window.location.reload(); }} />
      )}
      {compare && me && (
        <Modal title="Сравнение вариантов" wide onClose={() => setCompare(null)}>
          <DiffView before={stateText(compare.main, cal, env?.notes ?? [])} after={stateText(current, cal, env?.notes ?? [])}
            beforeLabel={`основной «${compare.label}»`} afterLabel={`вариант «${me.label}»`} />
        </Modal>
      )}
    </>
  );
}

/** «Упоминается в», «На таймлайнах» и «На пазлах». */
function NoteLinks({ noteId, version }: { noteId: string; version: number }) {
  const { project } = useProject();
  const [events, setEvents] = useState<(TEvent & { timelineName: string })[]>([]);
  const [backlinks, setBacklinks] = useState<(TreeNode & { path: string })[]>([]);
  const [boards, setBoards] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    api.get<(TEvent & { timelineName: string })[]>(`/notes/${noteId}/events`).then(setEvents).catch(() => {});
    api.get<(TreeNode & { path: string })[]>(`/notes/${noteId}/backlinks`).then(setBacklinks).catch(() => {});
    api.get<{ id: string; name: string }[]>(`/notes/${noteId}/boards`).then(setBoards).catch(() => {});
  }, [noteId, version]);
  if (!events.length && !backlinks.length && !boards.length) return null;
  return (
    <div className="note-backlinks">
      {backlinks.length > 0 && <>
        <h3>Упоминается в</h3>
        <ul>
          {backlinks.map((n) => (
            <li key={n.id}><Link to={`/p/${project.id}/n/${n.id}`}>{n.name}</Link><span className="muted small"> — {n.path}</span></li>
          ))}
        </ul>
      </>}
      {events.length > 0 && <>
        <h3>На таймлайнах</h3>
        <ul>
          {events.map((e) => (
            <li key={e.id}>
              <Link to={`/p/${project.id}/t/${e.timelineId}?event=${e.id}`}>{e.title}</Link>
              <span className="muted small"> — {e.timelineName}, {formatRange(project.calendar, e.start, e.duration)}</span>
            </li>
          ))}
        </ul>
      </>}
      {boards.length > 0 && <>
        <h3>На пазлах</h3>
        <ul>
          {boards.map((b) => (
            <li key={b.id}><Link to={`/p/${project.id}/b/${b.id}`}>{b.name}</Link></li>
          ))}
        </ul>
      </>}
    </div>
  );
}

function HistoryPanel(props: { noteId: string; currentVersion: number; current: NoteState; cal: Calendar; dirty: boolean; onClose: () => void; onRestored: () => void }) {
  const userName = useUserName();
  const env = useEditorEnv();
  const toast = useToast();
  const confirm = useConfirm();
  const [versions, setVersions] = useState<NoteVersion[] | null>(null);
  const [view, setView] = useState<{ version: number; state: NoteState; mode: 'read' | 'diff' } | null>(null);

  useEffect(() => {
    api.get<NoteVersion[]>(`/notes/${props.noteId}/versions`).then(setVersions).catch((e) => toast(e.message, 'error'));
  }, [props.noteId, props.currentVersion, toast]);

  const open = async (v: number) => {
    try {
      const r = await api.get<NoteState>(`/notes/${props.noteId}/versions/${v}`);
      setView({ version: v, state: r, mode: 'read' });
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const restore = async (v: number) => {
    const ok = await confirm({
      title: `Вернуть версию ${v}?`,
      text: <p>Текст, поля и теги версии {v} станут текущими и сохранятся как новая версия. Текущее содержимое останется в истории.{props.dirty ? ' Несохранённые правки будут потеряны.' : ''}</p>,
      ok: 'Вернуть',
    });
    if (!ok) return;
    try {
      await api.post(`/notes/${props.noteId}/versions/${v}/restore`, { baseVersion: props.currentVersion });
      toast(`Возвращена версия ${v}`);
      setView(null);
      props.onRestored();
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  return (
    <aside className="side-panel">
      <div className="side-panel-head">
        <h3>История версий</h3>
        <button className="icon-btn" onClick={props.onClose} aria-label="Закрыть"><Icon name="close" /></button>
      </div>
      {versions === null ? <p className="muted">Загрузка…</p> : versions.length === 0 ? <p className="muted">Версий пока нет — они появятся после первого сохранения.</p> : (
        <ul className="version-list">
          {versions.map((v) => (
            <li key={v.version}>
              <button className="version-item" onClick={() => open(v.version)}>
                <span className="version-num">v{v.version}{v.version === props.currentVersion ? ' · текущая' : ''}</span>
                <span className="small">{userName(v.userId)} · {formatDate(v.createdAt)}</span>
                {v.message && <span className="small muted">«{v.message}»</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {view && (
        <Modal title={`Версия ${view.version}`} wide onClose={() => setView(null)}
          footer={<>
            <button className={`btn ${view.mode === 'read' ? 'active' : ''}`} onClick={() => setView({ ...view, mode: 'read' })}>Содержимое</button>
            <button className={`btn ${view.mode === 'diff' ? 'active' : ''}`} onClick={() => setView({ ...view, mode: 'diff' })}>Сравнить с текущим</button>
            <span className="spacer" />
            {view.version !== props.currentVersion && <button className="btn btn-primary" onClick={() => restore(view.version)}>Вернуть эту версию</button>}
          </>}>
          {view.mode === 'read' ? (
            <div key={view.version}>
              <TagsInput tags={view.state.tags} all={[]} editable={false} />
              <FieldsBlock fields={view.state.fields} cal={props.cal} editable={false} />
              <Editor initial={view.state.body} editable={false} />
            </div>
          ) : (
            <DiffView before={stateText(view.state, props.cal, env?.notes ?? [])} after={stateText(props.current, props.cal, env?.notes ?? [])}
              beforeLabel={`версия ${view.version}`} afterLabel="текущее содержимое" />
          )}
        </Modal>
      )}
    </aside>
  );
}

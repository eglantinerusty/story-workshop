import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import type { Calendar, Lane, TEvent, TimelineLegendItem, TreeNode } from '../lib/types';
import { formatRange } from '../lib/calendar';
import { formatDate } from '../lib/util';
import { useUserName } from '../App';
import { useProject } from '../pages/ProjectLayout';
import { Editor } from '../components/Editor';
import { Icon } from '../components/Icon';
import { useConfirm, useToast } from '../components/ui';
import { NotePicker } from '../components/NotePicker';
import { CommentsList, useComments } from '../components/Comments';
import { DateInput } from './DateInput';
import { EventColorField } from './Legend';

export { EVENT_COLORS } from './Legend';

type Form = Pick<TEvent, 'title' | 'description' | 'color' | 'start' | 'duration' | 'laneId' | 'notes'>;
const toForm = (e: TEvent): Form => ({ title: e.title, description: e.description, color: e.color, start: e.start, duration: e.duration, laneId: e.laneId, notes: e.notes });

type Props = {
  event: TEvent;
  lanes: Lane[];
  cal: Calendar;
  legend: TimelineLegendItem[];
  onEditLegend: () => void;
  autoFocusTitle: boolean;
  onSaved: (e: TEvent) => void;
  onConflict: () => void;
  onDeleted: (id: string) => void;
  onClose: () => void;
};

export function EventPanel({ event, lanes, cal, legend, onEditLegend, autoFocusTitle, onSaved, onConflict, onDeleted, onClose }: Props) {
  const { project, nodes, reloadTree } = useProject();
  const userName = useUserName();
  const toast = useToast();
  const confirm = useConfirm();
  const [form, setForm] = useState<Form>(toForm(event));
  const [descKey, setDescKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [picker, setPicker] = useState(false);
  const [history, setHistory] = useState<{ version: number; action: string; userId: number; createdAt: string }[] | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const baseline = useRef(JSON.stringify(toForm(event)));
  const prevEvent = useRef(event);
  const dirty = JSON.stringify(form) !== baseline.current;

  // Событие изменилось снаружи (перетаскивание, соавтор) — подтягиваем, если нет своих правок
  useEffect(() => {
    const fresh = toForm(event);
    const prev = prevEvent.current;
    if (!dirty) {
      if (fresh.description !== form.description) setDescKey((k) => k + 1);
      setForm(fresh);
    } else {
      // Есть свои правки в форме — переносим только то, что сдвинули на шкале
      setForm((f) => ({
        ...f,
        ...(prev.start !== event.start || prev.duration !== event.duration ? { start: event.start, duration: event.duration } : {}),
        ...(prev.laneId !== event.laneId ? { laneId: event.laneId } : {}),
      }));
    }
    prevEvent.current = event;
    baseline.current = JSON.stringify(fresh);
    setHistory(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event.version]);

  useEffect(() => {
    if (autoFocusTitle) setTimeout(() => titleRef.current?.select(), 30);
  }, [autoFocusTitle, event.id]);

  const patch = async (body: Partial<Form>) => {
    const r = await api.patch<TEvent>(`/events/${event.id}`, { ...body, baseVersion: event.version });
    onSaved(r);
    return r;
  };

  const save = async () => {
    if (!form.title.trim()) { toast('Название не может быть пустым', 'error'); return; }
    setSaving(true);
    try {
      const r = await patch(form);
      baseline.current = JSON.stringify(toForm(r));
      setForm(toForm(r));
    } catch (e) {
      if ((e as ApiError).status === 409) {
        toast('Событие только что изменил соавтор — показана актуальная версия. Ваши правки остались в форме, сохраните ещё раз.', 'error');
        onConflict();
      } else toast((e as Error).message, 'error');
    } finally { setSaving(false); }
  };

  const remove = async () => {
    if (!(await confirm({ title: 'Удалить событие?', text: <p>«{event.title}» будет удалено с таймлайна. Привязанные записи останутся.</p>, ok: 'Удалить', danger: true }))) return;
    try {
      await api.del(`/events/${event.id}`);
      onDeleted(event.id);
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const noteById = useMemo(() => new Map(nodes.filter((n) => n.kind === 'note').map((n) => [n.id, n])), [nodes]);

  const createNote = async () => {
    try {
      const n = await api.post<TreeNode>(`/projects/${project.id}/nodes`, { kind: 'note', name: form.title.trim() || event.title, parentId: null });
      await reloadTree();
      await patch({ notes: [...event.notes, n.id] });
      setForm((f) => ({ ...f, notes: f.notes.includes(n.id) ? f.notes : [...f.notes, n.id] }));
      toast('Запись создана в корне «Материалов» и привязана к событию.');
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const isPeriod = form.duration > 0;

  return (
    <aside className="side-panel event-panel" onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') { e.preventDefault(); save(); } }}>
      <div className="side-panel-head">
        <h3>Событие</h3>
        <button className="icon-btn" onClick={onClose} aria-label="Закрыть"><Icon name="close" /></button>
      </div>

      <label className="field">
        <span>Название</span>
        <input ref={titleRef} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && save()} />
      </label>

      <div className="field">
        <span>Начало</span>
        <DateInput cal={cal} value={form.start} onChange={(start) => setForm({ ...form, start })} />
      </div>
      <label className="check">
        <input type="checkbox" checked={isPeriod} onChange={(e) => setForm({ ...form, duration: e.target.checked ? Math.max(1, Math.round(cal.months[0].days)) : 0 })} />
        Длится какое-то время
      </label>
      {isPeriod && (
        <div className="field">
          <span>Конец</span>
          <DateInput cal={cal} value={form.start + form.duration} onChange={(end) => setForm({ ...form, duration: Math.max(0, end - form.start) })} />
        </div>
      )}
      <p className="muted small date-preview">{formatRange(cal, form.start, form.duration)}</p>

      <label className="field">
        <span>Дорожка</span>
        <select value={form.laneId} onChange={(e) => setForm({ ...form, laneId: e.target.value })}>
          {lanes.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>

      <div className="field">
        <span>Цвет</span>
        <EventColorField value={form.color} onChange={(color) => setForm((f) => ({ ...f, color }))} legend={legend} onEditLegend={onEditLegend} />
      </div>

      <div className="field">
        <span>Кратко</span>
        <Editor key={`${event.id}-${descKey}`} compact initial={form.description} placeholder="Короткое описание события…"
          onChange={(description) => setForm((f) => ({ ...f, description }))}
          onReady={(md) => { if (md !== form.description && !dirty) { setForm((f) => ({ ...f, description: md })); baseline.current = JSON.stringify({ ...toForm(event), description: md }); } }} />
      </div>

      <div className="field">
        <span>Подробные записи</span>
        <ul className="linked-notes">
          {form.notes.map((id) => {
            const n = noteById.get(id);
            return (
              <li key={id}>
                <Icon name="note" size={14} />
                {n ? <Link to={`/p/${project.id}/n/${id}`} className="truncate">{n.name}</Link> : <span className="muted">(запись удалена)</span>}
                <button className="icon-btn sm" title="Отвязать" onClick={() => setForm({ ...form, notes: form.notes.filter((x) => x !== id) })}><Icon name="close" size={12} /></button>
              </li>
            );
          })}
        </ul>
        <div className="row">
          <button className="btn btn-sm" onClick={() => setPicker((v) => !v)}><Icon name="link" size={14} /> Привязать запись</button>
          <button className="btn btn-sm" onClick={createNote}><Icon name="plus" size={14} /> Создать запись</button>
        </div>
        {picker && <NotePicker exclude={form.notes} onClose={() => setPicker(false)} onPick={(id) => { setForm({ ...form, notes: [...form.notes, id] }); setPicker(false); }} />}
      </div>

      <div className="panel-actions">
        <button className="btn btn-primary" disabled={!dirty || saving} onClick={save}>{saving ? 'Сохранение…' : 'Сохранить'}</button>
        {dirty && <button className="btn" onClick={() => { setForm(toForm(event)); setDescKey((k) => k + 1); }}>Отменить</button>}
        <span className="spacer" />
        <button className="btn btn-danger-ghost" onClick={remove}><Icon name="trash" size={14} /> Удалить</button>
      </div>

      <EventComments eventId={event.id} />

      <details className="event-history" onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open && !history) api.get<typeof history>(`/events/${event.id}/history`).then(setHistory).catch(() => {});
      }}>
        <summary className="small">История изменений</summary>
        {history === null ? <p className="muted small">Загрузка…</p> : (
          <ul className="small">
            {history!.map((h, i) => <li key={i}>v{h.version} · {h.action} · {userName(h.userId)} · {formatDate(h.createdAt)}</li>)}
          </ul>
        )}
      </details>
      <p className="muted small">Изменено: {userName(event.updatedBy)}, {formatDate(event.updatedAt)}</p>
    </aside>
  );
}

function EventComments({ eventId }: { eventId: string }) {
  const { reloadComments } = useProject();
  const { threads, reload, markRead } = useComments('event', eventId, reloadComments);
  const open = threads.filter((t) => !t.root.resolved).length;
  return (
    <details className="event-comments" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) markRead(); }} open={open > 0}>
      <summary className="small">Комментарии{open ? ` (${open})` : ''}</summary>
      <CommentsList targetType="event" targetId={eventId} threads={threads} reload={reload} onChanged={reloadComments} compact />
    </details>
  );
}

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { Calendar, Project } from '../lib/types';
import { dateToDay, formatDay, yearLength } from '../lib/calendar';
import { useProject } from './ProjectLayout';
import { Icon } from '../components/Icon';
import { Modal, useToast } from '../components/ui';
import { TemplatesSection } from './TemplatesSection';

export function SettingsPage() {
  const { project, setProject } = useProject();
  const toast = useToast();
  const [name, setName] = useState(project.name);
  const [cal, setCal] = useState<Calendar>(project.calendar);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const calDirty = JSON.stringify(cal) !== JSON.stringify(project.calendar);

  const saveName = async () => {
    if (!name.trim() || name === project.name) return;
    try {
      setProject(await api.patch<Project>(`/projects/${project.id}`, { name }));
      toast('Название сохранено');
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  const saveCal = async () => {
    setSaving(true);
    try {
      const p = await api.put<Project>(`/projects/${project.id}/calendar`, { calendar: cal });
      setProject(p);
      setCal(p.calendar);
      toast('Календарь сохранён');
    } catch (e) { toast((e as Error).message, 'error'); } finally { setSaving(false); }
  };

  const setMonth = (i: number, patch: Partial<Calendar['months'][number]>) =>
    setCal({ ...cal, months: cal.months.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const moveMonth = (i: number, d: number) => {
    const months = [...cal.months];
    const j = i + d;
    if (j < 0 || j >= months.length) return;
    [months[i], months[j]] = [months[j], months[i]];
    setCal({ ...cal, months });
  };
  const setEra = (i: number, patch: Partial<Calendar['eras'][number]>) =>
    setCal({ ...cal, eras: cal.eras.map((e, j) => (j === i ? { ...e, ...patch } : e)) });

  // Пример даты для предпросмотра: 12-й день 3-го месяца, год 312 последней эпохи
  const lastEra = [...cal.eras].sort((a, b) => a.startYear - b.startYear).at(-1)!;
  let sample = '';
  try {
    const sampleDay = dateToDay(cal, lastEra.startYear + 311, Math.min(2, cal.months.length - 1), 12);
    sample = `${formatDay(cal, sampleDay, 'day')}  ·  ${formatDay(cal, sampleDay, 'month')}  ·  ${formatDay(cal, sampleDay, 'year')}`;
  } catch { sample = '—'; }

  return (
    <div className="page-pad settings">
      <h1>Настройки проекта</h1>

      <section className="card">
        <h2>Название</h2>
        <div className="row">
          <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveName()} />
          <button className="btn" disabled={!name.trim() || name === project.name} onClick={saveName}>Сохранить</button>
        </div>
      </section>

      <section className="card">
        <h2>Календарь мира</h2>
        <p className="muted small">Один календарь на проект, его используют все таймлайны. В году {yearLength(cal)} дн.</p>

        <h3>Месяцы</h3>
        <table className="cal-table">
          <thead><tr><th>Название</th><th>В датах («12 …»)</th><th>Дней</th><th /></tr></thead>
          <tbody>
            {cal.months.map((m, i) => (
              <tr key={i}>
                <td><input value={m.name} onChange={(e) => setMonth(i, { name: e.target.value })} /></td>
                <td><input value={m.genitive} placeholder={m.name} onChange={(e) => setMonth(i, { genitive: e.target.value })} /></td>
                <td><input type="number" min={1} className="num" value={m.days} onChange={(e) => setMonth(i, { days: Math.max(1, Number(e.target.value) || 1) })} /></td>
                <td className="nowrap">
                  <button className="icon-btn sm" title="Выше" onClick={() => moveMonth(i, -1)}><Icon name="up" size={14} /></button>
                  <button className="icon-btn sm" title="Ниже" onClick={() => moveMonth(i, 1)}><Icon name="down" size={14} /></button>
                  <button className="icon-btn sm" title="Удалить" disabled={cal.months.length <= 1}
                    onClick={() => setCal({ ...cal, months: cal.months.filter((_, j) => j !== i) })}><Icon name="close" size={14} /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn btn-sm" onClick={() => setCal({ ...cal, months: [...cal.months, { name: `Месяц ${cal.months.length + 1}`, genitive: '', days: 30 }] })}>
          <Icon name="plus" size={14} /> Месяц
        </button>

        <h3>Эпохи</h3>
        <p className="muted small">Счёт лет в каждой эпохе начинается с 1. «Начало» — с какого года сквозного счёта мира начинается эпоха.</p>
        <table className="cal-table">
          <thead><tr><th>Название</th><th>Начало (сквозной год)</th><th /></tr></thead>
          <tbody>
            {cal.eras.map((e, i) => (
              <tr key={i}>
                <td><input value={e.name} placeholder="например, Второй эпохи" onChange={(ev) => setEra(i, { name: ev.target.value })} /></td>
                <td><input type="number" className="num" value={e.startYear} onChange={(ev) => setEra(i, { startYear: Math.floor(Number(ev.target.value) || 0) })} /></td>
                <td><button className="icon-btn sm" title="Удалить" disabled={cal.eras.length <= 1}
                  onClick={() => setCal({ ...cal, eras: cal.eras.filter((_, j) => j !== i) })}><Icon name="close" size={14} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
        <button className="btn btn-sm" onClick={() => {
          const last = Math.max(...cal.eras.map((e) => e.startYear));
          setCal({ ...cal, eras: [...cal.eras, { name: 'Новая эпоха', startYear: last + 1000 }] });
        }}><Icon name="plus" size={14} /> Эпоха</button>
        <label className="field inline">
          <span>Слово для лет до первой эпохи</span>
          <input value={cal.beforeFirstEra} onChange={(e) => setCal({ ...cal, beforeFirstEra: e.target.value })} />
        </label>

        <h3>Как записывать даты</h3>
        <p className="muted small">{'{D}'} — день, {'{M}'} — месяц, {'{Mg}'} — месяц в форме «для дат», {'{Y}'} — год в эпохе, {'{E}'} — эпоха.</p>
        <div className="tpl-grid">
          {(['day', 'month', 'year'] as const).map((k) => (
            <label key={k} className="field">
              <span>{k === 'day' ? 'Полная дата' : k === 'month' ? 'Месяц и год' : 'Только год'}</span>
              <input value={cal.templates[k]} onChange={(e) => setCal({ ...cal, templates: { ...cal.templates, [k]: e.target.value } })} />
            </label>
          ))}
        </div>
        <p className="preview">Пример: <strong>{sample}</strong></p>

        <div className="row">
          <button className="btn btn-primary" disabled={!calDirty || saving} onClick={saveCal}>Сохранить календарь</button>
          {calDirty && <button className="btn" onClick={() => setCal(project.calendar)}>Отменить изменения</button>}
        </div>
        <p className="muted small">События хранят даты как номер дня, поэтому при изменении длины месяцев подписи дат у существующих событий пересчитаются.</p>
      </section>

      <TemplatesSection />

      <section className="card danger-zone">
        <h2>Удаление проекта</h2>
        <p className="muted small">Данные не стираются с сервера сразу, а переносятся в отдельную папку — их можно будет вернуть вручную.</p>
        <button className="btn btn-danger-ghost" onClick={() => setDeleting(true)}>Удалить проект…</button>
      </section>
      {deleting && <DeleteProject project={project} onClose={() => setDeleting(false)} />}
    </div>
  );
}

function DeleteProject({ project, onClose }: { project: Project; onClose: () => void }) {
  const [text, setText] = useState('');
  const toast = useToast();
  const nav = useNavigate();
  return (
    <Modal title="Удалить проект?" onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Отмена</button>
        <button className="btn btn-danger" disabled={text !== project.name} onClick={async () => {
          try { await api.del(`/projects/${project.id}`, { confirmName: text }); nav('/'); } catch (e) { toast((e as Error).message, 'error'); }
        }}>Удалить</button>
      </>}>
      <p>Чтобы подтвердить, введите название проекта: <strong>{project.name}</strong></p>
      <input autoFocus value={text} onChange={(e) => setText(e.target.value)} />
    </Modal>
  );
}

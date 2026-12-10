import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { STATUS_NAMES, type BoardHit, type Snip, type Status } from '../lib/types';
import { formatRange } from '../lib/calendar';
import { useProject } from './ProjectLayout';
import { Icon } from '../components/Icon';

type NoteHit = { id: string; name: string; path: string; tags: string[]; templateId: string | null; snippet: Snip; status: Status | null; variantLabel: string | null };
type EventHit = { id: string; title: string; start: number; duration: number; timelineId: string; timelineName: string; snippet: Snip };

const SnipView = ({ s }: { s: Snip }) => (
  <span className="snippet">{s.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</span>
);

export function SearchPage() {
  const { project, templates } = useProject();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const tag = params.get('tag') ?? '';
  const template = params.get('template') ?? '';
  const status = params.get('status') ?? '';
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
  const [res, setRes] = useState<{ notes: NoteHit[]; events: EventHit[]; boards: BoardHit[] } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api.get<{ tag: string; count: number }[]>(`/projects/${project.id}/tags`).then(setTags).catch(() => {});
  }, [project.id]);

  useEffect(() => {
    if (!q.trim() && !tag && !template && !status) { setRes(null); return; }
    let alive = true;
    setLoading(true);
    const qs = new URLSearchParams({ q, tag, template, status });
    api.get<{ notes: NoteHit[]; events: EventHit[]; boards: BoardHit[] }>(`/projects/${project.id}/search?${qs}`)
      .then((r) => alive && setRes(r)).catch(() => alive && setRes({ notes: [], events: [], boards: [] })).finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [project.id, q, tag, template, status]);

  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const tplName = (id: string | null) => templates.find((t) => t.id === id)?.name;

  return (
    <div className="page-pad search-page">
      <h1>Поиск</h1>
      <div className="search-filters">
        <select value={tag} onChange={(e) => setParam('tag', e.target.value)} aria-label="Тег">
          <option value="">Любой тег</option>
          {tags.map((t) => <option key={t.tag} value={t.tag}>#{t.tag} ({t.count})</option>)}
        </select>
        <select value={template} onChange={(e) => setParam('template', e.target.value)} aria-label="Шаблон">
          <option value="">Любой шаблон</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <select value={status} onChange={(e) => setParam('status', e.target.value)} aria-label="Статус">
          <option value="">Любой статус</option>
          {(Object.keys(STATUS_NAMES) as Status[]).map((s) => <option key={s} value={s}>{STATUS_NAMES[s]}</option>)}
        </select>
        {(tag || template || status) && <button className="btn btn-sm" onClick={() => setParams(q ? { q } : {}, { replace: true })}>Сбросить фильтры</button>}
      </div>
      {q && <p className="muted">Запрос: «{q}» — ищутся и другие формы слов («Алиса» найдёт «Алисы», «Алисе»).</p>}

      {!res && !loading && (
        <div className="hint-card">
          <p>Введите слово в поле поиска слева (Ctrl+K) или выберите тег.</p>
          {tags.length > 0 && <div className="chips">{tags.map((t) => (
            <span key={t.tag} className="chip chip-tag"><button className="chip-main" onClick={() => setParam('tag', t.tag)}>#{t.tag} <span className="muted">{t.count}</span></button></span>
          ))}</div>}
        </div>
      )}
      {loading && <p className="muted">Ищу…</p>}

      {res && !loading && (
        <>
          {res.notes.length === 0 && res.events.length === 0 && res.boards.length === 0 && <p>Ничего не найдено.</p>}
          {res.notes.length > 0 && (
            <section>
              <h2>Записи <span className="muted small">{res.notes.length}</span></h2>
              <ul className="search-results">
                {res.notes.map((n) => (
                  <li key={n.id}>
                    <Link to={`/p/${project.id}/n/${n.id}`} className="search-hit">
                      <span className="search-hit-title"><Icon name="note" size={15} /> {n.name}
                        {n.variantLabel && <span className="badge">вариант «{n.variantLabel}»</span>}
                        {tplName(n.templateId) && <span className="badge">{tplName(n.templateId)}</span>}
                        {n.status && <span className={`badge status-badge status-${n.status}`}>{STATUS_NAMES[n.status]}</span>}
                      </span>
                      <span className="muted small">{n.path}</span>
                      {n.snippet.length > 0 && <SnipView s={n.snippet} />}
                      {n.tags.length > 0 && <span className="small muted">{n.tags.map((t) => '#' + t).join(' ')}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {res.events.length > 0 && (
            <section>
              <h2>События на таймлайнах <span className="muted small">{res.events.length}</span></h2>
              <ul className="search-results">
                {res.events.map((e) => (
                  <li key={e.id}>
                    <Link to={`/p/${project.id}/t/${e.timelineId}?event=${e.id}`} className="search-hit">
                      <span className="search-hit-title"><Icon name="timeline" size={15} /> {e.title}</span>
                      <span className="muted small">{e.timelineName} · {formatRange(project.calendar, e.start, e.duration)}</span>
                      {e.snippet.length > 0 && <SnipView s={e.snippet} />}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {res.boards.length > 0 && (
            <section>
              <h2>События на пазлах <span className="muted small">{res.boards.length}</span></h2>
              <ul className="search-results">
                {res.boards.map((c) => (
                  <li key={c.id}>
                    <Link to={`/p/${project.id}/b/${c.boardId}`} className="search-hit">
                      <span className="search-hit-title"><Icon name="puzzle" size={15} /> {c.title}</span>
                      <span className="muted small">{c.boardName}{c.start != null ? ` · ${formatRange(project.calendar, c.start, c.duration ?? 0)}` : ''}</span>
                      {c.snippet.length > 0 && <SnipView s={c.snippet} />}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

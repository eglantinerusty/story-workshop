import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, BASE } from '../lib/api';
import type { TreeNode } from '../lib/types';
import { formatDate, timeAgo } from '../lib/util';
import { useUserName } from '../App';
import { useProject } from './ProjectLayout';
import { Icon } from '../components/Icon';

export function ProjectHome() {
  const { project, nodes, timelines } = useProject();
  const userName = useUserName();
  const [recent, setRecent] = useState<(TreeNode & { path: string })[]>([]);

  useEffect(() => {
    api.get<(TreeNode & { path: string })[]>(`/projects/${project.id}/recent`).then(setRecent).catch(() => {});
  }, [project.id, nodes]);

  const notes = nodes.filter((n) => n.kind === 'note').length;
  const folders = nodes.length - notes;

  return (
    <div className="page-pad home">
      <h1>{project.name}</h1>
      <div className="row">
        <p className="muted">{notes} записей · {folders} папок · {timelines.length} таймлайнов</p>
        <span className="spacer" />
        <a className="btn btn-sm" href={`${BASE}/api/projects/${project.id}/export`} title="Все записи, картинки, история версий и таймлайны в одном архиве">
          <Icon name="download" size={14} /> Скачать проект (ZIP)
        </a>
      </div>

      {nodes.length === 0 && timelines.length === 0 && (
        <div className="hint-card">
          <h3>С чего начать</h3>
          <ol>
            <li>Создайте папки в разделе «Материалы» слева — например, «Персонажи», «Локации», «Сюжет».</li>
            <li>Добавьте записи. Каждое сохранение попадает в историю версий.</li>
            <li>Создайте таймлайн и расставьте на нём события — двойной щелчок по дорожке.</li>
            <li>В «Настройках» задайте календарь мира: свои месяцы и эпохи.</li>
          </ol>
        </div>
      )}

      {recent.length > 0 && (
        <section>
          <h2>Недавние изменения</h2>
          <ul className="recent-list">
            {recent.map((n) => (
              <li key={n.id}>
                <Link to={`/p/${project.id}/n/${n.id}`} className="recent-item">
                  <Icon name="note" size={15} />
                  <span className="truncate">{n.path}</span>
                  <span className="muted small nowrap" title={formatDate(n.updatedAt)}>{userName(n.updatedBy)}, {timeAgo(n.updatedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

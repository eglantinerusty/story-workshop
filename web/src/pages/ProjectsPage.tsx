import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { Project } from '../lib/types';
import { useAuth, useTheme } from '../App';
import { Icon } from '../components/Icon';
import { PromptModal, useToast } from '../components/ui';
import { formatDate } from '../lib/util';

export function ProjectsPage() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [creating, setCreating] = useState(false);
  const { user, logout, desktop } = useAuth();
  const [theme, toggleTheme] = useTheme();
  const toast = useToast();
  const nav = useNavigate();

  useEffect(() => {
    api.get<Project[]>('/projects').then(setProjects).catch((e) => toast(e.message, 'error'));
  }, [toast]);

  // В настольной версии перед первым проектом выбираем папку для данных; отказ — остаёмся на главном экране
  const createProject = async () => {
    const sw = window.storyworkshop;
    if (sw && !(await sw.isDataFolderSet())) {
      const r = await sw.chooseDataFolder();
      if (!r?.ok) return;
    }
    setCreating(true);
  };

  return (
    <div className="page-plain">
      <header className="topbar">
        <span className="brand">Сюжетная мастерская</span>
        <span className="spacer" />
        {!desktop && <span className="muted">{user.name}</span>}
        <button className="icon-btn" title="Сменить тему" onClick={toggleTheme}><Icon name={theme === 'light' ? 'moon' : 'sun'} /></button>
        {!desktop && <button className="icon-btn" title="Выйти" onClick={logout}><Icon name="logout" /></button>}
      </header>
      <main className="projects">
        <div className="projects-head">
          <h1>Проекты</h1>
          <button className="btn btn-primary" onClick={createProject}><Icon name="plus" /> Новый проект</button>
        </div>
        {projects === null ? <p className="muted">Загрузка…</p> : projects.length === 0 ? (
          <div className="empty">
            <p>Пока нет ни одного проекта.</p>
            <button className="btn btn-primary" onClick={createProject}>Создать первый проект</button>
          </div>
        ) : (
          <div className="project-grid">
            {projects.map((p) => (
              <Link key={p.id} to={`/p/${p.id}`} className="project-card">
                <Icon name="book" size={22} />
                <span className="project-card-name">{p.name}</span>
                <span className="muted small">создан {formatDate(p.createdAt)}</span>
              </Link>
            ))}
          </div>
        )}
      </main>
      {creating && (
        <PromptModal title="Новый проект" label="Название" ok="Создать" onClose={() => setCreating(false)}
          onSubmit={async (name) => {
            const p = await api.post<Project>('/projects', { name });
            nav(`/p/${p.id}`);
          }} />
      )}
    </div>
  );
}

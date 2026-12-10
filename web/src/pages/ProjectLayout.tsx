import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import type { Board, Diagram, Project, Template, Timeline, TreeNode } from '../lib/types';
import { uploadImage } from '../lib/media';
import { EditorEnvCtx, type EditorEnv } from '../components/EditorEnv';
import { useAuth, useTheme } from '../App';
import { Icon } from '../components/Icon';
import { SideList } from '../components/SideList';
import { Tree } from '../components/Tree';
import { Menu, PromptModal, useConfirm, useToast, type MenuItem } from '../components/ui';
import { byOrder, everyWhileVisible, onReturnToTab, shifted } from '../lib/util';

type ProjectState = {
  project: Project;
  setProject: (p: Project) => void;
  nodes: TreeNode[];
  reloadTree: () => Promise<void>;
  timelines: Timeline[];
  reloadTimelines: () => Promise<void>;
  diagrams: Diagram[];
  reloadDiagrams: () => Promise<void>;
  boards: Board[];
  reloadBoards: () => Promise<void>;
  templates: Template[];
  reloadTemplates: () => Promise<void>;
  /** Путь к узлу по названиям папок: «Персонажи / Главные» */
  pathOf: (id: string | null) => string;
  /** Новые чужие комментарии и открытые обсуждения по id записи/события */
  comments: { unread: Record<string, number>; open: Record<string, number> };
  reloadComments: () => Promise<void>;
};
const ProjectCtx = createContext<ProjectState>(null!);
export const useProject = () => useContext(ProjectCtx);

export function ProjectLayout() {
  const { pid } = useParams();
  const [project, setProject] = useState<Project | null>(null);
  const [nodes, setNodes] = useState<TreeNode[]>([]);
  const [timelines, setTimelines] = useState<Timeline[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [diagrams, setDiagrams] = useState<Diagram[]>([]);
  const reloadDiagrams = useCallback(async () => {
    setDiagrams((await api.get<Diagram[]>(`/projects/${pid}/diagrams`)).sort(byOrder));
  }, [pid]);
  const [boards, setBoards] = useState<Board[]>([]);
  const reloadBoards = useCallback(async () => {
    setBoards((await api.get<Board[]>(`/projects/${pid}/boards`)).sort(byOrder));
  }, [pid]);
  const [error, setError] = useState('');
  const toast = useToast();
  const nav = useNavigate();

  const reloadTree = useCallback(async () => {
    setNodes(await api.get<TreeNode[]>(`/projects/${pid}/tree`));
  }, [pid]);
  const reloadTimelines = useCallback(async () => {
    setTimelines((await api.get<Timeline[]>(`/projects/${pid}/timelines`)).sort(byOrder));
  }, [pid]);
  const reloadTemplates = useCallback(async () => {
    setTemplates(await api.get<Template[]>(`/projects/${pid}/templates`));
  }, [pid]);
  const [comments, setComments] = useState<ProjectState['comments']>({ unread: {}, open: {} });
  const reloadComments = useCallback(async () => {
    setComments(await api.get<ProjectState['comments']>(`/projects/${pid}/unread`));
  }, [pid]);
  useEffect(() => {
    reloadComments().catch(() => {});
    // новые комментарии — раз в 2 минуты и только пока вкладка открыта перед глазами
    return everyWhileVisible(() => reloadComments().catch(() => {}), 120_000);
  }, [reloadComments]);

  useEffect(() => {
    setProject(null);
    api.get<Project>(`/projects/${pid}`).then(setProject).catch((e) => setError(e.message));
    reloadTree().catch((e) => toast(e.message, 'error'));
    reloadTimelines().catch((e) => toast(e.message, 'error'));
    reloadTemplates().catch((e) => toast(e.message, 'error'));
    reloadDiagrams().catch((e) => toast(e.message, 'error'));
    reloadBoards().catch((e) => toast(e.message, 'error'));
  }, [pid, reloadTree, reloadTimelines, reloadTemplates, reloadDiagrams, reloadBoards, toast]);

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const pathOf = useCallback((id: string | null) => {
    const segs: string[] = [];
    let cur = id ? byId.get(id) : undefined;
    while (cur) { segs.unshift(cur.name); cur = cur.parentId ? byId.get(cur.parentId) : undefined; }
    return segs.join(' / ');
  }, [byId]);

  const editorEnv = useMemo<EditorEnv>(() => ({
    projectId: pid!,
    notes: nodes.filter((n) => n.kind === 'note').map((n) => ({ id: n.id, name: n.name, path: pathOf(n.parentId) })),
    openNote: (id) => {
      if (byId.has(id)) nav(`/p/${pid}/n/${id}`);
      else toast('Эта запись удалена или в корзине', 'error');
    },
    upload: (file) => uploadImage(pid!, file),
    notify: toast,
  }), [pid, nodes, pathOf, byId, nav, toast]);

  // Обновляем дерево при возвращении на вкладку — чтобы видеть изменения соавтора
  useEffect(() => {
    return onReturnToTab(() => { reloadTree().catch(() => {}); reloadTimelines().catch(() => {}); reloadDiagrams().catch(() => {}); reloadBoards().catch(() => {}); reloadComments().catch(() => {}); });
  }, [reloadTree, reloadTimelines, reloadDiagrams, reloadBoards, reloadComments]);

  if (error) return <div className="center-screen"><p>{error}</p><Link to="/">К проектам</Link></div>;
  if (!project) return <div className="center-screen muted">Загрузка…</div>;

  return (
    <ProjectCtx.Provider value={{ project, setProject, nodes, reloadTree, timelines, reloadTimelines, diagrams, reloadDiagrams, boards, reloadBoards, templates, reloadTemplates, pathOf, comments, reloadComments }}>
      <EditorEnvCtx.Provider value={editorEnv}>
        <Shell />
      </EditorEnvCtx.Provider>
    </ProjectCtx.Provider>
  );
}

/** Каркас: на широком экране меню слева всегда, на телефоне — выдвижное по кнопке ☰ */
function Shell() {
  const { project } = useProject();
  const [navOpen, setNavOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => { setNavOpen(false); }, [loc.pathname, loc.search]);
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);
  return (
    <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
      <Sidebar />
      <div className="nav-backdrop" onClick={() => setNavOpen(false)} />
      <main className="main">
        <div className="mobile-bar">
          <button className="icon-btn" aria-label="Меню" onClick={() => setNavOpen(true)}><Icon name="menu" /></button>
          <Link to={`/p/${project.id}`} className="mobile-bar-title truncate">{project.name}</Link>
        </div>
        <Outlet />
      </main>
    </div>
  );
}

function SearchBox() {
  const { project } = useProject();
  const nav = useNavigate();
  const loc = useLocation();
  const inputRef = useRef<HTMLInputElement>(null);
  const onSearchPage = loc.pathname.endsWith('/search');
  const [q, setQ] = useState(() => (onSearchPage ? new URLSearchParams(loc.search).get('q') ?? '' : ''));

  useEffect(() => {
    if (!onSearchPage) setQ('');
  }, [onSearchPage]);

  // Ctrl+K — к поиску
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') { e.preventDefault(); inputRef.current?.focus(); inputRef.current?.select(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <form className="side-search" onSubmit={(e) => {
      e.preventDefault();
      const params = new URLSearchParams(onSearchPage ? loc.search : '');
      params.set('q', q.trim());
      nav(`/p/${project.id}/search?${params}`);
    }}>
      <Icon name="search" size={15} />
      <input ref={inputRef} type="search" placeholder="Поиск (Ctrl+K)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск по проекту" />
    </form>
  );
}

function Sidebar() {
  const { project, timelines, reloadTimelines, diagrams, reloadDiagrams, boards, reloadBoards } = useProject();
  const { user, logout, desktop } = useAuth();
  const [theme, toggleTheme] = useTheme();
  const [newTl, setNewTl] = useState(false);
  const [renameTl, setRenameTl] = useState<Timeline | null>(null);
  const [newDg, setNewDg] = useState(false);
  const [renameDg, setRenameDg] = useState<Diagram | null>(null);
  const [newBd, setNewBd] = useState(false);
  const [renameBd, setRenameBd] = useState<Board | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const nav = useNavigate();
  const { tid, did, bid } = useParams();

  const reloadOf = (kind: 'timelines' | 'diagrams' | 'boards') =>
    kind === 'timelines' ? reloadTimelines : kind === 'diagrams' ? reloadDiagrams : reloadBoards;
  const itemsOf = (kind: 'timelines' | 'diagrams' | 'boards') =>
    (kind === 'timelines' ? timelines : kind === 'diagrams' ? diagrams : boards).map((x) => x.id);

  const saveOrder = async (kind: 'timelines' | 'diagrams' | 'boards', ids: string[]) => {
    try {
      await api.post(`/projects/${project.id}/order`, { kind, ids });
      await reloadOf(kind)();
    } catch (err) { toast((err as Error).message, 'error'); }
  };
  // «Выше»/«Ниже» — замена перетаскиванию на телефоне
  const shiftItems = (kind: 'timelines' | 'diagrams' | 'boards', id: string): MenuItem[] => {
    const ids = itemsOf(kind);
    const up = shifted(ids, id, -1), down = shifted(ids, id, 1);
    return [
      ...(up ? [{ label: 'Выше', onClick: () => { saveOrder(kind, up); } }] : []),
      ...(down ? [{ label: 'Ниже', onClick: () => { saveOrder(kind, down); } }] : []),
    ];
  };

  const bdMenu = (e: React.MouseEvent, b: Board) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX, y: e.clientY, items: [
        { label: 'Переименовать', onClick: () => setRenameBd(b) },
        ...shiftItems('boards', b.id),
        'sep',
        {
          label: 'Удалить пазл', danger: true, onClick: async () => {
            if (!(await confirm({ title: 'Удалить пазл?', text: <p>«{b.name}» будет удалён со всеми событиями и связями. Таймлайны и записи останутся. Снимок сохранится в корзине — пазл можно будет восстановить.</p>, ok: 'Удалить', danger: true }))) return;
            try {
              await api.del(`/boards/${b.id}`);
              await reloadBoards();
              if (bid === b.id) nav(`/p/${project.id}`);
            } catch (err) { toast((err as Error).message, 'error'); }
          },
        },
      ],
    });
  };

  const dgMenu = (e: React.MouseEvent, d: Diagram) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX, y: e.clientY, items: [
        { label: 'Переименовать', onClick: () => setRenameDg(d) },
        ...shiftItems('diagrams', d.id),
        'sep',
        {
          label: 'Удалить схему', danger: true, onClick: async () => {
            if (!(await confirm({ title: 'Удалить схему?', text: <p>«{d.name}» будет удалена со всеми карточками и связями. Сами записи останутся. Снимок сохранится в корзине — схему можно будет восстановить.</p>, ok: 'Удалить', danger: true }))) return;
            try {
              await api.del(`/diagrams/${d.id}`);
              await reloadDiagrams();
              if (did === d.id) nav(`/p/${project.id}`);
            } catch (err) { toast((err as Error).message, 'error'); }
          },
        },
      ],
    });
  };

  const tlMenu = (e: React.MouseEvent, t: Timeline) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX, y: e.clientY, items: [
        { label: 'Переименовать', onClick: () => setRenameTl(t) },
        ...shiftItems('timelines', t.id),
        'sep',
        {
          label: 'Удалить таймлайн', danger: true, onClick: async () => {
            if (!(await confirm({ title: 'Удалить таймлайн?', text: <p>«{t.name}» и все его события будут удалены. Снимок сохранится в корзине — таймлайн можно будет восстановить.</p>, ok: 'Удалить', danger: true }))) return;
            try {
              await api.del(`/timelines/${t.id}`);
              await reloadTimelines();
              if (tid === t.id) nav(`/p/${project.id}`);
            } catch (err) { toast((err as Error).message, 'error'); }
          },
        },
      ],
    });
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <Link to="/" className="icon-btn" title="Все проекты"><Icon name="back" /></Link>
        <NavLink to={`/p/${project.id}`} end className="sidebar-project" title={project.name}>{project.name}</NavLink>
      </div>

      <SearchBox />

      <div className="sidebar-scroll">
        <Tree />

        <div className="side-section">
          <div className="side-section-head">
            <span>Таймлайны</span>
            <button className="icon-btn sm" title="Новый таймлайн" onClick={() => setNewTl(true)}><Icon name="plus" size={14} /></button>
          </div>
          {timelines.length === 0 && <p className="muted small side-empty">Пока нет таймлайнов</p>}
          <SideList items={timelines} icon="timeline" href={(t) => `/p/${project.id}/t/${t.id}`} onMenu={tlMenu} onOrder={(ids) => saveOrder('timelines', ids)} />
        </div>

        <div className="side-section">
          <div className="side-section-head">
            <span>Схемы отношений</span>
            <button className="icon-btn sm" title="Новая схема" onClick={() => setNewDg(true)}><Icon name="plus" size={14} /></button>
          </div>
          {diagrams.length === 0 && <p className="muted small side-empty">Пока нет схем</p>}
          <SideList items={diagrams} icon="diagram" href={(d) => `/p/${project.id}/d/${d.id}`} onMenu={dgMenu} onOrder={(ids) => saveOrder('diagrams', ids)} />
        </div>

        <div className="side-section">
          <div className="side-section-head">
            <span>Пазлы</span>
            <button className="icon-btn sm" title="Новый пазл" onClick={() => setNewBd(true)}><Icon name="plus" size={14} /></button>
          </div>
          {boards.length === 0 && <p className="muted small side-empty">Пока нет пазлов</p>}
          <SideList items={boards} icon="puzzle" href={(b) => `/p/${project.id}/b/${b.id}`} onMenu={bdMenu} onOrder={(ids) => saveOrder('boards', ids)} />
        </div>
      </div>

      <div className="sidebar-foot">
        <NavLink to={`/p/${project.id}/trash`} className="side-link"><Icon name="trash" size={15} /> Корзина</NavLink>
        <NavLink to={`/p/${project.id}/settings`} className="side-link"><Icon name="settings" size={15} /> Настройки, календарь, шаблоны</NavLink>
        <div className="side-user">
          {!desktop && <span className="truncate">{user.name}</span>}
          <button className="icon-btn sm" title="Сменить тему" onClick={toggleTheme}><Icon name={theme === 'light' ? 'moon' : 'sun'} size={15} /></button>
          {!desktop && <button className="icon-btn sm" title="Выйти" onClick={logout}><Icon name="logout" size={15} /></button>}
        </div>
      </div>

      {menu && <Menu anchor={menu} items={menu.items} onClose={() => setMenu(null)} />}
      {newTl && (
        <PromptModal title="Новый таймлайн" label="Название" ok="Создать" onClose={() => setNewTl(false)}
          onSubmit={async (name) => {
            const t = await api.post<Timeline>(`/projects/${project.id}/timelines`, { name });
            await reloadTimelines();
            nav(`/p/${project.id}/t/${t.id}`);
          }} />
      )}
      {newDg && (
        <PromptModal title="Новая схема отношений" label="Название" ok="Создать" onClose={() => setNewDg(false)}
          onSubmit={async (name) => {
            const d = await api.post<Diagram>(`/projects/${project.id}/diagrams`, { name });
            await reloadDiagrams();
            nav(`/p/${project.id}/d/${d.id}`);
          }} />
      )}
      {renameDg && (
        <PromptModal title="Переименовать схему" label="Название" initial={renameDg.name} onClose={() => setRenameDg(null)}
          onSubmit={async (name) => { await api.patch(`/diagrams/${renameDg.id}`, { name }); await reloadDiagrams(); }} />
      )}
      {newBd && (
        <PromptModal title="Новый пазл" label="Название" ok="Создать" onClose={() => setNewBd(false)}
          onSubmit={async (name) => {
            const b = await api.post<Board>(`/projects/${project.id}/boards`, { name });
            await reloadBoards();
            nav(`/p/${project.id}/b/${b.id}`);
          }} />
      )}
      {renameBd && (
        <PromptModal title="Переименовать пазл" label="Название" initial={renameBd.name} onClose={() => setRenameBd(null)}
          onSubmit={async (name) => { await api.patch(`/boards/${renameBd.id}`, { name }); await reloadBoards(); }} />
      )}
      {renameTl && (
        <PromptModal title="Переименовать таймлайн" label="Название" initial={renameTl.name} onClose={() => setRenameTl(null)}
          onSubmit={async (name) => { await api.patch(`/timelines/${renameTl.id}`, { name }); await reloadTimelines(); }} />
      )}
    </aside>
  );
}

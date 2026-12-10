import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { formatRange } from '../lib/calendar';
import { type Arrow, type BCard, type BEdge, type Board, type BoardData, type BoardLegendItem, type ProjectEvent, type TreeNode } from '../lib/types';
import { loadLocal, onReturnToTab, saveLocal } from '../lib/util';
import { useUserName } from '../App';
import { useProject } from '../pages/ProjectLayout';
import { Icon } from '../components/Icon';
import { Modal, useConfirm, useToast } from '../components/ui';
import { NotePicker } from '../components/NotePicker';
import { EVENT_COLORS } from '../timeline/EventPanel';

const W = 190;
const H = 72;
const DEFAULT_EDGE = '#9a8f7c';
const MIN_K = 0.15;
const MAX_K = 2.5;

type View = { x: number; y: number; k: number };
type Pt = { x: number; y: number };
type Gesture =
  | { mode: 'pan'; sx: number; sy: number; view0: View; moved: boolean }
  | { mode: 'card'; id: string; sx: number; sy: number; x0: number; y0: number; moved: boolean }
  | { mode: 'link'; from: string; moved: boolean }
  | { mode: 'bend'; id: string; sx: number; sy: number; bend0: number | null; moved: boolean }
  | { mode: 'edge'; id: string };
type Selection = { kind: 'card' | 'edge'; id: string; fresh?: boolean } | null;

export function BoardPage() {
  const { bid } = useParams();
  const [data, setData] = useState<BoardData | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setData(await api.get<BoardData>(`/boards/${bid}`)); } catch (e) { setError((e as Error).message); }
  }, [bid]);

  useEffect(() => { setData(null); setError(''); load(); }, [load]);

  if (error) return <div className="page-pad"><p>{error}</p></div>;
  if (!data) return <div className="page-pad muted">Загрузка…</div>;
  return <BoardView key={bid} data={data} setData={setData} reload={load} />;
}

/** Точка на границе карточки по направлению к цели */
function clip(c: Pt, toward: Pt): Pt {
  const dx = toward.x - c.x, dy = toward.y - c.y;
  if (!dx && !dy) return c;
  const s = Math.min((W / 2 + 4) / Math.abs(dx || 1e-9), (H / 2 + 4) / Math.abs(dy || 1e-9));
  return { x: c.x + dx * Math.min(s, 1), y: c.y + dy * Math.min(s, 1) };
}
const center = (c: BCard): Pt => ({ x: c.x + W / 2, y: c.y + H / 2 });

/** Середина прямой между карточками и нормаль к ней (направление «вбок» для изгиба) */
function axis(a: BCard, b: BCard) {
  const ca = center(a), cb = center(b);
  const dx = cb.x - ca.x, dy = cb.y - ca.y;
  const len = Math.hypot(dx, dy) || 1;
  return { ca, cb, mid: { x: (ca.x + cb.x) / 2, y: (ca.y + cb.y) / 2 }, n: { x: -dy / len, y: dx / len } };
}

/** Геометрия связи. offset — на сколько середина дуги отходит от прямой (0 — прямая) */
function edgePath(a: BCard, b: BCard, offset: number) {
  const { ca, cb, mid, n } = axis(a, b);
  const ctrl = { x: mid.x + n.x * offset * 2, y: mid.y + n.y * offset * 2 };
  const curved = Math.abs(offset) > 0.5;
  const p1 = clip(ca, curved ? ctrl : cb);
  const p2 = clip(cb, curved ? ctrl : ca);
  const label = curved ? { x: (p1.x + 2 * ctrl.x + p2.x) / 4, y: (p1.y + 2 * ctrl.y + p2.y) / 4 } : { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  return { d: curved ? `M${p1.x},${p1.y} Q${ctrl.x},${ctrl.y} ${p2.x},${p2.y}` : `M${p1.x},${p1.y} L${p2.x},${p2.y}`, label };
}

function BoardView({ data, setData, reload }: { data: BoardData; setData: React.Dispatch<React.SetStateAction<BoardData | null>>; reload: () => Promise<void> }) {
  const { project, timelines } = useProject();
  const toast = useToast();
  const confirm = useConfirm();
  const nav = useNavigate();
  const boxRef = useRef<HTMLDivElement>(null);
  const viewKey = `sw-bdview-${data.board.id}`;
  const hadView = useRef(loadLocal<View | null>(viewKey, null) !== null);
  const [view, setView] = useState<View>(() => loadLocal<View | null>(viewKey, null) ?? { x: 40, y: 40, k: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [sel, setSel] = useState<Selection>(null);
  const [linkTo, setLinkTo] = useState<Pt | null>(null);
  const [addAt, setAddAt] = useState<Pt | null>(null);
  const [addTab, setAddTab] = useState<'new' | 'timeline'>('new');
  const [legendEdit, setLegendEdit] = useState(false);
  const [focus, setFocus] = useState<Focus>(null);
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, Pt>());
  const pinch = useRef<{ dist: number; k: number; world: Pt } | null>(null);

  const { cards, edges } = data;
  const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

  useEffect(() => { saveLocal(viewKey, view); }, [view, viewKey]);

  useLayoutEffect(() => {
    const el = boxRef.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const toWorld = useCallback((clientX: number, clientY: number, v = view): Pt => {
    const r = boxRef.current!.getBoundingClientRect();
    return { x: (clientX - r.left - v.x) / v.k, y: (clientY - r.top - v.y) / v.k };
  }, [view]);

  // ---- Вписать всё в экран ----
  const fit = useCallback(() => {
    if (!cards.length || !size.w) { setView({ x: size.w / 2 - W / 2, y: size.h / 2 - H / 2, k: 1 }); return; }
    const minX = Math.min(...cards.map((c) => c.x)), maxX = Math.max(...cards.map((c) => c.x + W));
    const minY = Math.min(...cards.map((c) => c.y)), maxY = Math.max(...cards.map((c) => c.y + H));
    const pad = 40;
    const k = Math.max(MIN_K, Math.min(1.2, (size.w - pad * 2) / (maxX - minX), (size.h - pad * 2) / (maxY - minY)));
    setView({ k, x: (size.w - (maxX - minX) * k) / 2 - minX * k, y: (size.h - (maxY - minY) * k) / 2 - minY * k });
  }, [cards, size]);

  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || !size.w) return;
    fitted.current = true;
    const visible = cards.some((c) => {
      const sx = c.x * view.k + view.x, sy = c.y * view.k + view.y;
      return sx + W * view.k > 0 && sx < size.w && sy + H * view.k > 0 && sy < size.h;
    });
    if (!hadView.current || (cards.length && !visible)) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, fit]);

  const zoomAt = useCallback((factor: number, sx: number, sy: number) => {
    setView((v) => {
      const k = Math.min(MAX_K, Math.max(MIN_K, v.k * factor));
      const wx = (sx - v.x) / v.k, wy = (sy - v.y) / v.k;
      return { k, x: sx - wx * k, y: sy - wy * k };
    });
  }, []);

  useEffect(() => {
    const el = boxRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= 40 || e.deltaMode !== 0) {
        zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // Изменения соавтора — при возвращении на вкладку
  useEffect(() => {
    return onReturnToTab(() => { if (!gesture.current) reload().catch(() => {}); });
  }, [reload]);

  // ---- Запись изменений ----
  const putCard = (c: BCard) => setData((d) => d && { ...d, cards: d.cards.map((x) => (x.id === c.id ? c : x)) });
  const putEdge = (e: BEdge) => setData((d) => d && { ...d, edges: d.edges.map((x) => (x.id === e.id ? e : x)) });
  const fail = (e: unknown) => { toast((e as Error).message, 'error'); reload().catch(() => {}); };

  const patchCard = async (id: string, body: Partial<BCard> & { eventId?: string | null }) => {
    try { putCard(await api.patch<BCard>(`/board-cards/${id}`, body)); } catch (e) { fail(e); }
  };
  const patchEdge = async (id: string, body: Partial<BEdge> & { reverse?: boolean }) => {
    try { putEdge(await api.patch<BEdge>(`/board-edges/${id}`, body)); } catch (e) { fail(e); }
  };

  /** Свободное место рядом с точкой — чтобы новые карточки не ложились друг на друга */
  const freeSpot = (p: Pt, taken: BCard[] = cards): Pt => {
    let x = Math.round(p.x - W / 2), y = Math.round(p.y - H / 2);
    for (let i = 0; i < 40 && taken.some((c) => Math.abs(c.x - x) < W * 0.8 && Math.abs(c.y - y) < H * 1.1); i++) { x += 24; y += H + 16; }
    return { x, y };
  };

  type NewCard = { title: string; description?: string; color?: string | null; eventId?: string };
  const addCard = async (body: NewCard, at: Pt) => {
    try {
      const c = await api.post<BCard>(`/boards/${data.board.id}/cards`, { ...body, ...freeSpot(at) });
      setData((d) => d && { ...d, cards: [...d.cards, c] });
      setSel({ kind: 'card', id: c.id });
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const addEdge = async (from: string, to: string) => {
    if (from === to) return;
    try {
      const e = await api.post<BEdge>(`/boards/${data.board.id}/edges`, { from, to });
      setData((d) => d && { ...d, edges: [...d.edges, e] });
      setSel({ kind: 'edge', id: e.id, fresh: true });
    } catch (err) { toast((err as Error).message, 'error'); }
  };

  const removeCard = async (c: BCard) => {
    const n = edges.filter((e) => e.from === c.id || e.to === c.id).length;
    if (n && !(await confirm({ title: 'Убрать событие с пазла?', ok: 'Убрать', danger: true,
      text: <p>Вместе с ним удалятся его связи ({n}). Само событие останется на таймлайне, записи — в «Материалах».</p> }))) return;
    try {
      await api.del(`/board-cards/${c.id}`);
      setData((d) => d && { ...d, cards: d.cards.filter((x) => x.id !== c.id), edges: d.edges.filter((e) => e.from !== c.id && e.to !== c.id) });
      setSel(null);
    } catch (e) { fail(e); }
  };

  const removeEdge = async (e: BEdge) => {
    try {
      await api.del(`/board-edges/${e.id}`);
      setData((d) => d && { ...d, edges: d.edges.filter((x) => x.id !== e.id) });
      setSel(null);
    } catch (err) { fail(err); }
  };

  /** Выстроить события с датами в хронологическом порядке слева направо */
  const alignByDate = async () => {
    const dated = cards.filter((c) => c.event);
    if (dated.length < 2) { toast('Нужны хотя бы два события с датами — привяжите их с таймлайнов', 'error'); return; }
    if (!(await confirm({ title: 'Выровнять по датам?', ok: 'Выстроить',
      text: <p>{dated.length} событий с датами выстроятся в хронологическом порядке слева направо. События без дат останутся на местах.</p> }))) return;
    const sorted = [...dated].sort((a, b) => a.event!.start - b.event!.start || a.title.localeCompare(b.title, 'ru'));
    const y = Math.round(Math.min(...dated.map((c) => c.y)));
    const left = Math.round(Math.min(...cards.map((c) => c.x)));
    const positions = sorted.map((c, i) => ({ id: c.id, x: left + i * (W + 34), y }));
    try {
      await api.post(`/boards/${data.board.id}/positions`, { positions });
      setData((d) => d && { ...d, cards: d.cards.map((c) => { const p = positions.find((q) => q.id === c.id); return p ? { ...c, x: p.x, y: p.y } : c; }) });
    } catch (e) { fail(e); }
  };

  // ---- Указатель ----
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const t = e.target as HTMLElement;
    if (t.closest('.dg-ui')) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    boxRef.current!.setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      const g = gesture.current;
      if (g?.mode === 'card') putCard({ ...cardById.get(g.id)!, x: g.x0, y: g.y0 });
      gesture.current = null;
      setLinkTo(null);
      const [a, b] = [...pointers.current.values()];
      const r = boxRef.current!.getBoundingClientRect();
      const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
      pinch.current = { dist: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), k: view.k, world: { x: (mid.x - view.x) / view.k, y: (mid.y - view.y) / view.k } };
      return;
    }
    if (pointers.current.size > 2) return;
    const handle = t.closest<HTMLElement>('[data-handle]');
    const cardEl = t.closest<HTMLElement>('[data-card]');
    const edgeEl = t.closest<HTMLElement>('[data-edge]');
    const bendEl = t.closest<HTMLElement>('[data-bend]');
    if (bendEl) {
      const ed = edges.find((x) => x.id === bendEl.dataset.bend);
      if (ed) gesture.current = { mode: 'bend', id: ed.id, sx: e.clientX, sy: e.clientY, bend0: ed.bend, moved: false };
    } else if (handle) {
      gesture.current = { mode: 'link', from: handle.dataset.handle!, moved: false };
      setLinkTo(toWorld(e.clientX, e.clientY));
    } else if (cardEl) {
      const c = cardById.get(cardEl.dataset.card!)!;
      gesture.current = { mode: 'card', id: c.id, sx: e.clientX, sy: e.clientY, x0: c.x, y0: c.y, moved: false };
    } else if (edgeEl) {
      gesture.current = { mode: 'edge', id: edgeEl.dataset.edge! };
    } else {
      gesture.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, view0: view, moved: false };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pinch.current;
    if (p && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const r = boxRef.current!.getBoundingClientRect();
      const mid = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
      const k = Math.min(MAX_K, Math.max(MIN_K, p.k * Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) / p.dist));
      setView({ k, x: mid.x - p.world.x * k, y: mid.y - p.world.y * k });
      return;
    }
    const g = gesture.current;
    if (!g) return;
    if (g.mode === 'pan') {
      const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
      if (!g.moved && Math.hypot(dx, dy) < 4) return;
      g.moved = true;
      setView({ ...g.view0, x: g.view0.x + dx, y: g.view0.y + dy });
    } else if (g.mode === 'card') {
      const dx = (e.clientX - g.sx) / view.k, dy = (e.clientY - g.sy) / view.k;
      if (!g.moved && Math.hypot(dx * view.k, dy * view.k) < 4) return;
      g.moved = true;
      const c = cardById.get(g.id);
      if (c) putCard({ ...c, x: Math.round(g.x0 + dx), y: Math.round(g.y0 + dy) });
    } else if (g.mode === 'link') {
      g.moved = true;
      setLinkTo(toWorld(e.clientX, e.clientY));
    } else if (g.mode === 'bend') {
      if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) < 4) return;
      g.moved = true;
      const ed = edges.find((x) => x.id === g.id);
      const a = ed && cardById.get(ed.from), b = ed && cardById.get(ed.to);
      if (!ed || !a || !b) return;
      const { mid, n } = axis(a, b);
      const p = toWorld(e.clientX, e.clientY);
      let bend = Math.round((p.x - mid.x) * n.x + (p.y - mid.y) * n.y);
      if (Math.abs(bend) < 10) bend = 0;
      putEdge({ ...ed, bend });
    }
  };

  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    pointers.current.delete(e.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      gesture.current = null;
      return;
    }
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    if (g.mode === 'pan') {
      if (!g.moved && !cancelled) setSel(null);
    } else if (g.mode === 'card') {
      const c = cardById.get(g.id);
      if (!c) return;
      if (cancelled) { putCard({ ...c, x: g.x0, y: g.y0 }); return; }
      if (g.moved) patchCard(c.id, { x: c.x, y: c.y });
      else setSel({ kind: 'card', id: c.id });
    } else if (g.mode === 'edge') {
      if (!cancelled) setSel({ kind: 'edge', id: g.id });
    } else if (g.mode === 'bend') {
      const ed = edges.find((x) => x.id === g.id);
      if (!ed) return;
      if (cancelled) { putEdge({ ...ed, bend: g.bend0 }); return; }
      if (g.moved) patchEdge(ed.id, { bend: ed.bend });
      setSel({ kind: 'edge', id: ed.id });
    } else if (g.mode === 'link') {
      setLinkTo(null);
      if (cancelled) return;
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-card]');
      if (target && target.dataset.card !== g.from) addEdge(g.from, target.dataset.card!);
      else if (!g.moved) setSel({ kind: 'card', id: g.from });
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-card], [data-edge], .dg-ui')) return;
    setAddTab('new');
    setAddAt(toWorld(e.clientX, e.clientY));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement).closest('input, textarea')) setSel(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- Отрисовка ----
  const edgeGeom = useMemo(() => {
    const groups = new Map<string, BEdge[]>();
    for (const e of edges) {
      const key = [e.from, e.to].sort().join('|');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(e);
    }
    const out = new Map<string, { d: string; label: Pt }>();
    for (const [key, list] of groups) {
      const [k1] = key.split('|');
      list.forEach((e, i) => {
        const a = cardById.get(e.from), b = cardById.get(e.to);
        if (!a || !b) return;
        let off = (i - (list.length - 1) / 2) * 34;
        if (e.from !== k1) off = -off;
        out.set(e.id, edgePath(a, b, e.bend ?? off));
      });
    }
    return out;
  }, [edges, cardById]);

  const colors = [...new Set([DEFAULT_EDGE, ...EVENT_COLORS, ...edges.map((e) => e.color ?? DEFAULT_EDGE)])];
  const markerId = (c: string) => `bd-arrow-${c.slice(1)}`;
  const selCard = sel?.kind === 'card' ? cardById.get(sel.id) ?? null : null;
  const selEdge = sel?.kind === 'edge' ? edges.find((e) => e.id === sel.id) ?? null : null;
  const linkFrom = gesture.current?.mode === 'link' ? cardById.get(gesture.current.from) : undefined;
  const cal = project.calendar;
  const legend = data.board.legend ?? [];
  const same = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const uniq = (xs: (string | null)[]) => [...new Set(xs.filter(Boolean).map((c) => c!.toLowerCase()))];
  const usedColors = { card: uniq(cards.map((c) => c.color)), edge: uniq(edges.map((e) => e.color)) };
  const lit = useMemo(() => {
    if (!focus) return null;
    const litCards = new Set<string>(), litEdges = new Set<string>();
    if (focus.kind === 'card') {
      for (const c of cards) if (same(c.color, focus.key)) litCards.add(c.id);
      for (const e of edges) if (litCards.has(e.from) && litCards.has(e.to)) litEdges.add(e.id);
    } else {
      for (const e of edges) if (same(e.color, focus.key)) { litEdges.add(e.id); litCards.add(e.from); litCards.add(e.to); }
    }
    return { litCards, litEdges };
  }, [focus, cards, edges]);
  const dimCard = (id: string) => (lit && !lit.litCards.has(id) ? ' dimmed' : '');
  const dimEdge = (id: string) => (lit && !lit.litEdges.has(id) ? ' dimmed' : '');
  const saveLegend = async (l: BoardLegendItem[]) => {
    try {
      const b = await api.patch<Board>(`/boards/${data.board.id}`, { legend: l });
      setData((x) => x && { ...x, board: b });
      if (focus && !l.some((it) => it.kind === focus.kind && same(it.color, focus.key))) setFocus(null);
    } catch (e) { toast((e as Error).message, 'error'); throw e; }
  };
  const centerWorld = () => ({ x: (size.w / 2 - view.x) / view.k, y: (size.h / 2 - view.y) / view.k });
  const hasTimelineEvents = timelines.length > 0;

  return (
    <LegendCtx.Provider value={{ legend, edit: () => setLegendEdit(true) }}>
    <div className={`dg-page ${selCard || selEdge ? 'with-panel' : ''}`}>
      <div className="tl-toolbar">
        <h2 className="truncate">{data.board.name}</h2>
        <span className="spacer" />
        <span className="muted small tl-hint">Двойной щелчок — новое событие · потяните за ● , чтобы провести связь · колесо — масштаб</span>
        <button className="btn btn-sm btn-primary" onClick={() => { setAddTab('new'); setAddAt(centerWorld()); }}><Icon name="plus" size={14} /> Событие</button>
        <button className="btn btn-sm" title="Выстроить события с датами в хронологическом порядке" onClick={alignByDate}><Icon name="history" size={14} /> <span className="hide-narrow">По датам</span></button>
        <button className="icon-btn" title="Уменьшить" onClick={() => zoomAt(0.8, size.w / 2, size.h / 2)}><Icon name="zoomOut" /></button>
        <button className="icon-btn" title="Увеличить" onClick={() => zoomAt(1.25, size.w / 2, size.h / 2)}><Icon name="zoomIn" /></button>
        <button className="btn btn-sm" title="Что означают цвета на пазле" onClick={() => setLegendEdit(true)}><Icon name="tag" size={14} /> Легенда</button>
        <button className="btn btn-sm" title="Показать весь пазл" onClick={fit}><Icon name="fit" size={14} /> <span className="hide-narrow">Весь пазл</span></button>
      </div>

      <div className="dg-body">
        <div className="dg-canvas" ref={boxRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
          onPointerUp={(e) => finish(e, false)} onPointerCancel={(e) => finish(e, true)} onDoubleClick={onDoubleClick}>
          <div className="dg-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
            <svg className="dg-svg" width="1" height="1">
              <defs>
                {colors.map((c) => (
                  <marker key={c} id={markerId(c)} viewBox="0 0 12 10" refX="11" refY="5" markerWidth="11" markerHeight="9"
                    markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                    <path d="M0,0.8 L11.5,5 L0,9.2 L3,5 z" fill={c} />
                  </marker>
                ))}
              </defs>
              {edges.map((e) => {
                const g = edgeGeom.get(e.id);
                if (!g) return null;
                const c = e.color ?? DEFAULT_EDGE;
                const isSel = selEdge?.id === e.id;
                return (
                  <g key={e.id} data-edge={e.id} className={`dg-edge ${isSel ? 'selected' : ''}${dimEdge(e.id)}`}>
                    <path d={g.d} className="dg-edge-hit" />
                    <path d={g.d} className="dg-edge-line" stroke={c} strokeDasharray={e.dashed ? '7 5' : undefined}
                      markerEnd={e.arrow !== 'none' ? `url(#${markerId(c)})` : undefined}
                      markerStart={e.arrow === 'both' ? `url(#${markerId(c)})` : undefined} />
                  </g>
                );
              })}
              {linkFrom && linkTo && (() => {
                const a = center(linkFrom);
                const p = clip(a, linkTo);
                return <path d={`M${p.x},${p.y} L${linkTo.x},${linkTo.y}`} className="dg-edge-line dg-draft" stroke="var(--accent)" />;
              })()}
            </svg>

            {edges.map((e) => {
              const g = edgeGeom.get(e.id);
              if (!g) return null;
              const isSel = selEdge?.id === e.id;
              if (!e.label && !isSel) return null;
              return (
                <div key={e.id} data-edge={e.id} data-bend={e.id} title="Потяните, чтобы изогнуть"
                  className={(e.label ? `dg-edge-label ${isSel ? 'selected' : ''}` : 'dg-bend-dot') + dimEdge(e.id)}
                  style={{ left: g.label.x, top: g.label.y, ['--ec' as string]: e.color ?? DEFAULT_EDGE }}>{e.label}</div>
              );
            })}

            {cards.map((c) => {
              const isSel = selCard?.id === c.id;
              return (
                <div key={c.id} data-card={c.id}
                  className={`dg-card b-card ${isSel ? 'selected' : ''}${dimCard(c.id)}`}
                  style={{ left: c.x, top: c.y, width: W, height: H, ['--cc' as string]: c.color ?? 'var(--border)' }}
                  title={c.title}>
                  <span className="dg-card-text">
                    <span className="dg-card-title">{c.title}</span>
                    {(c.event || c.notes.length > 0) && (
                      <span className="b-meta">
                        {c.event && <span className="b-date" title={`Таймлайн «${c.event.timelineName}»`}>{formatRange(cal, c.event.start, c.event.duration)}</span>}
                        {c.notes.length > 0 && <span className="b-notes" title="Привязанные записи"><Icon name="note" size={11} /> {c.notes.length}</span>}
                      </span>
                    )}
                  </span>
                  <span className="dg-handle" data-handle={c.id} title="Потяните к другому событию, чтобы связать" />
                </div>
              );
            })}
          </div>

          <LegendBox legend={legend} focus={focus} onFocus={setFocus} onEdit={() => setLegendEdit(true)} />
          {cards.length === 0 && (
            <div className="tl-empty muted">
              Пазл пока пустой.<br />Нажмите «+ Событие» или дважды щёлкните по полю,<br />чтобы добавить событие сюжета.
            </div>
          )}
        </div>

        {selCard && (
          <CardPanel key={selCard.id} card={selCard} cards={cards} edges={edges}
            onPatch={(b) => patchCard(selCard.id, b)} onRemove={() => removeCard(selCard)}
            onLink={(to) => addEdge(selCard.id, to)}
            onSelectEdge={(id) => setSel({ kind: 'edge', id })}
            onClose={() => setSel(null)} />
        )}
        {selEdge && (
          <EdgePanel key={selEdge.id} edge={selEdge} from={cardById.get(selEdge.from)} to={cardById.get(selEdge.to)} fresh={!!sel?.fresh}
            onPatch={(b) => patchEdge(selEdge.id, b)} onRemove={() => removeEdge(selEdge)}
            onSelectCard={(id) => setSel({ kind: 'card', id })} onClose={() => setSel(null)} />
        )}
      </div>

      {legendEdit && <LegendModal legend={legend} used={usedColors} onSave={saveLegend} onClose={() => setLegendEdit(false)} />}
      {addAt && (
        <AddCardModal tab={addTab} hasEvents={hasTimelineEvents}
          onClose={() => setAddAt(null)}
          onAdd={async (body) => { const at = addAt; setAddAt(null); await addCard(body, at); }} />
      )}
    </div>
    </LegendCtx.Provider>
  );
}

/** Легенда текущего пазла — нужна выбору цвета в панелях */
const LegendCtx = createContext<{ legend: BoardLegendItem[]; edit: () => void }>({ legend: [], edit: () => {} });
const same = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
type Kind = BoardLegendItem['kind'];
const KIND_TITLES: Record<Kind, string> = { card: 'Цвета событий', edge: 'Цвета связей' };
const KINDS: Kind[] = ['card', 'edge'];
/** Подсветка по легенде; key — цвет */
type Focus = { kind: Kind; key: string } | null;

/** Образец цвета: у событий — квадратик-рамка, у связей — отрезок линии */
const Sample = ({ kind, color }: { kind: Kind; color: string }) =>
  kind === 'card' ? <span className="legend-frame" style={{ borderColor: color }} /> : <span className="legend-line" style={{ background: color }} />;

/** Выбор цвета: сначала цвета из легенды этого вида с названиями, затем готовые и свой цвет */
function Swatches({ kind, value, onChange, autoTitle }: { kind: Kind; value: string | null; onChange: (c: string | null) => void; autoTitle: string }) {
  const { legend: all, edit } = useContext(LegendCtx);
  const legend = all.filter((l) => l.kind === kind);
  const pickTimer = useRef<number>();
  const preset = EVENT_COLORS.filter((c) => !legend.some((l) => same(l.color, c)));
  const custom = value && !legend.some((l) => same(l.color, value)) && !EVENT_COLORS.some((c) => same(c, value)) ? value : null;
  return (
    <>
      {legend.length > 0 && (
        <div className="legend-choice">
          {legend.map((l) => (
            <button key={l.color} className={`legend-chip ${same(value, l.color) ? 'active' : ''}`} onClick={() => onChange(l.color)}>
              <Sample kind={kind} color={l.color} /> {l.label}
            </button>
          ))}
        </div>
      )}
      <div className="swatches">
        <button className={`swatch swatch-auto ${value === null ? 'active' : ''}`} title={autoTitle} onClick={() => onChange(null)}>авто</button>
        {preset.map((c) => (
          <button key={c} className={`swatch ${same(value, c) ? 'active' : ''}`} style={{ background: c }} title={c} onClick={() => onChange(c)} />
        ))}
        {custom && <button className="swatch active" style={{ background: custom }} title={custom} />}
        <label className="swatch swatch-custom" title="Свой цвет">
          <Icon name="plus" size={12} />
          <input type="color" defaultValue={value ?? '#8a5a2b'} onChange={(e) => {
            const v = e.target.value;
            window.clearTimeout(pickTimer.current);
            pickTimer.current = window.setTimeout(() => onChange(v), 400);
          }} />
        </label>
      </div>
      <button className="link-btn small legend-edit-link" onClick={edit}>
        {legend.length ? `Изменить легенду: ${KIND_TITLES[kind].toLowerCase()}` : `Подписать цвета: ${KIND_TITLES[kind].toLowerCase()}…`}
      </button>
    </>
  );
}

/** Табличка в углу пазла: щелчок по пункту — подсветить его на пазле */
function LegendBox({ legend, focus, onFocus, onEdit }: { legend: BoardLegendItem[]; focus: Focus; onFocus: (f: Focus) => void; onEdit: () => void }) {
  const narrow = window.matchMedia('(max-width: 800px)').matches;
  const key = narrow ? 'sw-bd-legend-open-m' : 'sw-bd-legend-open';
  const [open, setOpen] = useState(() => loadLocal<boolean>(key, !narrow));
  useEffect(() => { saveLocal(key, open); }, [open, key]);
  if (!legend.length) return null;
  const focused = focus ? legend.find((l) => l.kind === focus.kind && same(l.color, focus.key)) : undefined;
  if (!open) {
    return (
      <div className="dg-legend dg-legend-mini dg-ui">
        <button className="dg-legend-pill" onClick={() => setOpen(true)} title="Показать легенду">
          <Icon name="chevron" size={11} className="chev" /> Легенда
          <span className="dg-legend-samples">{legend.slice(0, 8).map((l) => <Sample key={l.kind + l.color} kind={l.kind} color={l.color} />)}</span>
        </button>
        {focused && (
          <span className="dg-legend-focus">
            <Sample kind={focused.kind} color={focused.color} /> <span className="truncate">{focused.label}</span>
            <button className="icon-btn sm" title="Снять подсветку" onClick={() => onFocus(null)}><Icon name="close" size={12} /></button>
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="dg-legend dg-ui">
      <div className="dg-legend-head">
        <button className="link-btn" onClick={() => setOpen(false)}><Icon name="chevron" size={11} className="chev open" /> Легенда</button>
        <span className="spacer" />
        {focused && <button className="link-btn small dg-legend-reset" onClick={() => onFocus(null)}>показать всё</button>}
        <button className="icon-btn sm" title="Изменить легенду" onClick={onEdit}><Icon name="settings" size={13} /></button>
      </div>
      {KINDS.map((k) => (
        <div key={k} className="dg-legend-group">
          <div className="dg-legend-kind">{KIND_TITLES[k]}</div>
          <ul>
            {legend.filter((l) => l.kind === k).map((l) => {
              const active = focus?.kind === k && same(focus.key, l.color);
              return (
                <li key={l.color}>
                  <button className={`dg-legend-item ${active ? 'active' : ''}`} title="Подсветить на пазле" onClick={() => onFocus(active ? null : { kind: k, key: l.color })}>
                    <Sample kind={k} color={l.color} /> {l.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Редактор легенды: цвета событий и связей; предлагает то, что уже есть на пазле */
function LegendModal({ legend, used, onSave, onClose }: {
  legend: BoardLegendItem[]; used: Record<Kind, string[]>; onSave: (l: BoardLegendItem[]) => Promise<void>; onClose: () => void;
}) {
  const [rows, setRows] = useState<BoardLegendItem[]>(() => {
    const out = [...legend];
    for (const kind of KINDS) {
      for (const color of used[kind]) if (!legend.some((l) => l.kind === kind && same(l.color, color))) out.push({ color, label: '', kind });
    }
    return out;
  });
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<BoardLegendItem>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const nextColor = (kind: Kind) => EVENT_COLORS.find((c) => !rows.some((r) => r.kind === kind && same(r.color, c))) ?? '#6b6b6b';
  const dup = (i: number) => rows.some((r, j) => j < i && r.kind === rows[i].kind && same(r.color, rows[i].color));
  const save = async () => {
    setBusy(true);
    try { await onSave(rows.filter((r) => r.label.trim()).map((r) => ({ ...r, label: r.label.trim() }))); onClose(); } finally { setBusy(false); }
  };
  const hints: Record<Kind, string> = {
    card: 'что означает цвет события, например: война, детство',
    edge: 'какая это связь, например: потом, из-за этого',
  };
  return (
    <Modal title="Легенда" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Отмена</button><button className="btn btn-primary" disabled={busy} onClick={save}>Сохранить</button></>}>
      <p className="muted small" style={{ marginTop: 0 }}>У событий и связей легенды отдельные: красная рамка и красная стрелка могут значить разное. Пункты без подписи в легенду не попадут.</p>
      {KINDS.map((kind) => (
        <section key={kind} className="legend-section">
          <h3><Sample kind={kind} color="var(--muted)" /> {KIND_TITLES[kind]}</h3>
          <ul className="legend-rows">
            {rows.map((r, i) => r.kind !== kind ? null : (
              <li key={i}>
                <label className={`legend-color ${kind === 'card' ? 'is-frame' : 'is-line'}`} style={{ ['--lc' as string]: r.color }} title="Выбрать цвет">
                  <input type="color" value={r.color} onChange={(e) => set(i, { color: e.target.value })} />
                </label>
                <input value={r.label} placeholder={hints[kind]} onChange={(e) => set(i, { label: e.target.value })} />
                <button className="icon-btn sm" title="Убрать" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}><Icon name="close" size={13} /></button>
                {dup(i) && <span className="error-text small">этот цвет уже есть выше</span>}
              </li>
            ))}
          </ul>
          <button className="btn btn-sm" onClick={() => setRows((r) => [...r, { color: nextColor(kind), label: '', kind }])}><Icon name="plus" size={14} /> Добавить цвет</button>
        </section>
      ))}
    </Modal>
  );
}

/** Поле, которое сохраняется при уходе с него или по Enter */
function LazyInput({ value, onSave, placeholder, autoFocus, required }: { value: string; onSave: (v: string) => void; placeholder?: string; autoFocus?: boolean; required?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    const t = v.trim();
    if (required && !t) { setV(value); return; }
    if (t !== value) onSave(t);
  };
  return (
    <input value={v} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => setV(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(value); } }} />
  );
}

/** Многострочный вариант */
function LazyArea({ value, onSave, placeholder, rows = 4 }: { value: string; onSave: (v: string) => void; placeholder?: string; rows?: number }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    const t = v.replace(/\s+$/, '');
    if (t !== value) onSave(t);
  };
  return (
    <textarea value={v} rows={rows} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) (e.target as HTMLTextAreaElement).blur(); if (e.key === 'Escape') { setV(value); } }} />
  );
}

const cardTitle = (c: BCard | undefined) => c?.title ?? '?';

function CardPanel({ card, cards, edges, onPatch, onRemove, onLink, onSelectEdge, onClose }: {
  card: BCard; cards: BCard[]; edges: BEdge[];
  onPatch: (b: Partial<BCard> & { eventId?: string | null }) => void; onRemove: () => void; onLink: (to: string) => void;
  onSelectEdge: (id: string) => void; onClose: () => void;
}) {
  const { project, nodes, reloadTree } = useProject();
  const userName = useUserName();
  const toast = useToast();
  const [picker, setPicker] = useState(false);
  const [eventPick, setEventPick] = useState(false);
  const cal = project.calendar;
  const mine = edges.filter((e) => e.from === card.id || e.to === card.id);
  const others = cards.filter((c) => c.id !== card.id);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const noteById = useMemo(() => new Map(nodes.filter((n) => n.kind === 'note').map((n) => [n.id, n])), [nodes]);

  const createNote = async () => {
    try {
      const n = await api.post<TreeNode>(`/projects/${project.id}/nodes`, { kind: 'note', name: card.title, parentId: null });
      await reloadTree();
      onPatch({ notes: [...card.notes, n.id] });
      toast('Запись создана в корне «Материалов» и привязана к событию.');
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  return (
    <aside className="side-panel dg-panel dg-ui">
      <div className="side-panel-head">
        <h3>Событие</h3>
        <button className="icon-btn" onClick={onClose} aria-label="Закрыть"><Icon name="close" /></button>
      </div>

      <label className="field">
        <span>Название</span>
        <LazyInput value={card.title} required placeholder="например: Побег из города" onSave={(title) => onPatch({ title })} />
      </label>

      <div className="field">
        <span>Дата мира</span>
        {card.eventId && card.event ? (
          <>
            <p className="b-panel-date">{formatRange(cal, card.event.start, card.event.duration)}</p>
            <p className="muted small">Таймлайн «{card.event.timelineName}» — дата обновится, если событие передвинут на таймлайне.</p>
            <div className="row">
              <Link className="btn btn-sm" to={`/p/${project.id}/t/${card.event.timelineId}?event=${card.eventId}`}><Icon name="timeline" size={14} /> На таймлайне</Link>
              <button className="btn btn-sm" onClick={() => onPatch({ eventId: null })}>Отвязать</button>
            </div>
          </>
        ) : card.eventId ? (
          <>
            <p className="muted small">Событие удалено с таймлайна.</p>
            <button className="btn btn-sm" onClick={() => onPatch({ eventId: null })}>Отвязать</button>
          </>
        ) : (
          <>
            <button className="btn btn-sm" onClick={() => setEventPick(true)}><Icon name="timeline" size={14} /> Привязать событие с таймлайна</button>
            <p className="muted small">Тогда у карточки появится дата мира из календаря проекта.</p>
          </>
        )}
      </div>
      {eventPick && <EventPicker onClose={() => setEventPick(false)} onPick={(ev) => { onPatch({ eventId: ev.id }); setEventPick(false); }} />}

      <div className="field">
        <span>Кратко</span>
        <LazyArea value={card.description} placeholder="Короткое описание события…" onSave={(description) => onPatch({ description })} />
      </div>

      <div className="field">
        <span>Цвет рамки</span>
        <Swatches kind="card" value={card.color} autoTitle="Без цвета" onChange={(color) => onPatch({ color })} />
      </div>

      <div className="field">
        <span>Записи о событии ({card.notes.length})</span>
        {card.notes.length > 0 && (
          <ul className="linked-notes">
            {card.notes.map((id) => {
              const n = noteById.get(id);
              return (
                <li key={id}>
                  <Icon name="note" size={14} />
                  {n ? <Link to={`/p/${project.id}/n/${id}`} className="truncate">{n.name}</Link> : <span className="muted">(запись удалена)</span>}
                  <button className="icon-btn sm" title="Отвязать" onClick={() => onPatch({ notes: card.notes.filter((x) => x !== id) })}><Icon name="close" size={12} /></button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="row">
          <button className="btn btn-sm" onClick={() => setPicker((v) => !v)}><Icon name="link" size={14} /> Привязать запись</button>
          <button className="btn btn-sm" onClick={createNote}><Icon name="plus" size={14} /> Создать запись</button>
        </div>
        {picker && <NotePicker exclude={card.notes} onClose={() => setPicker(false)} onPick={(id) => { onPatch({ notes: [...card.notes, id] }); setPicker(false); }} />}
      </div>

      <div className="field">
        <span>Связи ({mine.length})</span>
        {mine.length > 0 && (
          <ul className="dg-rel-list">
            {mine.map((e) => {
              const out = e.from === card.id;
              const other = byId.get(out ? e.to : e.from);
              const arrow = e.arrow === 'both' ? '↔' : e.arrow === 'none' ? '—' : out ? '→' : '←';
              return (
                <li key={e.id}><button className="link-btn" onClick={() => onSelectEdge(e.id)}>
                  <span className="dg-rel-arrow" style={{ color: e.color ?? DEFAULT_EDGE }}>{arrow}</span> {cardTitle(other)}{e.label && <span className="muted"> — {e.label}</span>}
                </button></li>
              );
            })}
          </ul>
        )}
        {others.length > 0 && (
          <select value="" onChange={(e) => e.target.value && onLink(e.target.value)} aria-label="Связать с событием">
            <option value="">+ Связать с…</option>
            {others.map((c) => <option key={c.id} value={c.id}>{cardTitle(c)}</option>)}
          </select>
        )}
        <p className="muted small">Или потяните за кружок ● на краю карточки к другому событию.</p>
      </div>

      <div className="panel-actions">
        <span className="spacer" />
        <button className="btn btn-sm btn-danger-ghost" onClick={onRemove}><Icon name="trash" size={14} /> Убрать</button>
      </div>
      <p className="muted small">Изменено: {userName(card.updatedBy)}</p>
    </aside>
  );
}

const ARROW_NAMES: { v: Arrow; label: string }[] = [{ v: 'end', label: '→ в одну сторону' }, { v: 'both', label: '↔ взаимно' }, { v: 'none', label: '— без стрелки' }];

function EdgePanel({ edge, from, to, fresh, onPatch, onRemove, onSelectCard, onClose }: {
  edge: BEdge; from?: BCard; to?: BCard; fresh: boolean;
  onPatch: (b: Partial<BEdge> & { reverse?: boolean }) => void; onRemove: () => void; onSelectCard: (id: string) => void; onClose: () => void;
}) {
  const userName = useUserName();
  return (
    <aside className="side-panel dg-panel dg-ui">
      <div className="side-panel-head">
        <h3>Связь</h3>
        <button className="icon-btn" onClick={onClose} aria-label="Закрыть"><Icon name="close" /></button>
      </div>
      <p className="dg-edge-ends">
        <button className="link-btn" onClick={() => from && onSelectCard(from.id)}>{cardTitle(from)}</button>
        <span className="muted"> {edge.arrow === 'both' ? '↔' : edge.arrow === 'none' ? '—' : '→'} </span>
        <button className="link-btn" onClick={() => to && onSelectCard(to.id)}>{cardTitle(to)}</button>
      </p>

      <label className="field">
        <span>Подпись — что значит связь</span>
        <LazyInput value={edge.label} autoFocus={fresh} placeholder="например: потом, из-за этого, в то же время" onSave={(label) => onPatch({ label })} />
      </label>

      <div className="field">
        <span>Направление</span>
        <div className="row">
          {ARROW_NAMES.map((a) => (
            <button key={a.v} className={`btn btn-sm ${edge.arrow === a.v ? 'active' : ''}`} onClick={() => onPatch({ arrow: a.v })}>{a.label}</button>
          ))}
        </div>
        {edge.arrow === 'end' && <button className="btn btn-sm dg-reverse" onClick={() => onPatch({ reverse: true })}><Icon name="swap" size={14} /> Развернуть</button>}
      </div>

      <div className="field">
        <span>Форма</span>
        <div className="row">
          {edge.bend ? <button className="btn btn-sm" onClick={() => onPatch({ bend: 0 })}>Выпрямить</button>
            : <button className="btn btn-sm" onClick={() => onPatch({ bend: 60 })}>Изогнуть дугой</button>}
          {edge.bend !== null && <button className="btn btn-sm" onClick={() => onPatch({ bend: null })} title="Как было при создании">Сбросить</button>}
        </div>
        <p className="muted small">Изгиб удобнее менять на пазле: потяните за {edge.label ? 'подпись' : 'точку посередине'} связи в сторону.</p>
      </div>

      <label className="check">
        <input type="checkbox" checked={edge.dashed} onChange={(e) => onPatch({ dashed: e.target.checked })} /> Пунктир (например, возможный, а не свершившийся поворот)
      </label>

      <div className="field">
        <span>Цвет</span>
        <Swatches kind="edge" value={edge.color} autoTitle="Серый" onChange={(color) => onPatch({ color })} />
      </div>

      <div className="panel-actions">
        <span className="spacer" />
        <button className="btn btn-sm btn-danger-ghost" onClick={onRemove}><Icon name="trash" size={14} /> Удалить связь</button>
      </div>
      <p className="muted small">Изменено: {userName(edge.updatedBy)}</p>
    </aside>
  );
}

/** Выбор события с любого таймлайна проекта */
export function EventPicker({ onClose, onPick }: { onClose: () => void; onPick: (e: ProjectEvent) => void }) {
  const { project } = useProject();
  const cal = project.calendar;
  const [events, setEvents] = useState<ProjectEvent[] | null>(null);
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    api.get<ProjectEvent[]>(`/projects/${project.id}/events`).then(setEvents).catch((e) => setErr(e.message));
  }, [project.id]);
  const query = q.trim().toLowerCase();
  const list = (events ?? []).filter((e) => e.title.toLowerCase().includes(query));
  const groups: { name: string; items: ProjectEvent[] }[] = [];
  for (const e of list) {
    const g = groups[groups.length - 1];
    if (g && g.name === e.timelineName) g.items.push(e);
    else groups.push({ name: e.timelineName, items: [e] });
  }
  return (
    <Modal title="Событие с таймлайна" onClose={onClose} footer={<button className="btn" onClick={onClose}>Отмена</button>}>
      {err && <p className="error-text">{err}</p>}
      <input className="b-search" autoFocus placeholder="Найти событие по названию…" value={q} onChange={(e) => setQ(e.target.value)} />
      {!events && !err && <p className="muted small">Загрузка…</p>}
      {events && events.length === 0 && <p className="muted">На таймлайнах проекта пока нет событий.</p>}
      <ul className="b-event-list">
        {groups.map((g) => (
          <li key={g.name}>
            <div className="b-event-group">{g.name}</div>
            <ul>
              {g.items.map((ev) => (
                <li key={ev.id}>
                  <button type="button" onClick={() => onPick(ev)}>
                    <span className="truncate">{ev.title}</span>
                    <span className="muted small">{formatRange(cal, ev.start, ev.duration)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
        {events && list.length === 0 && <li className="muted small">Ничего не найдено</li>}
      </ul>
    </Modal>
  );
}

/** Новое событие: с нуля или с таймлайна (тогда сразу с датой) */
function AddCardModal({ tab, hasEvents, onClose, onAdd }: {
  tab: 'new' | 'timeline'; hasEvents: boolean; onClose: () => void;
  onAdd: (b: { title: string; description?: string; color?: string | null; eventId?: string }) => Promise<void>;
}) {
  const [t, setT] = useState(tab);
  const [title, setTitle] = useState('');
  return (
    <Modal title="Новое событие" onClose={onClose} footer={<button className="btn" onClick={onClose}>Отмена</button>}>
      {hasEvents && (
        <div className="comments-tabs" style={{ marginBottom: 10 }}>
          <button className={`btn btn-sm ${t === 'new' ? 'active' : ''}`} onClick={() => setT('new')}>С нуля</button>
          <button className={`btn btn-sm ${t === 'timeline' ? 'active' : ''}`} onClick={() => setT('timeline')}>С таймлайна (с датой)</button>
        </div>
      )}
      {t === 'timeline' && hasEvents ? (
        <EventPicker onClose={onClose} onPick={(ev) => onAdd({ title: ev.title, description: ev.description, color: ev.color, eventId: ev.id })} />
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); if (title.trim()) onAdd({ title: title.trim() }); }}>
          <label className="field"><span>Название события</span>
            <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="например: Встреча в лесу" />
          </label>
          <button className="btn btn-primary" disabled={!title.trim()}>Добавить</button>
        </form>
      )}
    </Modal>
  );
}

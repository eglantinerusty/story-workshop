import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import type { Lane, TEvent, Timeline, TimelineLegendItem } from '../lib/types';
import { formatDay, formatRange, snap, snapUnitFor, ticks, yearLength, yearStart, type SnapUnit } from '../lib/calendar';
import { loadLocal, onReturnToTab, saveLocal } from '../lib/util';
import { useUserName } from '../App';
import { useProject } from '../pages/ProjectLayout';
import { Icon } from '../components/Icon';
import { Menu, PromptModal, useConfirm, useToast, type MenuItem } from '../components/ui';
import { EventPanel } from './EventPanel';
import { EVENT_COLORS, sameColor, TimelineLegendBox, TimelineLegendModal } from './Legend';

const AXIS_H = 48;
const ROW_H = 30;
const LANE_PAD = 10;
const LABEL_COL = 170;
const LABEL_COL_MOBILE = 112;
const isNarrow = () => window.matchMedia('(max-width: 800px)').matches;
// Вертикальная шкала: время сверху вниз, дорожки — колонки
const HEAD_H = 40;
const AXIS_W = 84;
const AXIS_W_MOBILE = 64;
const COL_W = 160;
const COL_W_MOBILE = 128;
const LANE_PADX = 6;
const MAX_PPD = 120;

type Data = { timeline: Timeline; lanes: Lane[]; events: TEvent[] };
type View = { origin: number; ppd: number };
type Drag =
  | { mode: 'pan'; x0: number; origin0: number; moved: boolean }
  | { mode: 'move' | 'resize-l' | 'resize-r'; id: string; x0: number; y0: number; start0: number; dur0: number; lane0: string; moved: boolean };
type Preview = { id: string; start: number; duration: number; laneId: string } | null;

export function TimelinePage() {
  const { tid } = useParams();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      setData(await api.get<Data>(`/timelines/${tid}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [tid]);

  useEffect(() => {
    setData(null);
    setError('');
    load();
  }, [load]);

  if (error) return <div className="page-pad"><p>{error}</p></div>;
  if (!data) return <div className="page-pad muted">Загрузка…</div>;
  return <TimelineView key={tid} data={data} setData={setData} reload={load} toast={toast} />;
}

function TimelineView({ data, setData, reload, toast }: { data: Data; setData: React.Dispatch<React.SetStateAction<Data | null>>; reload: () => Promise<void>; toast: ReturnType<typeof useToast> }) {
  const { project, reloadTimelines } = useProject();
  const cal = project.calendar;
  const L = yearLength(cal);
  const userName = useUserName();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const canvasRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const viewKey = `sw-tlview-${data.timeline.id}`;
  const hadSavedView = useRef(loadLocal<View | null>(viewKey, null) !== null);
  const [view, setView] = useState<View>(() => loadLocal<View | null>(viewKey, null) ?? { origin: -L * 0.5, ppd: Math.max(0.05, 800 / (L * 10)) });
  const [selectedId, setSelectedId] = useState<string | null>(params.get('event'));
  const [focusTitle, setFocusTitle] = useState(false);
  const [preview, setPreview] = useState<Preview>(null);
  const drag = useRef<Drag | null>(null);
  // Касания: два пальца — масштаб
  const pointers = useRef(new Map<number, number>());
  const pinch = useRef<{ dist: number; ppd: number; mid: number; day: number } | null>(null);
  const [labelCol, setLabelCol] = useState(() => (isNarrow() ? LABEL_COL_MOBILE : LABEL_COL));
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 800px)');
    const on = () => setLabelCol(mq.matches ? LABEL_COL_MOBILE : LABEL_COL);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  // Ориентация шкалы запоминается для каждого таймлайна на этом устройстве
  const orientKey = `sw-tl-vert-${data.timeline.id}`;
  const [vert, setVert] = useState(() => loadLocal<boolean>(orientKey, false));
  useEffect(() => { saveLocal(orientKey, vert); }, [vert, orientKey]);
  const [scrollX, setScrollX] = useState(0);
  const narrow = labelCol === LABEL_COL_MOBILE;
  const axisW = narrow ? AXIS_W_MOBILE : AXIS_W;
  const colW = narrow ? COL_W_MOBILE : COL_W;
  const [laneMenu, setLaneMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [legendEdit, setLegendEdit] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [laneDialog, setLaneDialog] = useState<{ mode: 'new' } | { mode: 'rename'; lane: Lane } | null>(null);

  const { lanes, events } = data;
  const legend = data.timeline.legend ?? [];
  const saveLegend = async (l: TimelineLegendItem[]) => {
    try {
      const t = await api.patch<Timeline>(`/timelines/${data.timeline.id}`, { legend: l });
      setData((d) => d && { ...d, timeline: t });
      if (focus && !t.legend.some((it) => sameColor(it.color, focus))) setFocus(null);
    } catch (e) { toast((e as Error).message, 'error'); throw e; }
  };
  const laneById = useMemo(() => new Map(lanes.map((l) => [l.id, l])), [lanes]);
  const selected = events.find((e) => e.id === selectedId) ?? null;
  const unit: SnapUnit = snapUnitFor(cal, view.ppd);
  const minPpd = 60 / (L * 1_000_000);

  // ---- Размер холста ----
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    // width — длина шкалы времени: ширина холста или, в вертикальном виде, его высота
    const measure = () => setWidth(vert ? el.clientHeight : el.clientWidth);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [vert]);

  useEffect(() => { saveLocal(viewKey, view); }, [view, viewKey]);

  const x = (day: number) => (day - view.origin) * view.ppd;
  const dayAt = (px: number) => view.origin + px / view.ppd;

  // ---- Показать все события ----
  const fit = useCallback(() => {
    if (!events.length) {
      setView({ origin: -L * 0.5, ppd: width / (L * 10) });
      return;
    }
    const min = Math.min(...events.map((e) => e.start));
    const max = Math.max(...events.map((e) => e.start + e.duration));
    const span = Math.max(max - min, L / 12);
    const ppd = Math.min(MAX_PPD, Math.max(minPpd, (width - (vert ? 140 : 220)) / span));
    setView({ ppd, origin: min - (vert ? 50 : 60) / ppd });
  }, [events, L, width, minPpd, vert]);

  // Переход к событию из ссылки ?event=...
  const centeredFor = useRef<string | null>(null);
  useEffect(() => {
    const id = params.get('event');
    if (!id || centeredFor.current === id || width < 100) return;
    const ev = events.find((e) => e.id === id);
    if (!ev) return;
    centeredFor.current = id;
    setSelectedId(id);
    setView((v) => ({ ...v, origin: ev.start + ev.duration / 2 - width / 2 / v.ppd }));
  }, [params, events, width]);

  // При первом открытии без сохранённого вида — показать всё
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || width < 100) return;
    fitted.current = true;
    if (!hadSavedView.current && !params.get('event')) fit();
  }, [width, fit, params]);

  // ---- Масштаб ----
  const zoomAt = useCallback((factor: number, px: number) => {
    setView((v) => {
      const ppd = Math.min(MAX_PPD, Math.max(minPpd, v.ppd * factor));
      const d = v.origin + px / v.ppd;
      return { ppd, origin: d - px / ppd };
    });
  }, [minPpd]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const rect = el.getBoundingClientRect();
      if (vert) {
        // По вертикали: колесо — прокрутка времени, Ctrl+колесо — масштаб, Shift/боковая прокрутка — к другим дорожкам
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientY - rect.top);
        } else if (!e.shiftKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
          e.preventDefault();
          setView((v) => ({ ...v, origin: v.origin + e.deltaY / v.ppd }));
        }
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - rect.left);
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        const delta = e.shiftKey ? e.deltaY || e.deltaX : e.deltaX;
        setView((v) => ({ ...v, origin: v.origin + delta / v.ppd }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt, vert]);

  // ---- Обновление при возвращении на вкладку ----
  useEffect(() => {
    return onReturnToTab(() => { if (!drag.current) reload().catch(() => {}); });
  }, [reload]);

  // ---- Раскладка событий по строкам внутри дорожек ----
  const layout = useMemo(() => {
    const shown = events.map((e) => (preview && preview.id === e.id ? { ...e, start: preview.start, duration: preview.duration, laneId: preview.laneId } : e));
    const byLane = new Map<string, TEvent[]>();
    for (const l of lanes) byLane.set(l.id, []);
    for (const e of shown) (byLane.get(e.laneId) ?? byLane.get(lanes[0]?.id))?.push(e);
    const pos = new Map<string, { row: number; laneId: string; ev: TEvent }>();
    const laneRows = new Map<string, number>();
    for (const [laneId, list] of byLane) {
      list.sort((a, b) => a.start - b.start);
      const ends: number[] = [];
      for (const e of list) {
        const x1 = (e.start - view.origin) * view.ppd;
        const barW = e.duration * view.ppd;
        let left: number, right: number;
        if (vert) {
          // по вертикали подпись стоит рядом в колонке, место по времени — высота строки
          left = e.duration > 0 ? x1 : x1 - 12;
          right = x1 + Math.max(barW, e.duration > 0 ? 22 : 12);
        } else {
          const labelW = Math.min(e.title.length * 7.4 + 26, 320);
          left = e.duration > 0 ? x1 : x1 - 8;
          right = x1 + Math.max(barW, labelW);
        }
        let row = ends.findIndex((end) => end < left - (vert ? 4 : 6));
        if (row === -1) { row = ends.length; ends.push(right); } else ends[row] = right;
        pos.set(e.id, { row, laneId, ev: e });
      }
      laneRows.set(laneId, Math.max(1, ends.length));
    }
    // laneTop: начало и размер дорожки поперёк времени (по горизонтали — top/height, по вертикали — left/width)
    let top = vert ? axisW : AXIS_H;
    const laneTop = new Map<string, { top: number; height: number }>();
    for (const l of lanes) {
      const rows = laneRows.get(l.id) ?? 1;
      const h = vert ? rows * colW + LANE_PADX * 2 : rows * ROW_H + LANE_PAD * 2;
      laneTop.set(l.id, { top, height: h });
      top += h;
    }
    return { pos, laneTop, total: top };
  }, [events, lanes, preview, view, vert, axisW, colW]);

  const laneAt = (c: number): string => {
    for (const l of lanes) {
      const t = layout.laneTop.get(l.id)!;
      if (c >= t.top && c < t.top + t.height) return l.id;
    }
    return c < (vert ? axisW : AXIS_H) ? lanes[0].id : lanes[lanes.length - 1].id;
  };

  // ---- Сохранение события после перетаскивания ----
  const commit = async (id: string, patch: Partial<TEvent>) => {
    const ev = events.find((e) => e.id === id);
    if (!ev) return;
    setData((d) => d && { ...d, events: d.events.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
    try {
      const fresh = await api.patch<TEvent>(`/events/${id}`, { ...patch, baseVersion: ev.version });
      setData((d) => d && { ...d, events: d.events.map((e) => (e.id === id ? fresh : e)) });
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 409) toast(`Событие «${ev.title}» только что изменил(а) ${userName(err.data?.current?.updatedBy)} — показана актуальная версия`, 'error');
      else toast(err.message, 'error');
      reload();
    }
  };

  // ---- Указатель: перетаскивание событий и панорамирование ----
  // along — координата вдоль шкалы времени, cross — поперёк (по дорожкам)
  const alongOf = (e: { clientX: number; clientY: number }) => (vert ? e.clientY : e.clientX);
  const crossOf = (e: { clientX: number; clientY: number }) => (vert ? e.clientX : e.clientY);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return vert ? { along: e.clientY - r.top, cross: e.clientX - r.left } : { along: e.clientX - r.left, cross: e.clientY - r.top };
  };
  const canvasStart = () => {
    const r = canvasRef.current!.getBoundingClientRect();
    return vert ? r.top : r.left;
  };

  const startPinch = () => {
    const xs = [...pointers.current.values()];
    const mid = (xs[0] + xs[1]) / 2 - canvasStart();
    pinch.current = { dist: Math.max(20, Math.abs(xs[0] - xs[1])), ppd: view.ppd, mid, day: dayAt(mid) };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    pointers.current.set(e.pointerId, alongOf(e));
    if (pointers.current.size === 2) {
      // второй палец — отменяем перетаскивание и переходим к масштабу
      drag.current = null;
      setPreview(null);
      startPinch();
      return;
    }
    if (pointers.current.size > 2) return;
    const target = e.target as HTMLElement;
    const evEl = target.closest<HTMLElement>('[data-event]');
    canvasRef.current!.setPointerCapture(e.pointerId);
    if (evEl) {
      const ev = events.find((x) => x.id === evEl.dataset.event)!;
      const handle = target.dataset.handle as 'l' | 'r' | undefined;
      drag.current = {
        mode: handle === 'l' ? 'resize-l' : handle === 'r' ? 'resize-r' : 'move',
        id: ev.id, x0: alongOf(e), y0: crossOf(e), start0: ev.start, dur0: ev.duration, lane0: ev.laneId, moved: false,
      };
    } else {
      drag.current = { mode: 'pan', x0: alongOf(e), origin0: view.origin, moved: false };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, alongOf(e));
    const p = pinch.current;
    if (p && pointers.current.size >= 2) {
      const xs = [...pointers.current.values()];
      const dist = Math.max(20, Math.abs(xs[0] - xs[1]));
      const ppd = Math.min(MAX_PPD, Math.max(minPpd, p.ppd * (dist / p.dist)));
      const mid = (xs[0] + xs[1]) / 2 - canvasStart();
      setView({ ppd, origin: p.day - mid / ppd });
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = alongOf(e) - d.x0;
    if (!d.moved && Math.abs(dx) < 4 && (d.mode === 'pan' || Math.abs(crossOf(e) - d.y0) < 4)) return;
    d.moved = true;
    if (d.mode === 'pan') {
      setView((v) => ({ ...v, origin: d.origin0 - dx / v.ppd }));
      return;
    }
    const delta = dx / view.ppd;
    if (d.mode === 'move') {
      const start = snap(cal, d.start0 + delta, unit);
      setPreview({ id: d.id, start, duration: d.dur0, laneId: laneAt(local(e).cross) });
    } else if (d.mode === 'resize-r') {
      const end = snap(cal, d.start0 + d.dur0 + delta, unit);
      setPreview({ id: d.id, start: d.start0, duration: Math.max(0, end - d.start0), laneId: d.lane0 });
    } else {
      const end = d.start0 + d.dur0;
      const start = Math.min(end, snap(cal, d.start0 + delta, unit));
      setPreview({ id: d.id, start, duration: end - start, laneId: d.lane0 });
    }
  };

  const releasePointer = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      drag.current = null;
      return true;
    }
    return false;
  };

  // Браузер забрал жест себе (вертикальная прокрутка) — бросаем перетаскивание без сохранения
  const onPointerCancel = (e: React.PointerEvent) => {
    releasePointer(e);
    drag.current = null;
    setPreview(null);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (releasePointer(e)) return;
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.mode === 'pan') {
      if (!d.moved) { setSelectedId(null); setParams({}, { replace: true }); }
      return;
    }
    if (!d.moved) {
      setFocusTitle(false);
      setSelectedId(d.id);
      return;
    }
    const p = preview;
    setPreview(null);
    if (p && (p.start !== d.start0 || p.duration !== d.dur0 || p.laneId !== d.lane0)) {
      commit(d.id, { start: p.start, duration: p.duration, laneId: p.laneId });
    }
  };

  // ---- Создание события двойным щелчком ----
  const createEvent = async (laneId: string, start: number) => {
    try {
      const ev = await api.post<TEvent>(`/timelines/${data.timeline.id}/events`, { laneId, title: 'Новое событие', start, duration: 0 });
      setData((d) => d && { ...d, events: [...d.events, ev] });
      setFocusTitle(true);
      setSelectedId(ev.id);
    } catch (err) { toast((err as Error).message, 'error'); }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('[data-event]')) return;
    const { along, cross } = local(e);
    if (cross < (vert ? axisW : AXIS_H)) return;
    createEvent(laneAt(cross), snap(cal, dayAt(along), unit));
  };

  // Кнопка «+ Событие» — посередине видимой части, на первой дорожке
  const addEventAtCenter = () => createEvent(lanes[0].id, snap(cal, dayAt(width / 2), unit));

  // ---- Дорожки ----
  const laneActions = (ev: React.MouseEvent, lane: Lane, i: number) => {
    ev.preventDefault();
    const move = async (dir: number) => {
      const ids = lanes.map((l) => l.id);
      const j = i + dir;
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      setData((d) => d && { ...d, lanes: ids.map((id) => d.lanes.find((l) => l.id === id)!) });
      await api.post(`/timelines/${data.timeline.id}/lanes/order`, { ids }).catch((e) => toast(e.message, 'error'));
    };
    setLaneMenu({
      x: ev.clientX, y: ev.clientY, items: [
        { label: 'Переименовать', onClick: () => setLaneDialog({ mode: 'rename', lane }) },
        { label: 'Сменить цвет', onClick: async () => {
          const next = EVENT_COLORS[(EVENT_COLORS.indexOf(lane.color) + 1) % EVENT_COLORS.length];
          const l = await api.patch<Lane>(`/lanes/${lane.id}`, { color: next });
          setData((d) => d && { ...d, lanes: d.lanes.map((x) => (x.id === l.id ? l : x)) });
        } },
        { label: 'Выше', onClick: () => move(-1) },
        { label: 'Ниже', onClick: () => move(1) },
        'sep',
        { label: 'Удалить дорожку', danger: true, onClick: async () => {
          if (lanes.length <= 1) { toast('Нельзя удалить единственную дорожку', 'error'); return; }
          const count = events.filter((e) => e.laneId === lane.id).length;
          const target = lanes.find((l) => l.id !== lane.id)!;
          if (!(await confirm({ title: 'Удалить дорожку?', danger: true, ok: 'Удалить',
            text: <p>Дорожка «{lane.name}» будет удалена.{count ? ` Её события (${count}) переедут на дорожку «${target.name}».` : ''}</p> }))) return;
          try { await api.del(`/lanes/${lane.id}`, { moveTo: target.id }); await reload(); } catch (e) { toast((e as Error).message, 'error'); }
        } },
      ],
    });
  };

  // ---- Отрисовка ----
  const from = view.origin;
  const to = view.origin + width / view.ppd;
  const tickList = useMemo(() => ticks(cal, from, to, view.ppd), [cal, from, to, view.ppd]);
  const eraLines = cal.eras.map((er) => ({ day: yearStart(cal, er.startYear), name: er.name })).filter((e) => e.day >= from && e.day <= to && e.name);

  const stepLabel = `шаг: ${unit === 'day' ? 'день' : unit === 'month' ? 'месяц' : 'год'}`;
  const laneHead = (l: Lane, i: number, style: React.CSSProperties, extra = '') => (
    <div key={l.id} className={`tl-lane-label ${extra}`} style={style} onContextMenu={(e) => laneActions(e, l, i)}
      onClick={(e) => { if (isNarrow()) laneActions(e, l, i); }}>
      <span className="lane-dot" style={{ background: l.color }} />
      <span className="truncate" title={l.name}>{l.name}</span>
      <button className="icon-btn sm row-action" title="Действия с дорожкой" onClick={(e) => laneActions(e, l, i)}><Icon name="more" size={13} /></button>
    </div>
  );

  const canvasProps = {
    ref: canvasRef, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onDoubleClick,
  };

  // Сетка, эпохи, полосы дорожек и события — общие для обеих ориентаций
  const canvasContent = (
    <>
      <div className={`tl-axis ${vert ? 'v' : ''}`} style={vert ? { left: scrollX, width: axisW } : { height: AXIS_H }} />
      {tickList.map((t) => {
        const px = x(t.day);
        if (px < (vert ? -40 : -200) || px > width + 10) return null;
        return (
          <div key={t.day} className={`tl-tick ${t.major ? 'major' : ''} ${vert ? 'v' : ''}`} style={vert ? { top: px } : { left: px }}>
            <span className="tl-tick-label" style={vert ? { left: scrollX + 6, maxWidth: axisW - 10 } : undefined}>{t.label}</span>
          </div>
        );
      })}
      {eraLines.map((e) => (
        <div key={e.day} className={`tl-era ${vert ? 'v' : ''}`} style={vert ? { top: x(e.day) } : { left: x(e.day) }}>
          <span style={vert ? { left: scrollX + axisW + 4 } : undefined}>{e.name}</span>
        </div>
      ))}
      {lanes.map((l, i) => {
        const t = layout.laneTop.get(l.id)!;
        return <div key={l.id} className={`tl-lane ${i % 2 ? 'odd' : ''} ${vert ? 'v' : ''}`} style={vert ? { left: t.top, width: t.height } : { top: t.top, height: t.height }} />;
      })}

      {/* события */}
      {[...layout.pos.values()].map(({ row, laneId, ev }) => {
        const t = layout.laneTop.get(laneId);
        if (!t) return null;
        const px = x(ev.start);
        const w = ev.duration * view.ppd;
        if (px + Math.max(w, vert ? 30 : 340) < -50 || px > width + 50) return null;
        const color = ev.color ?? laneById.get(ev.laneId)?.color ?? '#8a5a2b';
        const isSel = ev.id === selectedId;
        const isDragging = preview?.id === ev.id;
        const dim = focus && !sameColor(color, focus) ? 'dimmed' : '';
        const title = `${ev.title}\n${formatRange(cal, ev.start, ev.duration)}`;
        const cls = `${isSel ? 'selected' : ''} ${isDragging ? 'dragging' : ''} ${dim} ${vert ? 'v' : ''}`;
        // поперёк шкалы: строка внутри дорожки (по вертикали — колонка)
        const cross: React.CSSProperties = vert
          ? { left: t.top + LANE_PADX + row * colW, width: colW - 10 }
          : { top: t.top + LANE_PAD + row * ROW_H };
        if (ev.duration > 0) {
          const along: React.CSSProperties = vert ? { top: px, height: Math.max(w, 20) } : { left: px, width: Math.max(w, 6) };
          return (
            <div key={ev.id} data-event={ev.id} title={title} className={`tl-event period ${cls}`}
              style={{ ...cross, ...along, ['--ev' as string]: color }}>
              <span className="tl-event-label">{ev.title}</span>
              <span className="tl-handle l" data-handle="l" />
              <span className="tl-handle r" data-handle="r" />
            </div>
          );
        }
        return (
          <div key={ev.id} data-event={ev.id} title={title} className={`tl-event point ${cls}`}
            style={{ ...cross, ...(vert ? { top: px - 12 } : { left: px - 7 }), ['--ev' as string]: color }}>
            <span className="tl-diamond" />
            <span className="tl-event-label">{ev.title}</span>
          </div>
        );
      })}
      {preview && (
        <div className="tl-drag-tip" style={vert
          ? { left: (layout.laneTop.get(preview.laneId)?.top ?? axisW) + LANE_PADX, top: Math.max(26, x(preview.start) - 4) }
          : { left: Math.max(4, x(preview.start)), top: (layout.laneTop.get(preview.laneId)?.top ?? AXIS_H) - 4 }}>
          {formatRange(cal, preview.start, preview.duration)}
        </div>
      )}
    </>
  );
  const emptyHint = events.length === 0 && (
    <div className="tl-empty muted">Дважды щёлкните по дорожке или нажмите «+ Событие», чтобы добавить первое событие.<br />Сейчас по центру: {formatDay(cal, Math.round(from + (to - from) / 2), 'year')}</div>
  );

  return (
    <div className={`tl-page ${selected ? 'with-panel' : ''}`}>
      <div className="tl-toolbar">
        <h2 className="truncate">{data.timeline.name}</h2>
        <span className="spacer" />
        <span className="muted small tl-hint">{vert
          ? 'Двойной щелчок — новое событие · колесо или перетаскивание фона — прокрутка · Ctrl+колесо — масштаб'
          : 'Двойной щелчок — новое событие · Ctrl+колесо — масштаб · Shift+колесо или перетаскивание фона — прокрутка'}</span>
        <button className="btn btn-sm btn-primary" title="Новое событие посередине экрана" onClick={addEventAtCenter}><Icon name="plus" size={14} /> Событие</button>
        <button className="icon-btn" title="Уменьшить" onClick={() => zoomAt(0.5, width / 2)}><Icon name="zoomOut" /></button>
        <button className="icon-btn" title="Увеличить" onClick={() => zoomAt(2, width / 2)}><Icon name="zoomIn" /></button>
        <button className="btn btn-sm" title="Показать все события" onClick={fit}><Icon name="fit" size={14} /> <span className="hide-narrow">Все события</span></button>
        <button className="btn btn-sm" title={vert ? 'Шкала по горизонтали: время слева направо' : 'Шкала по вертикали: время сверху вниз'}
          onClick={() => setVert((v) => !v)}>
          <span className={`tl-orient-icon ${vert ? '' : 'v'}`} aria-hidden="true">⟷</span> <span className="hide-narrow">{vert ? 'По горизонтали' : 'По вертикали'}</span>
        </button>
        <button className="btn btn-sm" title="Легенда цветов: что означает цвет события" onClick={() => setLegendEdit(true)}><span className="legend-dot tl-legend-btn-dot" /> <span className="hide-narrow">Легенда</span></button>
        <button className="btn btn-sm" onClick={() => setLaneDialog({ mode: 'new' })}><Icon name="plus" size={14} /> Дорожка</button>
      </div>

      <div className="tl-body">
        {vert ? (
          <div className="tl-scroll vert" onScroll={(e) => setScrollX(e.currentTarget.scrollLeft)}>
            <div className="tl-vheads" style={{ width: layout.total, height: HEAD_H }}>
              <div className="tl-vcorner" style={{ width: axisW }}><span className="muted small">{stepLabel}</span></div>
              {lanes.map((l, i) => {
                const t = layout.laneTop.get(l.id)!;
                return laneHead(l, i, { left: t.top, width: t.height }, 'v');
              })}
            </div>
            <div className="tl-canvas" {...canvasProps} style={{ width: layout.total }}>
              <div className="tl-inner v">{canvasContent}</div>
              {emptyHint}
            </div>
          </div>
        ) : (
          <div className="tl-scroll">
            <div className="tl-labels" style={{ width: labelCol, height: layout.total }}>
              <div className="tl-labels-head" style={{ height: AXIS_H }}>
                <span className="muted small">{stepLabel}</span>
              </div>
              {lanes.map((l, i) => {
                const t = layout.laneTop.get(l.id)!;
                return laneHead(l, i, { top: t.top, height: t.height });
              })}
            </div>
            <div className="tl-canvas" {...canvasProps}>
              <div className="tl-inner" style={{ height: layout.total }}>{canvasContent}</div>
              {emptyHint}
            </div>
          </div>
        )}

        <TimelineLegendBox legend={legend} focus={focus} onFocus={setFocus} onEdit={() => setLegendEdit(true)} left={vert ? axisW + 10 : labelCol + 10} />

        {selected && (
          <EventPanel key={selected.id} event={selected} lanes={lanes} cal={cal} legend={legend} onEditLegend={() => setLegendEdit(true)} autoFocusTitle={focusTitle}
            onSaved={(ev) => setData((d) => d && { ...d, events: d.events.map((e) => (e.id === ev.id ? ev : e)) })}
            onConflict={() => reload()}
            onDeleted={(id) => { setData((d) => d && { ...d, events: d.events.filter((e) => e.id !== id) }); setSelectedId(null); }}
            onClose={() => { setSelectedId(null); setParams({}, { replace: true }); }} />
        )}
      </div>

      {legendEdit && (
        <TimelineLegendModal legend={legend} used={events.map((e) => e.color).filter((c): c is string => !!c)}
          onSave={saveLegend} onClose={() => setLegendEdit(false)} />
      )}
      {laneMenu && <Menu anchor={laneMenu} items={laneMenu.items} onClose={() => setLaneMenu(null)} />}
      {laneDialog && (
        <PromptModal title={laneDialog.mode === 'new' ? 'Новая дорожка' : 'Переименовать дорожку'} label="Название"
          initial={laneDialog.mode === 'rename' ? laneDialog.lane.name : ''} onClose={() => setLaneDialog(null)}
          onSubmit={async (name) => {
            if (laneDialog.mode === 'new') {
              const l = await api.post<Lane>(`/timelines/${data.timeline.id}/lanes`, { name });
              setData((d) => d && { ...d, lanes: [...d.lanes, l] });
            } else {
              const l = await api.patch<Lane>(`/lanes/${laneDialog.lane.id}`, { name });
              setData((d) => d && { ...d, lanes: d.lanes.map((x) => (x.id === l.id ? l : x)) });
            }
            reloadTimelines().catch(() => {});
          }} />
      )}
    </div>
  );
}

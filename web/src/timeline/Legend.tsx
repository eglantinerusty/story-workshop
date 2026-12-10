import { useEffect, useRef, useState } from 'react';
import type { TimelineLegendItem } from '../lib/types';
import { loadLocal, saveLocal } from '../lib/util';
import { Icon } from '../components/Icon';
import { Modal } from '../components/ui';

export const EVENT_COLORS = ['#8a5a2b', '#a23b2a', '#b7791f', '#4f7a5a', '#2b7a7a', '#4a6a8f', '#5a4f8a', '#8f4a6a', '#6b6b6b'];
export const sameColor = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Выбор цвета события: сначала цвета из легенды с подписями, затем готовые и свой цвет */
export function EventColorField({ value, onChange, legend, onEditLegend }: {
  value: string | null; onChange: (c: string | null) => void; legend: TimelineLegendItem[]; onEditLegend: () => void;
}) {
  const pickTimer = useRef<number>();
  const preset = EVENT_COLORS.filter((c) => !legend.some((l) => sameColor(l.color, c)));
  const custom = value && !legend.some((l) => sameColor(l.color, value)) && !EVENT_COLORS.some((c) => sameColor(c, value)) ? value : null;
  return (
    <>
      {legend.length > 0 && (
        <div className="legend-choice">
          {legend.map((l) => (
            <button key={l.color} className={`legend-chip ${sameColor(value, l.color) ? 'active' : ''}`} onClick={() => onChange(l.color)}>
              <span className="legend-dot" style={{ background: l.color }} /> {l.label}
            </button>
          ))}
        </div>
      )}
      <div className="swatches">
        <button className={`swatch swatch-auto ${value === null ? 'active' : ''}`} title="Как у дорожки" onClick={() => onChange(null)}>авто</button>
        {preset.map((c) => (
          <button key={c} className={`swatch ${sameColor(value, c) ? 'active' : ''}`} style={{ background: c }} title={c} onClick={() => onChange(c)} />
        ))}
        {custom && <button className="swatch active" style={{ background: custom }} title={custom} />}
        <label className="swatch swatch-custom" title="Свой цвет">
          <Icon name="plus" size={12} />
          <input type="color" defaultValue={value ?? '#8a5a2b'} onChange={(e) => {
            // палитра шлёт цвет на каждое движение — берём, когда пользователь остановился
            const v = e.target.value;
            window.clearTimeout(pickTimer.current);
            pickTimer.current = window.setTimeout(() => onChange(v), 400);
          }} />
        </label>
      </div>
      <button className="link-btn small legend-edit-link" onClick={onEditLegend}>
        {legend.length ? 'Изменить легенду цветов' : 'Подписать цвета (легенда)…'}
      </button>
    </>
  );
}

/** Табличка поверх таймлайна; щелчок по пункту подсвечивает события этого цвета */
export function TimelineLegendBox({ legend, focus, onFocus, onEdit, left }: {
  legend: TimelineLegendItem[]; focus: string | null; onFocus: (c: string | null) => void; onEdit: () => void; left: number;
}) {
  // На телефоне по умолчанию свёрнута, чтобы не закрывать события
  const narrow = window.matchMedia('(max-width: 800px)').matches;
  const key = narrow ? 'sw-tl-legend-open-m' : 'sw-tl-legend-open';
  const [open, setOpen] = useState(() => loadLocal<boolean>(key, !narrow));
  useEffect(() => { saveLocal(key, open); }, [open, key]);
  if (!legend.length) return null;
  const focused = legend.find((l) => sameColor(l.color, focus));
  const stop = (e: React.PointerEvent) => e.stopPropagation();
  if (!open) {
    return (
      <div className="dg-legend dg-legend-mini tl-legend" style={{ left }} onPointerDown={stop}>
        <button className="dg-legend-pill" onClick={() => setOpen(true)} title="Показать легенду">
          <Icon name="chevron" size={11} className="chev" /> Легенда
          <span className="dg-legend-samples">{legend.slice(0, 8).map((l) => <span key={l.color} className="legend-dot" style={{ background: l.color }} />)}</span>
        </button>
        {focused && (
          <span className="dg-legend-focus">
            <span className="legend-dot" style={{ background: focused.color }} /> <span className="truncate">{focused.label}</span>
            <button className="icon-btn sm" title="Снять подсветку" onClick={() => onFocus(null)}><Icon name="close" size={12} /></button>
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="dg-legend tl-legend" style={{ left }} onPointerDown={stop}>
      <div className="dg-legend-head">
        <button className="link-btn" onClick={() => setOpen(false)}><Icon name="chevron" size={11} className="chev open" /> Легенда</button>
        <span className="spacer" />
        {focused && <button className="link-btn small dg-legend-reset" onClick={() => onFocus(null)}>показать всё</button>}
        <button className="icon-btn sm" title="Изменить легенду" onClick={onEdit}><Icon name="settings" size={13} /></button>
      </div>
      <ul>
        {legend.map((l) => {
          const active = sameColor(focus, l.color);
          return (
            <li key={l.color}>
              <button className={`dg-legend-item ${active ? 'active' : ''}`} title="Подсветить события этого цвета" onClick={() => onFocus(active ? null : l.color)}>
                <span className="legend-dot" style={{ background: l.color }} /> {l.label}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Редактор легенды; предлагает цвета, которые уже выбраны у событий */
export function TimelineLegendModal({ legend, used, onSave, onClose }: {
  legend: TimelineLegendItem[]; used: string[]; onSave: (l: TimelineLegendItem[]) => Promise<void>; onClose: () => void;
}) {
  const [rows, setRows] = useState<TimelineLegendItem[]>(() => [
    ...legend,
    ...used.filter((c, i) => !legend.some((l) => sameColor(l.color, c)) && used.findIndex((x) => sameColor(x, c)) === i).map((color) => ({ color, label: '' })),
  ]);
  const [busy, setBusy] = useState(false);
  const set = (i: number, patch: Partial<TimelineLegendItem>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const nextColor = () => EVENT_COLORS.find((c) => !rows.some((r) => sameColor(r.color, c))) ?? '#6b6b6b';
  const dup = (i: number) => rows.some((r, j) => j < i && sameColor(r.color, rows[i].color));
  const save = async () => {
    setBusy(true);
    try { await onSave(rows.filter((r) => r.label.trim()).map((r) => ({ color: r.color, label: r.label.trim() }))); onClose(); } finally { setBusy(false); }
  };
  return (
    <Modal title="Легенда цветов" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Отмена</button><button className="btn btn-primary" disabled={busy} onClick={save}>Сохранить</button></>}>
      <p className="muted small" style={{ marginTop: 0 }}>
        Что означает цвет события, например: красный — битвы, зелёный — встречи героев. Пункты без подписи в легенду не попадут.
        У события с цветом «авто» берётся цвет дорожки.
      </p>
      <ul className="legend-rows">
        {rows.map((r, i) => (
          <li key={i}>
            <label className="legend-color" style={{ background: r.color }} title="Выбрать цвет">
              <input type="color" value={r.color} onChange={(e) => set(i, { color: e.target.value })} />
            </label>
            <input value={r.label} placeholder="что означает этот цвет" onChange={(e) => set(i, { label: e.target.value })} />
            <button className="icon-btn sm" title="Убрать" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}><Icon name="close" size={13} /></button>
            {dup(i) && <span className="error-text small">этот цвет уже есть выше</span>}
          </li>
        ))}
      </ul>
      <button className="btn btn-sm" onClick={() => setRows((r) => [...r, { color: nextColor(), label: '' }])}><Icon name="plus" size={14} /> Добавить цвет</button>
    </Modal>
  );
}

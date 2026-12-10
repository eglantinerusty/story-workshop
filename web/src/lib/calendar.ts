// Вымышленный календарь. Время хранится как целое число дней; день 0 — первый день первого месяца 1-го года.
import type { Calendar } from './types';

export type Precision = 'day' | 'month' | 'year';

export const yearLength = (c: Calendar) => c.months.reduce((s, m) => s + m.days, 0);

export function monthOffsets(c: Calendar): number[] {
  const out: number[] = [];
  let s = 0;
  for (const m of c.months) {
    out.push(s);
    s += m.days;
  }
  return out;
}

/** Абсолютный год (1, 2, ...; может быть ≤ 0), месяц (с 0) и день (с 1). */
export function dayToDate(c: Calendar, d: number) {
  const L = yearLength(c);
  const y = Math.floor(d / L);
  let rest = d - y * L;
  let month = 0;
  while (month < c.months.length - 1 && rest >= c.months[month].days) {
    rest -= c.months[month].days;
    month++;
  }
  return { year: y + 1, month, day: rest + 1 };
}

export function dateToDay(c: Calendar, year: number, month: number, day: number): number {
  const m = Math.min(Math.max(0, month), c.months.length - 1);
  const dd = Math.min(Math.max(1, day), c.months[m].days);
  return (year - 1) * yearLength(c) + monthOffsets(c)[m] + dd - 1;
}

export const yearStart = (c: Calendar, year: number) => (year - 1) * yearLength(c);

/** Эпоха для абсолютного года и номер года в ней. */
export function eraOf(c: Calendar, year: number) {
  const eras = [...c.eras].sort((a, b) => a.startYear - b.startYear);
  let idx = -1;
  for (let i = 0; i < eras.length; i++) if (eras[i].startYear <= year) idx = i;
  if (idx === -1) {
    const first = eras[0];
    return { eraIndex: -1, era: first, yearInEra: first.startYear - year, label: `${c.beforeFirstEra} ${first.name}`.trim() };
  }
  return { eraIndex: idx, era: eras[idx], yearInEra: year - eras[idx].startYear + 1, label: eras[idx].name };
}

export function formatDay(c: Calendar, d: number, precision: Precision = 'day'): string {
  const { year, month, day } = dayToDate(c, d);
  const e = eraOf(c, year);
  const m = c.months[month];
  return c.templates[precision]
    .replaceAll('{D}', String(day))
    .replaceAll('{Mg}', m.genitive || m.name)
    .replaceAll('{M}', m.name)
    .replaceAll('{Y}', String(e.yearInEra))
    .replaceAll('{E}', e.label)
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatRange(c: Calendar, start: number, duration: number): string {
  if (duration <= 0) return formatDay(c, start);
  return `${formatDay(c, start)} — ${formatDay(c, start + duration)}`;
}

export type SnapUnit = 'day' | 'month' | 'year';

export function snapUnitFor(c: Calendar, ppd: number): SnapUnit {
  if (ppd >= 6) return 'day';
  if ((yearLength(c) / c.months.length) * ppd >= 14) return 'month';
  return 'year';
}

export function snap(c: Calendar, d: number, unit: SnapUnit): number {
  if (unit === 'day') return Math.round(d);
  const { year } = dayToDate(c, d);
  if (unit === 'year') {
    const a = yearStart(c, year);
    const b = yearStart(c, year + 1);
    return d - a < b - d ? a : b;
  }
  const offs = monthOffsets(c);
  const ys = yearStart(c, year);
  let best = ys + yearLength(c);
  for (const o of offs) if (Math.abs(ys + o - d) < Math.abs(best - d)) best = ys + o;
  return best;
}

export type Tick = { day: number; label: string; major: boolean };

const YEAR_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 1000000];

/** Деления шкалы для видимого диапазона дней. */
export function ticks(c: Calendar, from: number, to: number, ppd: number): Tick[] {
  const L = yearLength(c);
  const out: Tick[] = [];
  const minPx = 80;
  const avgMonth = L / c.months.length;
  if (ppd >= 28) {
    // дни
    const step = ppd >= 60 ? 1 : ppd >= 30 ? 2 : 5;
    for (let d = Math.floor(from); d <= to; d++) {
      const { day } = dayToDate(c, d);
      if (day === 1) out.push({ day: d, label: formatDay(c, d, 'month'), major: true });
      else if ((day - 1) % step === 0) out.push({ day: d, label: String(day), major: false });
    }
    return out;
  }
  if (avgMonth * ppd >= minPx * 0.9) {
    // месяцы
    const first = dayToDate(c, from).year;
    const offs = monthOffsets(c);
    for (let y = first; yearStart(c, y) <= to; y++) {
      offs.forEach((o, i) => {
        const d = yearStart(c, y) + o;
        if (d < from - L || d > to) return;
        out.push({ day: d, label: i === 0 ? formatDay(c, d, 'year') : c.months[i].name, major: i === 0 });
      });
    }
    return out;
  }
  // годы с шагом
  const step = YEAR_STEPS.find((s) => s * L * ppd >= 150) ?? YEAR_STEPS[YEAR_STEPS.length - 1];
  const firstYear = dayToDate(c, from).year;
  let y = Math.floor((firstYear - 1) / step) * step + 1;
  for (; yearStart(c, y) <= to; y += step) {
    const major = ((y - 1) / step) % 5 === 0;
    out.push({ day: yearStart(c, y), label: formatDay(c, yearStart(c, y), 'year'), major });
  }
  return out;
}

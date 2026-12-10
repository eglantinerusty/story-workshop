// Форматирование дат вымышленного календаря на сервере (для экспорта). Логика совпадает с web/src/lib/calendar.ts.
type Calendar = {
  months: { name: string; genitive: string; days: number }[];
  eras: { name: string; startYear: number }[];
  beforeFirstEra: string;
  templates: { day: string; month: string; year: string };
};

export function formatDay(c: Calendar, d: number): string {
  const L = c.months.reduce((s, m) => s + m.days, 0);
  const y = Math.floor(d / L);
  let rest = d - y * L;
  let month = 0;
  while (month < c.months.length - 1 && rest >= c.months[month].days) { rest -= c.months[month].days; month++; }
  const year = y + 1;
  const eras = [...c.eras].sort((a, b) => a.startYear - b.startYear);
  let idx = -1;
  for (let i = 0; i < eras.length; i++) if (eras[i].startYear <= year) idx = i;
  const yearInEra = idx === -1 ? eras[0].startYear - year : year - eras[idx].startYear + 1;
  const eraLabel = idx === -1 ? `${c.beforeFirstEra} ${eras[0].name}`.trim() : eras[idx].name;
  const m = c.months[month];
  return c.templates.day
    .replaceAll('{D}', String(rest + 1)).replaceAll('{Mg}', m.genitive || m.name).replaceAll('{M}', m.name)
    .replaceAll('{Y}', String(yearInEra)).replaceAll('{E}', eraLabel)
    .replace(/\s+/g, ' ').trim();
}

export const formatRange = (c: Calendar, start: number, duration: number) =>
  duration > 0 ? `${formatDay(c, start)} — ${formatDay(c, start + duration)}` : formatDay(c, start);

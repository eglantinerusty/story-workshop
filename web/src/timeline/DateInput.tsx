import type { Calendar } from '../lib/types';
import { dateToDay, dayToDate, eraOf } from '../lib/calendar';

/** Ввод даты во вымышленном календаре: день, месяц, год в эпохе, эпоха. */
export function DateInput({ cal, value, onChange }: { cal: Calendar; value: number; onChange: (day: number) => void }) {
  const eras = [...cal.eras].sort((a, b) => a.startYear - b.startYear);
  const { year, month, day } = dayToDate(cal, value);
  const e = eraOf(cal, year);
  const eraIdx = e.eraIndex;
  const showEra = eras.length > 1 || eras[0].name.trim() !== '' || eraIdx === -1;

  const absYear = (idx: number, yInEra: number) => (idx === -1 ? eras[0].startYear - yInEra : eras[idx].startYear + yInEra - 1);
  const set = (p: { day?: number; month?: number; yInEra?: number; era?: number }) => {
    const idx = p.era ?? eraIdx;
    const yInEra = p.yInEra ?? e.yearInEra;
    onChange(dateToDay(cal, absYear(idx, yInEra), p.month ?? month, p.day ?? day));
  };

  return (
    <div className="date-input">
      <input type="number" className="num day" min={1} max={cal.months[month].days} value={day} aria-label="День"
        onChange={(ev) => set({ day: Number(ev.target.value) || 1 })} />
      <select value={month} aria-label="Месяц" onChange={(ev) => set({ month: Number(ev.target.value) })}>
        {cal.months.map((m, i) => <option key={i} value={i}>{m.name}</option>)}
      </select>
      <input type="number" className="num year" value={e.yearInEra} aria-label="Год"
        onChange={(ev) => set({ yInEra: Math.floor(Number(ev.target.value) || 0) })} />
      {showEra && (
        <select value={eraIdx} aria-label="Эпоха" onChange={(ev) => set({ era: Number(ev.target.value) })}>
          <option value={-1}>{`${cal.beforeFirstEra} ${eras[0].name}`.trim() || 'до начала счёта'}</option>
          {eras.map((er, i) => <option key={i} value={i}>{er.name || '(без названия)'}</option>)}
        </select>
      )}
    </div>
  );
}

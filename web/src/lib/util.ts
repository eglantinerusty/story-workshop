const rtf = new Intl.RelativeTimeFormat('ru', { numeric: 'auto' });

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '';
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return 'только что';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 7) return rtf.format(Math.round(diff / 86400), 'day');
  return formatDate(iso);
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

export function loadLocal<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
export function saveLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* хранилище недоступно — не страшно */
  }
}

/**
 * Пользователь вернулся на вкладку (фокус окна или вкладка снова видна) — вызвать cb,
 * но не чаще раза в minGap мс: фокус дёргается от диалогов, инструментов разработчика и т. п.
 */
export function onReturnToTab(cb: () => void, minGap = 20_000): () => void {
  let last = Date.now();
  const fire = () => {
    if (document.visibilityState !== 'visible') return;
    const t = Date.now();
    if (t - last < minGap) return;
    last = t;
    cb();
  };
  window.addEventListener('focus', fire);
  document.addEventListener('visibilitychange', fire);
  return () => {
    window.removeEventListener('focus', fire);
    document.removeEventListener('visibilitychange', fire);
  };
}

/** Повторять cb каждые ms, пока вкладка видна; на скрытой вкладке не опрашиваем сервер */
export function everyWhileVisible(cb: () => void, ms: number): () => void {
  const t = window.setInterval(() => { if (document.visibilityState === 'visible') cb(); }, ms);
  return () => window.clearInterval(t);
}

/** Порядок в левой панели: заданный вручную, иначе по алфавиту */
export const byOrder = (a: { position: number | null; name: string }, b: { position: number | null; name: string }) =>
  a.position === b.position ? collator.compare(a.name, b.name) : (a.position ?? Infinity) - (b.position ?? Infinity);

/** Список id, где id стоит перед target или сразу после него (id может прийти из другого списка) */
export function moved(ids: string[], id: string, target: string, after: boolean): string[] {
  const rest = ids.filter((x) => x !== id);
  rest.splice(rest.indexOf(target) + (after ? 1 : 0), 0, id);
  return rest;
}

/** Список id после сдвига на одно место вверх или вниз; null — двигать некуда */
export function shifted(ids: string[], id: string, dir: -1 | 1): string[] | null {
  const other = ids[ids.indexOf(id) + dir];
  return other ? moved(ids, id, other, dir > 0) : null;
}

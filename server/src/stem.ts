// Стеммер для русского языка (алгоритм Snowball, Портер) — чтобы поиск находил разные формы слова:
// «Алиса», «Алисы», «Алисе» → «алис».

const VOWELS = 'аеиоуыэюя';
const isVowel = (c: string) => VOWELS.includes(c);

const byLen = (a: string[]) => [...a].sort((x, y) => y.length - x.length);
const PERFECTIVE_1 = byLen(['в', 'вши', 'вшись']);
const PERFECTIVE_2 = byLen(['ив', 'ивши', 'ившись', 'ыв', 'ывши', 'ывшись']);
const REFLEXIVE = byLen(['ся', 'сь']);
const ADJECTIVE = byLen(['ее', 'ие', 'ые', 'ое', 'ими', 'ыми', 'ей', 'ий', 'ый', 'ой', 'ем', 'им', 'ым', 'ом', 'его', 'ого', 'ему', 'ому', 'их', 'ых', 'ую', 'юю', 'ая', 'яя', 'ою', 'ею']);
const PARTICIPLE_1 = byLen(['ем', 'нн', 'вш', 'ющ', 'щ']);
const PARTICIPLE_2 = byLen(['ивш', 'ывш', 'ующ']);
const VERB_1 = byLen(['ла', 'на', 'ете', 'йте', 'ли', 'й', 'л', 'ем', 'н', 'ло', 'но', 'ет', 'ют', 'ны', 'ть', 'ешь', 'нно']);
const VERB_2 = byLen(['ила', 'ыла', 'ена', 'ейте', 'уйте', 'ите', 'или', 'ыли', 'ей', 'уй', 'ил', 'ыл', 'им', 'ым', 'ен', 'ило', 'ыло', 'ено', 'ят', 'ует', 'уют', 'ит', 'ыт', 'ены', 'ить', 'ыть', 'ишь', 'ую', 'ю']);
const NOUN = byLen(['а', 'ев', 'ов', 'ие', 'ье', 'е', 'иями', 'ями', 'ами', 'еи', 'ии', 'и', 'ией', 'ей', 'ой', 'ий', 'й', 'иям', 'ям', 'ием', 'ем', 'ам', 'ом', 'о', 'у', 'ах', 'иях', 'ях', 'ы', 'ь', 'ию', 'ью', 'ю', 'ия', 'ья', 'я']);
const SUPERLATIVE = byLen(['ейш', 'ейше']);
const DERIVATIONAL = byLen(['ост', 'ость']);

/** Самое длинное подходящее окончание; для групп «1» перед окончанием должна стоять а или я. */
function match(s: string, list: string[], afterAYa = false): string | null {
  for (const suf of list) {
    if (s.length > suf.length - (afterAYa ? 0 : 1) && s.endsWith(suf)) {
      if (!afterAYa) return suf;
      const prev = s[s.length - suf.length - 1];
      if (prev === 'а' || prev === 'я') return suf;
    }
  }
  return null;
}
function longest(...xs: (string | null)[]): string | null {
  return xs.reduce<string | null>((best, x) => (x && (!best || x.length > best.length) ? x : best), null);
}

function regionStart(w: string, from: number): number {
  for (let i = from + 1; i < w.length; i++) if (!isVowel(w[i]) && isVowel(w[i - 1])) return i + 1;
  return w.length;
}

export function stemRu(input: string): string {
  const word = input.toLowerCase().replace(/ё/g, 'е');
  let rvStart = -1;
  for (let i = 0; i < word.length; i++) if (isVowel(word[i])) { rvStart = i + 1; break; }
  if (rvStart < 0) return word;
  const r1 = regionStart(word, 0);
  const r2 = regionStart(word, r1 - 1 < 0 ? 0 : r1 - 1);
  const pre = word.slice(0, rvStart);
  let rv = word.slice(rvStart);
  const cut = (suf: string | null) => { if (suf) rv = rv.slice(0, -suf.length); return !!suf; };

  // Шаг 1
  if (!cut(longest(match(rv, PERFECTIVE_1, true), match(rv, PERFECTIVE_2)))) {
    cut(match(rv, REFLEXIVE));
    if (cut(match(rv, ADJECTIVE))) {
      cut(longest(match(rv, PARTICIPLE_1, true), match(rv, PARTICIPLE_2)));
    } else if (!cut(longest(match(rv, VERB_1, true), match(rv, VERB_2)))) {
      cut(match(rv, NOUN));
    }
  }
  // Шаг 2
  if (rv.endsWith('и')) rv = rv.slice(0, -1);
  // Шаг 3: словообразовательные окончания в R2
  const d = match(rv, DERIVATIONAL);
  if (d && pre.length + rv.length - d.length >= r2) rv = rv.slice(0, -d.length);
  // Шаг 4
  if (rv.endsWith('нн')) rv = rv.slice(0, -1);
  else if (cut(match(rv, SUPERLATIVE))) { if (rv.endsWith('нн')) rv = rv.slice(0, -1); }
  else if (rv.endsWith('ь')) rv = rv.slice(0, -1);
  return pre + rv;
}

const WORD = /[\p{L}\p{N}]+/gu;

export function stemWord(w: string): string {
  const low = w.toLowerCase().replace(/ё/g, 'е');
  return /[а-я]/.test(low) && low.length > 2 ? stemRu(low) : low;
}

/** Текст → строка основ через пробел (для поискового индекса). */
export function stemText(text: string): string {
  return (text.match(WORD) ?? []).map(stemWord).join(' ');
}

/** Поисковая строка → основы слов. */
export function queryStems(q: string): string[] {
  return [...new Set((q.match(WORD) ?? []).map(stemWord).filter((s) => s.length >= 2))].slice(0, 12);
}

/** Фрагмент текста вокруг первого совпадения; части с совпадениями помечены hit. */
export function snippet(text: string, stems: string[], radius = 90): { text: string; hit: boolean }[] {
  const plain = text.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[#*_>`~|-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!plain) return [];
  const hits: [number, number][] = [];
  for (const m of plain.matchAll(WORD)) {
    const s = stemWord(m[0]);
    if (stems.some((q) => s.startsWith(q) || (q.length >= 3 && m[0].toLowerCase().startsWith(q)))) hits.push([m.index!, m.index! + m[0].length]);
  }
  const first = hits[0]?.[0] ?? 0;
  const from = Math.max(0, first - radius);
  const to = Math.min(plain.length, first + radius * 2);
  const out: { text: string; hit: boolean }[] = [];
  let pos = from;
  for (const [a, b] of hits.filter(([a, b]) => a >= from && b <= to)) {
    if (a > pos) out.push({ text: plain.slice(pos, a), hit: false });
    out.push({ text: plain.slice(a, b), hit: true });
    pos = b;
  }
  if (pos < to) out.push({ text: plain.slice(pos, to), hit: false });
  if (from > 0) out.unshift({ text: '…', hit: false });
  if (to < plain.length) out.push({ text: '…', hit: false });
  return out;
}

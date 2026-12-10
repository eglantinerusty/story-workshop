// Свои поля записей: типы, проверка значений, текст для поиска.
import { HttpError } from './auth.js';

export const FIELD_TYPES = ['text', 'longtext', 'number', 'date', 'list', 'link', 'image', 'color'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export type Field = { id: string; name: string; type: FieldType; value: unknown };
export type FieldDef = { id: string; name: string; type: FieldType };

export function emptyValue(type: FieldType): unknown {
  switch (type) {
    case 'text': case 'longtext': return '';
    case 'number': case 'date': return null;
    default: return [];
  }
}

const strList = (v: unknown, max: number, len: number) =>
  Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, len)).filter(Boolean))].slice(0, max) : [];

function cleanValue(type: FieldType, v: unknown): unknown {
  switch (type) {
    case 'text': return String(v ?? '').slice(0, 2000);
    case 'longtext': return String(v ?? '').slice(0, 1_000_000); // ≈ 500 страниц
    case 'number':
    case 'date': {
      if (v === null || v === '' || v === undefined) return null;
      const n = Number(v);
      return Number.isFinite(n) ? (type === 'date' ? Math.round(n) : n) : null;
    }
    case 'list': return strList(v, 100, 200);
    case 'link': case 'image': return strList(v, 200, 64);
    case 'color': return strList(v, 50, 7).filter((c) => /^#[0-9a-fA-F]{6}$/.test(c));
  }
}

const shortId = () => Math.random().toString(36).slice(2, 10);

export function cleanFieldDefs(v: unknown): FieldDef[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 100).map((f: any) => {
    const type = FIELD_TYPES.includes(f?.type) ? (f.type as FieldType) : 'text';
    return { id: typeof f?.id === 'string' && f.id ? f.id.slice(0, 40) : shortId(), name: String(f?.name ?? '').trim().slice(0, 80) || 'Поле', type };
  });
}

export function cleanFields(v: unknown): Field[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new HttpError(400, 'Неверный формат полей');
  return cleanFieldDefs(v).map((d, i) => ({ ...d, value: cleanValue(d.type, (v[i] as any)?.value) }));
}

export function cleanTags(v: unknown): string[] {
  return strList(v, 50, 60).map((t) => t.replace(/^#/, '').replace(/\s+/g, ' '));
}

/** Текст полей для поиска (ссылки и картинки не индексируются как текст). */
export function fieldsText(fields: Field[]): string {
  return fields.map((f) => {
    const v = f.value;
    if ((f.type === 'text' || f.type === 'longtext') && String(v).trim()) return `${f.name}: ${v}`;
    if (f.type === 'list' && (v as string[]).length) return `${f.name}: ${(v as string[]).join(', ')}`;
    if (f.type === 'number' && v !== null) return `${f.name}: ${v}`;
    return '';
  }).filter(Boolean).join('\n');
}

/** ID записей, на которые ссылаются поля и текст. */
export function linkedNoteIds(body: string, fields: Field[]): string[] {
  const ids = new Set<string>();
  const re = /note:([0-9a-f-]{36})/g;
  for (const m of body.matchAll(re)) ids.add(m[1]);
  for (const f of fields) {
    if (f.type === 'link') (f.value as string[]).forEach((id) => ids.add(id));
    if (f.type === 'longtext') for (const m of String(f.value).matchAll(re)) ids.add(m[1]);
  }
  return [...ids];
}

export const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  try { return s ? (JSON.parse(s) as T) : fallback; } catch { return fallback; }
};

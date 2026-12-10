// Подсветка прокомментированных фрагментов. Фрагмент хранится не в тексте, а как цитата с контекстом
// (exact + немного текста до и после), поэтому правки соавтора не ломают разметку: при каждом изменении
// текста цитата ищется заново. Не нашлась — комментарий показывается как «фрагмент изменён или удалён».
import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export type Anchor = { exact: string; prefix: string; suffix: string };
export type AnchorItem = { id: string; anchor: Anchor };

type Seg = { off: number; pos: number; len: number };
export type TextMap = { full: string; segs: Seg[] };

export function textMap(doc: PMNode): TextMap {
  let full = '';
  const segs: Seg[] = [];
  doc.descendants((node, pos) => {
    if (node.isBlock && full.length && !full.endsWith('\n')) full += '\n';
    if (node.isText && node.text) {
      segs.push({ off: full.length, pos, len: node.text.length });
      full += node.text;
    }
    return true;
  });
  return { full, segs };
}

export function offToPos(m: TextMap, off: number, end = false): number | null {
  for (const s of m.segs) {
    if (off >= s.off && (off < s.off + s.len || (end && off === s.off + s.len))) return s.pos + (off - s.off);
  }
  return null;
}

export function posToOff(m: TextMap, pos: number): number | null {
  for (const s of m.segs) if (pos >= s.pos && pos <= s.pos + s.len) return s.off + (pos - s.pos);
  return null;
}

/** Цитата с контекстом для выделения from..to. */
export function anchorFor(doc: PMNode, from: number, to: number): Anchor | null {
  const m = textMap(doc);
  const a = posToOff(m, from);
  const b = posToOff(m, to);
  if (a === null || b === null || b <= a) return null;
  const exact = m.full.slice(a, b);
  if (!exact.trim()) return null;
  return { exact, prefix: m.full.slice(Math.max(0, a - 40), a), suffix: m.full.slice(b, b + 40) };
}

function commonSuffix(a: string, b: string) { let i = 0; while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++; return i; }
function commonPrefix(a: string, b: string) { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; }

/** Где сейчас находится цитата: лучший кандидат по совпадению контекста. */
export function locate(m: TextMap, a: Anchor): [number, number] | null {
  let best: [number, number] | null = null;
  let bestScore = -1;
  for (let i = m.full.indexOf(a.exact); i !== -1; i = m.full.indexOf(a.exact, i + 1)) {
    const score = commonSuffix(m.full.slice(Math.max(0, i - a.prefix.length), i), a.prefix)
      + commonPrefix(m.full.slice(i + a.exact.length, i + a.exact.length + a.suffix.length), a.suffix);
    if (score > bestScore) { bestScore = score; best = [i, i + a.exact.length]; }
  }
  if (!best) return null;
  const from = offToPos(m, best[0]);
  const to = offToPos(m, best[1], true);
  return from !== null && to !== null ? [from, to] : null;
}

export const commentKey = new PluginKey<DecorationSet>('commentHighlights');

type Storage = { items: AnchorItem[]; activeId: string | null; onResolved?: (found: string[]) => void };

export const CommentHighlights = Extension.create<Record<string, never>, Storage>({
  name: 'commentHighlights',
  addStorage() {
    return { items: [], activeId: null };
  },
  addProseMirrorPlugins() {
    const storage = this.storage;
    const build = (doc: PMNode) => {
      if (!storage.items.length) { storage.onResolved?.([]); return DecorationSet.empty; }
      const m = textMap(doc);
      const decos: Decoration[] = [];
      const found: string[] = [];
      for (const it of storage.items) {
        const r = locate(m, it.anchor);
        if (!r) continue;
        found.push(it.id);
        decos.push(Decoration.inline(r[0], r[1], {
          class: `comment-hl${it.id === storage.activeId ? ' active' : ''}`,
          'data-comment': it.id,
        }));
      }
      // Сообщаем после текущего цикла отрисовки, чтобы не менять состояние React посреди транзакции
      queueMicrotask(() => storage.onResolved?.(found));
      return DecorationSet.create(doc, decos);
    };
    return [
      new Plugin<DecorationSet>({
        key: commentKey,
        state: {
          init: (_, state) => build(state.doc),
          apply: (tr, old, _o, state) => (tr.docChanged || tr.getMeta(commentKey) ? build(state.doc) : old),
        },
        props: { decorations: (state) => commentKey.getState(state) },
      }),
    ];
  },
});

// Подсказка при наборе «[[»: выбор записи и вставка ссылки на неё.
import { Extension } from '@tiptap/core';
import Suggestion from '@tiptap/suggestion';
import type { EditorEnv, LinkableNote } from './EditorEnv';

class Popup {
  el = document.createElement('div');
  items: LinkableNote[] = [];
  index = 0;
  pick: (n: LinkableNote) => void = () => {};

  constructor() {
    this.el.className = 'suggest';
    document.body.appendChild(this.el);
  }
  update(items: LinkableNote[], rect: DOMRect | null, pick: (n: LinkableNote) => void) {
    this.items = items;
    this.pick = pick;
    this.index = Math.min(this.index, Math.max(0, items.length - 1));
    if (rect) {
      this.el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - (this.el.offsetWidth || 330) - 8))}px`;
      // Если снизу мало места — показываем над строкой, прижав низ подсказки к строке
      if (rect.bottom + 270 > window.innerHeight) { this.el.style.top = 'auto'; this.el.style.bottom = `${window.innerHeight - rect.top + 6}px`; }
      else { this.el.style.bottom = 'auto'; this.el.style.top = `${rect.bottom + 6}px`; }
    }
    this.render();
  }
  render() {
    this.el.replaceChildren();
    if (!this.items.length) {
      const empty = document.createElement('div');
      empty.className = 'suggest-empty';
      empty.textContent = 'Нет записи с таким названием';
      this.el.appendChild(empty);
      return;
    }
    this.items.forEach((n, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `suggest-item ${i === this.index ? 'active' : ''}`;
      const name = document.createElement('span');
      name.textContent = n.name;
      const path = document.createElement('span');
      path.className = 'suggest-path';
      path.textContent = n.path;
      b.append(name, path);
      b.onmousedown = (e) => { e.preventDefault(); this.pick(n); };
      this.el.appendChild(b);
    });
  }
  key(e: KeyboardEvent): boolean {
    if (e.key === 'ArrowDown') { this.index = (this.index + 1) % Math.max(1, this.items.length); this.render(); return true; }
    if (e.key === 'ArrowUp') { this.index = (this.index - 1 + this.items.length) % Math.max(1, this.items.length); this.render(); return true; }
    if (e.key === 'Enter' || e.key === 'Tab') { const n = this.items[this.index]; if (n) { this.pick(n); return true; } }
    return false;
  }
  destroy() { this.el.remove(); }
}

export const NoteLinkSuggestion = Extension.create<{ getEnv: () => EditorEnv | null }>({
  name: 'noteLinkSuggestion',
  addOptions() {
    return { getEnv: () => null };
  },
  addProseMirrorPlugins() {
    const getEnv = this.options.getEnv;
    return [
      Suggestion<LinkableNote>({
        editor: this.editor,
        char: '[[',
        allowSpaces: true,
        allowedPrefixes: null,
        items: ({ query }) => {
          const env = getEnv();
          if (!env) return [];
          const q = query.trim().toLowerCase();
          return env.notes
            .filter((n) => n.name.toLowerCase().includes(q))
            .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name, 'ru'))
            .slice(0, 8);
        },
        command: ({ editor, range, props }) => {
          editor.chain().focus().insertContentAt(range, [
            { type: 'text', text: props.name, marks: [{ type: 'link', attrs: { href: `note:${props.id}` } }] },
            { type: 'text', text: ' ' },
          ]).run();
        },
        render: () => {
          let popup: Popup | null = null;
          return {
            onStart: (p) => { popup = new Popup(); popup.update(p.items, p.clientRect?.() ?? null, (n) => p.command(n)); },
            onUpdate: (p) => popup?.update(p.items, p.clientRect?.() ?? null, (n) => p.command(n)),
            onKeyDown: ({ event }) => {
              if (event.key === 'Escape') { popup?.destroy(); popup = null; return true; }
              return popup?.key(event) ?? false;
            },
            onExit: () => { popup?.destroy(); popup = null; },
          };
        },
      }),
    ];
  },
});

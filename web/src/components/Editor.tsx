import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { EditorContent, mergeAttributes, useEditor, type Editor as TEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { Markdown } from 'tiptap-markdown';
import { resolveSrc } from '../lib/media';
import { useEditorEnv, type EditorEnv } from './EditorEnv';
import { NoteLinkSuggestion } from './noteLinkSuggestion';
import { CommentHighlights, anchorFor, commentKey, type Anchor, type AnchorItem } from './commentHighlights';

export type EditorHandle = {
  getMarkdown: () => string;
  setMarkdown: (md: string) => void;
  focus: () => void;
};

export const getMd = (ed: TEditor): string => (ed.storage as any).markdown.getMarkdown();

// Картинки хранятся в Markdown как ![](media:<id>), а показываются по адресу сервера
const MediaImage = Image.extend({
  renderHTML({ HTMLAttributes }) {
    return ['img', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, { src: resolveSrc(HTMLAttributes.src), loading: 'lazy' })];
  },
});

type Props = {
  initial: string;
  onChange?: (md: string) => void;
  /** Вызывается один раз после загрузки — с markdown в «нормализованном» виде редактора */
  onReady?: (md: string) => void;
  editable?: boolean;
  compact?: boolean;
  placeholder?: string;
  /** Подсветка прокомментированных фрагментов */
  comments?: { items: AnchorItem[]; activeId: string | null; onClick: (id: string) => void; onResolved: (found: string[]) => void };
  /** Комментировать выделенный фрагмент */
  onComment?: (anchor: Anchor) => void;
};

const imageFiles = (list: FileList | null | undefined) => [...(list ?? [])].filter((f) => f.type.startsWith('image/'));

export const Editor = forwardRef<EditorHandle, Props>(function Editor(props, ref) {
  const env = useEditorEnv();
  const envRef = useRef<EditorEnv | null>(env);
  envRef.current = env;
  const edRef = useRef<TEditor | null>(null);
  const commentsRef = useRef(props.comments);
  commentsRef.current = props.comments;
  const commentSelRef = useRef<(() => void) | null>(null);

  const insertImages = async (files: File[], pos?: number) => {
    const e = envRef.current;
    const ed = edRef.current;
    if (!e || !ed) return;
    for (const f of files) {
      try {
        e.notify(`Загружаю «${f.name}»…`);
        const id = await e.upload(f);
        const chain = ed.chain().focus();
        (pos !== undefined ? chain.insertContentAt(pos, { type: 'image', attrs: { src: `media:${id}`, alt: f.name } }) : chain.setImage({ src: `media:${id}`, alt: f.name })).run();
      } catch (err) {
        e.notify((err as Error).message, 'error');
      }
    }
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      Link.configure({ openOnClick: false, autolink: true, protocols: ['note'] }),
      MediaImage.configure({ inline: false, allowBase64: false }),
      Placeholder.configure({ placeholder: props.placeholder ?? 'Начните писать… «[[» — ссылка на запись' }),
      Markdown.configure({ html: false, tightLists: true, linkify: true, breaks: false, transformPastedText: true }),
      NoteLinkSuggestion.configure({ getEnv: () => envRef.current }),
      CommentHighlights,
    ],
    content: props.initial,
    editable: props.editable !== false,
    onUpdate: ({ editor }) => props.onChange?.(getMd(editor)),
    onCreate: ({ editor }) => props.onReady?.(getMd(editor)),
    editorProps: {
      handleClick: (_view, _pos, event) => {
        const hl = (event.target as HTMLElement).closest<HTMLElement>('[data-comment]');
        if (hl?.dataset.comment) commentsRef.current?.onClick(hl.dataset.comment);
        const a = (event.target as HTMLElement).closest('a');
        const href = a?.getAttribute('href') ?? '';
        if (href.startsWith('note:')) {
          event.preventDefault();
          envRef.current?.openNote(href.slice(5));
          return true;
        }
        if (a && (event.ctrlKey || event.metaKey || !edRef.current?.isEditable)) {
          window.open(href, '_blank', 'noopener');
          return true;
        }
        return false;
      },
      handleKeyDown: (_view, event) => {
        if ((event.ctrlKey || event.metaKey) && event.altKey && event.code === 'KeyM' && commentSelRef.current) {
          event.preventDefault();
          commentSelRef.current();
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const files = imageFiles(event.clipboardData?.files);
        if (!files.length || !edRef.current?.isEditable) return false;
        event.preventDefault();
        insertImages(files);
        return true;
      },
      handleDrop: (view, event) => {
        const files = imageFiles(event.dataTransfer?.files);
        if (!files.length || !edRef.current?.isEditable) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        insertImages(files, pos);
        return true;
      },
    },
  });
  edRef.current = editor;

  useEffect(() => {
    // без события update: смена режима — не правка текста
    editor?.setEditable(props.editable !== false, false);
  }, [editor, props.editable]);

  // Обновление подсветки комментариев
  const items = props.comments?.items;
  const activeId = props.comments?.activeId ?? null;
  useEffect(() => {
    if (!editor) return;
    const st = (editor.storage as any).commentHighlights;
    st.items = items ?? [];
    st.activeId = activeId;
    st.onResolved = (found: string[]) => commentsRef.current?.onResolved(found);
    editor.view.dispatch(editor.state.tr.setMeta(commentKey, true));
  }, [editor, items, activeId]);
  useEffect(() => {
    if (!editor || !activeId) return;
    const el = editor.view.dom.querySelector('.comment-hl.active');
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [editor, activeId]);

  const commentSelection = () => {
    const ed = edRef.current;
    if (!ed || !props.onComment) return;
    const { from, to } = ed.state.selection;
    const anchor = anchorFor(ed.state.doc, from, to);
    if (!anchor) { envRef.current?.notify('Сначала выделите фрагмент текста, который хотите прокомментировать', 'error'); return; }
    props.onComment(anchor);
  };
  commentSelRef.current = props.onComment ? commentSelection : null;

  useImperativeHandle(ref, () => ({
    getMarkdown: () => (editor ? getMd(editor) : props.initial),
    setMarkdown: (md: string) => editor?.commands.setContent(md, true),
    focus: () => editor?.commands.focus(),
  }), [editor, props.initial]);

  if (!editor) return null;
  return (
    <div className={`editor ${props.compact ? 'editor-compact' : ''} ${props.editable === false ? 'editor-readonly' : ''}`}>
      {props.editable !== false && <Toolbar editor={editor} compact={props.compact} onImages={env ? (f) => insertImages(f) : undefined} onComment={props.onComment ? commentSelection : undefined} />}
      <EditorContent editor={editor} className="editor-content prose" />
    </div>
  );
});

function Toolbar({ editor, compact, onImages, onComment }: { editor: TEditor; compact?: boolean; onImages?: (files: File[]) => void; onComment?: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const b = (label: string, title: string, active: boolean, run: () => void, cls = '') => (
    <button type="button" title={title} className={`tb-btn ${active ? 'active' : ''} ${cls}`}
      onMouseDown={(e) => e.preventDefault()} onClick={run}>{label}</button>
  );
  const c = () => editor.chain().focus();
  const setLink = () => {
    const prev = editor.getAttributes('link').href as string | undefined;
    const url = window.prompt('Адрес ссылки (пусто — убрать ссылку). Для ссылки на запись наберите в тексте «[[».', prev ?? 'https://');
    if (url === null) return;
    if (!url.trim()) c().unsetLink().run();
    else c().extendMarkRange('link').setLink({ href: url.trim() }).run();
  };
  const linkToNote = () => c().insertContent('[[').run();
  return (
    <div className="toolbar" role="toolbar">
      {!compact && <>
        {b('З1', 'Заголовок 1', editor.isActive('heading', { level: 1 }), () => c().toggleHeading({ level: 1 }).run())}
        {b('З2', 'Заголовок 2', editor.isActive('heading', { level: 2 }), () => c().toggleHeading({ level: 2 }).run())}
        {b('З3', 'Заголовок 3', editor.isActive('heading', { level: 3 }), () => c().toggleHeading({ level: 3 }).run())}
        <span className="tb-sep" />
      </>}
      {b('Ж', 'Жирный (Ctrl+B)', editor.isActive('bold'), () => c().toggleBold().run(), 'tb-bold')}
      {b('К', 'Курсив (Ctrl+I)', editor.isActive('italic'), () => c().toggleItalic().run(), 'tb-italic')}
      {b('З', 'Зачёркнутый', editor.isActive('strike'), () => c().toggleStrike().run(), 'tb-strike')}
      <span className="tb-sep" />
      {b('•', 'Маркированный список', editor.isActive('bulletList'), () => c().toggleBulletList().run())}
      {b('1.', 'Нумерованный список', editor.isActive('orderedList'), () => c().toggleOrderedList().run())}
      {b('❝', 'Цитата', editor.isActive('blockquote'), () => c().toggleBlockquote().run())}
      {!compact && b('—', 'Разделитель', false, () => c().setHorizontalRule().run())}
      <span className="tb-sep" />
      {b('[[ ]]', 'Ссылка на запись (или наберите «[[» в тексте)', false, linkToNote, 'tb-notelink')}
      {b('🔗', 'Внешняя ссылка', editor.isActive('link') && !String(editor.getAttributes('link').href).startsWith('note:'), setLink)}
      {onImages && <>
        {b('🖼', 'Картинка (можно также вставить из буфера или перетащить)', false, () => fileRef.current?.click())}
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden
          onChange={(e) => { const files = imageFiles(e.target.files); e.target.value = ''; if (files.length) onImages(files); }} />
      </>}
      {onComment && b('💬', 'Комментировать выделенный фрагмент (Ctrl+Alt+M)', false, onComment)}
      <span className="tb-sep" />
      {b('↶', 'Отменить (Ctrl+Z)', false, () => c().undo().run())}
      {b('↷', 'Повторить (Ctrl+Shift+Z)', false, () => c().redo().run())}
    </div>
  );
}

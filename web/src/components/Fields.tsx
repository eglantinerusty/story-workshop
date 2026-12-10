import { useRef, useState } from 'react';
import type { Calendar, Field, FieldType } from '../lib/types';
import { FIELD_TYPE_NAMES, emptyValue } from '../lib/types';
import { formatDay } from '../lib/calendar';
import { mediaUrl } from '../lib/media';
import { DateInput } from '../timeline/DateInput';
import { Editor } from './Editor';
import { useEditorEnv } from './EditorEnv';
import { Icon } from './Icon';
import { NotePicker } from './NotePicker';
import { Menu, Modal, PromptModal, type MenuItem } from './ui';

type Props = {
  fields: Field[];
  cal: Calendar;
  editable?: boolean;
  onChange?: (fields: Field[]) => void;
  /** Редактор привёл текст поля к своему виду — это не правка пользователя */
  onNormalize?: (fieldId: string, md: string) => void;
};

const newId = () => Math.random().toString(36).slice(2, 10);

export function FieldsBlock({ fields, cal, editable = true, onChange, onNormalize }: Props) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [rename, setRename] = useState<Field | null>(null);
  const [adding, setAdding] = useState(false);

  const set = (id: string, value: unknown) => onChange?.(fields.map((f) => (f.id === id ? { ...f, value } : f)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= fields.length) return;
    const next = [...fields];
    [next[i], next[j]] = [next[j], next[i]];
    onChange?.(next);
  };

  const shown = editable ? fields : fields.filter((f) => !isEmpty(f));
  if (!editable && shown.length === 0) return null;

  return (
    <div className="fields">
      {shown.map((f, i) => (
        <div key={f.id} className={`field-row field-${f.type}`}>
          <div className="field-label">
            <span>{f.name}</span>
            {editable && (
              <button className="icon-btn sm row-action" title="Действия с полем" onClick={(e) => setMenu({
                x: e.clientX, y: e.clientY, items: [
                  { label: 'Переименовать', onClick: () => setRename(f) },
                  { label: 'Выше', onClick: () => move(i, -1) },
                  { label: 'Ниже', onClick: () => move(i, 1) },
                  'sep',
                  { label: 'Удалить поле', danger: true, onClick: () => onChange?.(fields.filter((x) => x.id !== f.id)) },
                ],
              })}><Icon name="more" size={13} /></button>
            )}
          </div>
          <div className="field-value">
            <FieldValue field={f} cal={cal} editable={editable} onChange={(v) => set(f.id, v)} onNormalize={(md) => onNormalize?.(f.id, md)} />
          </div>
        </div>
      ))}
      {editable && (
        <button className="btn btn-sm field-add" onClick={() => setAdding(true)}><Icon name="plus" size={13} /> Поле</button>
      )}
      {menu && <Menu anchor={menu} items={menu.items} onClose={() => setMenu(null)} />}
      {rename && (
        <PromptModal title="Название поля" initial={rename.name} onClose={() => setRename(null)}
          onSubmit={(name) => onChange?.(fields.map((f) => (f.id === rename.id ? { ...f, name } : f)))} />
      )}
      {adding && <AddFieldModal onClose={() => setAdding(false)} onAdd={(name, type) => onChange?.([...fields, { id: newId(), name, type, value: emptyValue(type) }])} />}
    </div>
  );
}

export function isEmpty(f: Field) {
  const v = f.value;
  return v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

export function AddFieldModal({ onClose, onAdd }: { onClose: () => void; onAdd: (name: string, type: FieldType) => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldType>('text');
  const submit = () => { if (name.trim()) { onAdd(name.trim(), type); onClose(); } };
  return (
    <Modal title="Новое поле" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Отмена</button><button className="btn btn-primary" disabled={!name.trim()} onClick={submit}>Добавить</button></>}>
      <label className="field"><span>Название</span>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="например, Любимое оружие" />
      </label>
      <label className="field"><span>Тип</span>
        <select value={type} onChange={(e) => setType(e.target.value as FieldType)}>
          {Object.entries(FIELD_TYPE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
    </Modal>
  );
}

function FieldValue({ field, cal, editable, onChange, onNormalize }: { field: Field; cal: Calendar; editable: boolean; onChange: (v: unknown) => void; onNormalize: (md: string) => void }) {
  const v = field.value;
  switch (field.type) {
    case 'text':
      return editable ? <input className="field-input" value={v ?? ''} onChange={(e) => onChange(e.target.value)} /> : <span>{v}</span>;
    case 'number':
      return editable
        ? <input type="number" className="field-input num" value={v ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))} />
        : <span>{v}</span>;
    case 'longtext':
      return <Editor compact initial={v ?? ''} editable={editable} placeholder=" "
        onChange={onChange} onReady={(md) => { if (md !== (v ?? '')) onNormalize(md); }} />;
    case 'date':
      if (v === null || v === undefined) {
        return editable ? <button className="btn btn-sm" onClick={() => onChange(0)}>Указать дату</button> : null;
      }
      return editable ? (
        <div className="row">
          <DateInput cal={cal} value={v} onChange={onChange} />
          <span className="muted small">{formatDay(cal, v)}</span>
          <button className="icon-btn sm" title="Убрать дату" onClick={() => onChange(null)}><Icon name="close" size={12} /></button>
        </div>
      ) : <span>{formatDay(cal, v)}</span>;
    case 'list':
      return <ListValue items={v ?? []} editable={editable} onChange={onChange} />;
    case 'link':
      return <LinkValue ids={v ?? []} editable={editable} onChange={onChange} />;
    case 'image':
      return <ImageValue ids={v ?? []} editable={editable} onChange={onChange} />;
    case 'color':
      return <ColorValue colors={v ?? []} editable={editable} onChange={onChange} />;
  }
}

function ListValue({ items, editable, onChange }: { items: string[]; editable: boolean; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const add = () => {
    const t = text.trim();
    if (t && !items.includes(t)) onChange([...items, t]);
    setText('');
  };
  return (
    <div className="chips">
      {items.map((it) => (
        <span key={it} className="chip">{it}{editable && <button title="Убрать" onClick={() => onChange(items.filter((x) => x !== it))}>×</button>}</span>
      ))}
      {editable && <input className="chip-input" placeholder="добавить…" value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } }} onBlur={add} />}
    </div>
  );
}

function LinkValue({ ids, editable, onChange }: { ids: string[]; editable: boolean; onChange: (v: string[]) => void }) {
  const env = useEditorEnv();
  const [picking, setPicking] = useState(false);
  const byId = new Map(env?.notes.map((n) => [n.id, n]) ?? []);
  return (
    <div>
      <div className="chips">
        {ids.map((id) => {
          const n = byId.get(id);
          return (
            <span key={id} className={`chip chip-link ${n ? '' : 'missing'}`}>
              <button className="chip-main" title={n?.path} onClick={() => env?.openNote(id)}>{n?.name ?? '(запись удалена)'}</button>
              {editable && <button title="Убрать" onClick={() => onChange(ids.filter((x) => x !== id))}>×</button>}
            </span>
          );
        })}
        {editable && <button className="btn btn-sm" onClick={() => setPicking((p) => !p)}><Icon name="plus" size={12} /> запись</button>}
      </div>
      {picking && <NotePicker exclude={ids} onClose={() => setPicking(false)} onPick={(id) => { onChange([...ids, id]); setPicking(false); }} />}
    </div>
  );
}

function ImageValue({ ids, editable, onChange }: { ids: string[]; editable: boolean; onChange: (v: string[]) => void }) {
  const env = useEditorEnv();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(0);
  const [view, setView] = useState<number | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;

  const upload = async (files: File[]) => {
    if (!env) return;
    setBusy((b) => b + files.length);
    for (const f of files) {
      try {
        const id = await env.upload(f);
        onChange([...idsRef.current, id]);
        idsRef.current = [...idsRef.current, id];
      } catch (e) {
        env.notify((e as Error).message, 'error');
      } finally {
        setBusy((b) => b - 1);
      }
    }
  };

  return (
    <div className="gallery" onDragOver={(e) => editable && e.preventDefault()}
      onDrop={(e) => { if (!editable) return; e.preventDefault(); upload([...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'))); }}>
      {ids.map((id, i) => (
        <div key={id} className="thumb">
          <button className="thumb-img" onClick={() => setView(i)} title="Открыть">
            <img src={mediaUrl(id, true)} alt="" loading="lazy" />
          </button>
          {editable && <button className="thumb-del" title="Убрать" onClick={() => onChange(ids.filter((x) => x !== id))}>×</button>}
        </div>
      ))}
      {Array.from({ length: busy }, (_, i) => <div key={`b${i}`} className="thumb thumb-busy">загрузка…</div>)}
      {editable && (
        <>
          <button className="thumb thumb-add" onClick={() => fileRef.current?.click()} title="Добавить картинки (можно перетащить сюда)">
            <Icon name="image" size={20} /><span className="small">добавить</span>
          </button>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden
            onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; upload(files); }} />
        </>
      )}
      {view !== null && ids[view] && <Lightbox ids={ids} index={view} onIndex={setView} onClose={() => setView(null)} />}
    </div>
  );
}

export function Lightbox({ ids, index, onIndex, onClose }: { ids: string[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  return (
    <div className="lightbox" onClick={onClose} onKeyDown={(e) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') onIndex((index + 1) % ids.length);
      if (e.key === 'ArrowLeft') onIndex((index - 1 + ids.length) % ids.length);
    }} tabIndex={-1} ref={(el) => el?.focus()}>
      <img src={mediaUrl(ids[index])} alt="" onClick={(e) => e.stopPropagation()} />
      {ids.length > 1 && <div className="lightbox-count">{index + 1} / {ids.length} · ← → для листания</div>}
      <a className="lightbox-open" href={mediaUrl(ids[index])} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()}>Открыть в новой вкладке</a>
    </div>
  );
}

function ColorValue({ colors, editable, onChange }: { colors: string[]; editable: boolean; onChange: (v: string[]) => void }) {
  return (
    <div className="palette">
      {colors.map((c, i) => (
        <div key={i} className="palette-item">
          {editable
            ? <input type="color" value={c} onChange={(e) => onChange(colors.map((x, j) => (j === i ? e.target.value : x)))} title={c} />
            : <span className="palette-swatch" style={{ background: c }} title={c} />}
          <span className="small muted">{c}</span>
          {editable && <button className="icon-btn sm" title="Убрать" onClick={() => onChange(colors.filter((_, j) => j !== i))}><Icon name="close" size={11} /></button>}
        </div>
      ))}
      {editable && <button className="btn btn-sm" onClick={() => onChange([...colors, '#8a5a2b'])}><Icon name="plus" size={12} /> цвет</button>}
    </div>
  );
}

// ---------- Теги ----------
export function TagsInput({ tags, all, editable = true, onChange, onTagClick }: { tags: string[]; all: string[]; editable?: boolean; onChange?: (t: string[]) => void; onTagClick?: (t: string) => void }) {
  const [text, setText] = useState('');
  const listId = useRef(`tags-${Math.random().toString(36).slice(2)}`).current;
  const add = () => {
    const t = text.trim().replace(/^#/, '');
    if (t && !tags.some((x) => x.toLowerCase() === t.toLowerCase())) onChange?.([...tags, t]);
    setText('');
  };
  if (!editable && !tags.length) return null;
  return (
    <div className="chips tags">
      <Icon name="tag" size={14} className="muted" />
      {tags.map((t) => (
        <span key={t} className="chip chip-tag">
          <button className="chip-main" onClick={() => onTagClick?.(t)} title="Все записи с этим тегом">#{t}</button>
          {editable && <button title="Убрать тег" onClick={() => onChange?.(tags.filter((x) => x !== t))}>×</button>}
        </span>
      ))}
      {editable && <>
        <input className="chip-input" list={listId} placeholder={tags.length ? '' : 'добавить тег…'} value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } }} onBlur={add} />
        <datalist id={listId}>{all.filter((t) => !tags.includes(t)).map((t) => <option key={t} value={t} />)}</datalist>
      </>}
    </div>
  );
}

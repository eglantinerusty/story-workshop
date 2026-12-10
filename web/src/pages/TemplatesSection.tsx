import { useState } from 'react';
import { api } from '../lib/api';
import type { FieldDef, FieldType, Template } from '../lib/types';
import { FIELD_TYPE_NAMES } from '../lib/types';
import { useProject } from './ProjectLayout';
import { Editor } from '../components/Editor';
import { Icon } from '../components/Icon';
import { useConfirm, useToast } from '../components/ui';

const newId = () => Math.random().toString(36).slice(2, 10);

export function TemplatesSection() {
  const { project, templates, reloadTemplates } = useProject();
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<(Omit<Template, 'updatedAt'> & { isNew?: boolean }) | null>(null);
  const [saving, setSaving] = useState(false);
  const [bodyKey, setBodyKey] = useState(0);

  const startNew = () => { setEditing({ id: '', name: 'Новый шаблон', fields: [], body: '', isNew: true }); setBodyKey((k) => k + 1); };
  const startEdit = (t: Template) => { setEditing({ ...t, fields: t.fields.map((f) => ({ ...f })) }); setBodyKey((k) => k + 1); };

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    try {
      const body = { name: editing.name, fields: editing.fields, body: editing.body };
      if (editing.isNew) await api.post(`/projects/${project.id}/templates`, body);
      else await api.put(`/templates/${editing.id}`, body);
      await reloadTemplates();
      toast('Шаблон сохранён');
      setEditing(null);
    } catch (e) { toast((e as Error).message, 'error'); } finally { setSaving(false); }
  };

  const remove = async (t: Template) => {
    if (!(await confirm({ title: 'Удалить шаблон?', text: <p>Шаблон «{t.name}» будет удалён. Записи, созданные по нему, не изменятся.</p>, ok: 'Удалить', danger: true }))) return;
    try { await api.del(`/templates/${t.id}`); await reloadTemplates(); setEditing(null); } catch (e) { toast((e as Error).message, 'error'); }
  };

  const setField = (i: number, patch: Partial<FieldDef>) =>
    editing && setEditing({ ...editing, fields: editing.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const moveField = (i: number, d: number) => {
    if (!editing) return;
    const j = i + d;
    if (j < 0 || j >= editing.fields.length) return;
    const fields = [...editing.fields];
    [fields[i], fields[j]] = [fields[j], fields[i]];
    setEditing({ ...editing, fields });
  };

  return (
    <section className="card">
      <h2>Шаблоны записей</h2>
      <p className="muted small">Шаблон задаёт набор полей и начальный текст новой записи. У уже созданных записей свои копии полей — их можно менять независимо.</p>
      <div className="tpl-list">
        {templates.map((t) => (
          <button key={t.id} className={`btn ${editing?.id === t.id ? 'active' : ''}`} onClick={() => startEdit(t)}>
            <Icon name="template" size={14} /> {t.name} <span className="muted small">· {t.fields.length} полей</span>
          </button>
        ))}
        <button className="btn" onClick={startNew}><Icon name="plus" size={14} /> Новый шаблон</button>
      </div>

      {editing && (
        <div className="tpl-editor">
          <label className="field"><span>Название шаблона</span>
            <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          </label>
          <h3>Поля</h3>
          {editing.fields.length === 0 && <p className="muted small">Пока нет полей.</p>}
          <table className="cal-table">
            <tbody>
              {editing.fields.map((f, i) => (
                <tr key={f.id}>
                  <td><input value={f.name} onChange={(e) => setField(i, { name: e.target.value })} aria-label="Название поля" /></td>
                  <td>
                    <select value={f.type} onChange={(e) => setField(i, { type: e.target.value as FieldType })} aria-label="Тип поля">
                      {Object.entries(FIELD_TYPE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </td>
                  <td className="nowrap">
                    <button className="icon-btn sm" title="Выше" onClick={() => moveField(i, -1)}><Icon name="up" size={14} /></button>
                    <button className="icon-btn sm" title="Ниже" onClick={() => moveField(i, 1)}><Icon name="down" size={14} /></button>
                    <button className="icon-btn sm" title="Удалить поле" onClick={() => setEditing({ ...editing, fields: editing.fields.filter((_, j) => j !== i) })}><Icon name="close" size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn btn-sm" onClick={() => setEditing({ ...editing, fields: [...editing.fields, { id: newId(), name: 'Новое поле', type: 'text' }] })}>
            <Icon name="plus" size={14} /> Поле
          </button>
          <h3>Начальный текст</h3>
          <Editor key={bodyKey} compact initial={editing.body} placeholder="Например, заголовки разделов, которые стоит заполнить…"
            onChange={(body) => setEditing((e) => e && { ...e, body })} />
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-primary" disabled={saving || !editing.name.trim()} onClick={save}>Сохранить шаблон</button>
            <button className="btn" onClick={() => setEditing(null)}>Отмена</button>
            <span className="spacer" />
            {!editing.isNew && <button className="btn btn-danger-ghost" onClick={() => remove(editing as Template)}>Удалить шаблон</button>}
          </div>
        </div>
      )}
    </section>
  );
}

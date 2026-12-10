import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

// ---------- Модальное окно ----------
export function Modal(props: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.wide ? 'modal-wide' : ''}`} role="dialog" aria-label={props.title}>
        <div className="modal-head">
          <h2>{props.title}</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Закрыть"><Icon name="close" /></button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}

// ---------- Подтверждение ----------
type ConfirmOpts = { title: string; text?: ReactNode; ok?: string; danger?: boolean };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), []);
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      {state && (
        <Modal
          title={state.title}
          onClose={() => close(false)}
          footer={
            <>
              <button className="btn" onClick={() => close(false)}>Отмена</button>
              <button className={`btn ${state.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus onClick={() => close(true)}>
                {state.ok ?? 'Да'}
              </button>
            </>
          }
        >
          {state.text}
        </Modal>
      )}
    </ConfirmCtx.Provider>
  );
}

// ---------- Уведомления ----------
type Toast = { id: number; text: string; kind: 'info' | 'error' };
const ToastCtx = createContext<(text: string, kind?: Toast['kind']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, kind: Toast['kind'] = 'info') => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- Выпадающее меню ----------
export type MenuItem = { label: string; onClick: () => void; danger?: boolean } | 'sep';

export function Menu({ items, onClose, anchor }: { items: MenuItem[]; onClose: () => void; anchor: { x: number; y: number } }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    setTimeout(() => window.addEventListener('pointerdown', onDown));
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  const x = Math.max(8, Math.min(anchor.x, window.innerWidth - 220));
  const y = Math.max(8, Math.min(anchor.y, window.innerHeight - items.length * 40 - 16));
  return (
    <div className="menu" ref={ref} style={{ left: x, top: y }} role="menu">
      {items.map((it, i) =>
        it === 'sep' ? <div key={i} className="menu-sep" /> : (
          <button key={i} role="menuitem" className={`menu-item ${it.danger ? 'danger' : ''}`}
            onClick={() => { onClose(); it.onClick(); }}>
            {it.label}
          </button>
        ),
      )}
    </div>
  );
}

// ---------- Ввод текста в модальном окне ----------
export function PromptModal(props: { title: string; label?: string; initial?: string; ok?: string; onSubmit: (v: string) => Promise<void> | void; onClose: () => void }) {
  const [value, setValue] = useState(props.initial ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (!value.trim()) return;
    setBusy(true);
    setError('');
    try {
      await props.onSubmit(value.trim());
      props.onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={props.title} onClose={props.onClose}
      footer={<>
        <button className="btn" onClick={props.onClose}>Отмена</button>
        <button className="btn btn-primary" disabled={busy || !value.trim()} onClick={submit}>{props.ok ?? 'Готово'}</button>
      </>}>
      <label className="field">
        {props.label && <span>{props.label}</span>}
        <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      </label>
      {error && <p className="error-text">{error}</p>}
    </Modal>
  );
}

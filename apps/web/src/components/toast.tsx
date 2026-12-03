/**
 * Короткие уведомления об исходе действия (указания дизайнера §5).
 *
 * Своего примитива в проекте не было, библиотеку ради него не тащим.
 * Провайдер живёт в `Layout` вне `.route-enter`: уведомление «Заявка удалена»
 * обязано пережить переход из карточки в очередь, а `position: fixed` внутри
 * блока с `transform` считался бы от блока, а не от окна.
 *
 * Успех исчезает сам (6 с, с действием 10 с; таймер стоит, пока указатель или
 * фокус внутри). Ошибка не исчезает: её закрывают. Полный отчёт с неудачами
 * идёт не сюда, а постоянным блоком на странице: его нужно прочитать, а не
 * поймать за шесть секунд.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';

export interface ToastOptions {
  tone: 'success' | 'error';
  text: string;
  action?: { label: string; onClick: () => void };
}

interface ToastItem extends ToastOptions {
  id: number;
}

interface ToastContextValue {
  show: (options: ToastOptions) => void;
}

const MAX_TOASTS = 3;
const SUCCESS_MS = 6000;
const ACTION_MS = 10000;

const ToastContext = createContext<ToastContextValue | null>(null);

/** Без провайдера (отдельный экран в тесте) уведомление просто не показывается. */
const NOOP: ToastContextValue = { show: () => undefined };

export function useToast(): ToastContextValue {
  return useContext(ToastContext) ?? NOOP;
}

export function ToastProvider({ children }: { children: ReactNode }): JSX.Element {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const show = useCallback((options: ToastOptions) => {
    const id = nextId.current++;
    // Новый сверху, старейший уходит.
    setItems((current) => [{ ...options, id }, ...current].slice(0, MAX_TOASTS));
  }, []);

  const value = useMemo(() => ({ show }), [show]);
  const success = items.filter((item) => item.tone === 'success');
  const errors = items.filter((item) => item.tone === 'error');

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* Области вставляются вместе с первым уведомлением: пустой `status`
          и `alert` на каждой странице путали бы и программу чтения, и поиск
          по ролям. Вставленный с текстом `alert` и `status` объявляется. */}
      {items.length > 0 ? (
        <div className="toast-region">
          {success.length > 0 ? (
            <div role="status" aria-live="polite" className="toast-stack">
              {success.map((item) => (
                <Toast key={item.id} item={item} onDismiss={dismiss} />
              ))}
            </div>
          ) : null}
          {errors.length > 0 ? (
            <div role="alert" className="toast-stack">
              {errors.map((item) => (
                <Toast key={item.id} item={item} onDismiss={dismiss} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </ToastContext.Provider>
  );
}

function Toast({
  item,
  onDismiss,
}: {
  item: ToastItem;
  onDismiss: (id: number) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (item.tone === 'error' || paused) return;
    const timer = window.setTimeout(() => onDismiss(item.id), item.action ? ACTION_MS : SUCCESS_MS);
    return () => window.clearTimeout(timer);
  }, [item, paused, onDismiss]);

  return (
    <div
      className="toast on-dark"
      data-tone={item.tone}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      {item.tone === 'success' ? <Icon name="check" className="mt-0.5 text-ink-50" /> : null}
      <p className="min-w-0 flex-1 self-center">{item.text}</p>
      {item.action ? (
        <button
          type="button"
          className="touch-target shrink-0 px-2 font-semibold text-ink-50 underline underline-offset-4"
          onClick={() => {
            item.action?.onClick();
            onDismiss(item.id);
          }}
        >
          {item.action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="toast-close"
        aria-label={t('toast.close')}
        title={t('toast.close')}
        onClick={() => onDismiss(item.id)}
      >
        <Icon name="x" />
      </button>
    </div>
  );
}

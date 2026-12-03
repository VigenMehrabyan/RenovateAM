/**
 * Диалог подтверждения (указания дизайнера §2, К-П2.16, К-П2.17).
 *
 * Нативный `<dialog>` и `showModal()`: верхний слой, затемнение, остальная
 * страница инертна, фокус не уходит наружу. Где `showModal` нет (старый
 * браузер, jsdom), диалог открывается атрибутом `open`.
 *
 *  - При открытии фокус на «Отмена» (необратимое действие) или на
 *    подтверждении (обратимое, архив).
 *  - Escape закрывает, кроме времени выполнения запроса. Клик по
 *    затемнению не закрывает: действие необратимо.
 *  - При закрытии фокус возвращается на кнопку, которая открыла диалог;
 *    если её уже нет (выбор снят), на заголовок страницы.
 *  - Если задан `requireCount`, подтверждение включается только после ввода
 *    этого числа в поле (порог и режим «все по фильтру» решает страница).
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, TextInput } from '@/components/ui';
import { parseTypedCount } from './typed-count';

export interface ConfirmDialogProps {
  title: string;
  /** Главное предупреждение: на него ссылается `aria-describedby`. */
  warning?: ReactNode;
  /** Состав: разбивка по статусам, выделенные записи. */
  children?: ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  tone: 'danger' | 'neutral';
  /** Число, которое нужно ввести; `null`: поле не нужно. */
  requireCount: number | null;
  /** Подпись поля ввода числа. */
  typeLabel?: string;
  pending: boolean;
  /** Подтверждение недоступно, пока грузится состав. */
  loading?: boolean;
  error?: string | null;
  /** Состав изменился: предупреждение над составом. */
  notice?: string | null;
  /** Меняется, когда введённое число нужно очистить (состав изменился). */
  resetKey?: string | number;
  /**
   * Куда фокус при открытии. По умолчанию из `tone`: «Отмена» у опасного,
   * подтверждение у обратимого. `cancel` нужен обратимому действию с
   * последствиями (новый пароль сотрудника, К-В.1), `field` первому полю
   * внутри диалога (выбор новой роли).
   */
  initialFocus?: 'cancel' | 'confirm' | 'field';
  /** Подтверждение недоступно по условию страницы (роль не выбрана). */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Фокус после закрытия: туда, откуда открыли, или на заголовок страницы. */
function restoreFocus(opener: Element | null): void {
  if (opener instanceof HTMLElement && opener.isConnected && !opener.hasAttribute('disabled')) {
    opener.focus();
    return;
  }
  document.querySelector<HTMLElement>('main h1')?.focus();
}

export function ConfirmDialog({
  title,
  warning,
  children,
  confirmLabel,
  pendingLabel,
  tone,
  requireCount,
  typeLabel,
  pending,
  loading = false,
  error = null,
  notice = null,
  resetKey,
  initialFocus,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps): JSX.Element {
  const { t } = useTranslation();
  const ids = useId();
  const titleId = `${ids}-title`;
  const warningId = `${ids}-warning`;
  const fieldId = `${ids}-count`;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  /** `resetKey` при открытии: фокус в поле только при его смене, не при открытии. */
  const openedWith = useRef(resetKey);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    const focusTo = initialFocus ?? (tone === 'danger' ? 'cancel' : 'confirm');
    if (focusTo === 'field') {
      dialog
        .querySelector<HTMLElement>('.confirm-dialog-body select, .confirm-dialog-body input')
        ?.focus();
    } else {
      (focusTo === 'cancel' ? cancelRef.current : confirmRef.current)?.focus();
    }
    return () => {
      if (typeof dialog.close === 'function' && dialog.open) dialog.close();
      restoreFocus(opener);
    };
    // Открытие и закрытие ровно один раз: на монтировании и размонтировании.
  }, []);

  // Видимая высота с экранной клавиатурой (iOS не меняет `dvh`): кнопки
  // диалога остаются над клавиатурой.
  useEffect(() => {
    const viewport = window.visualViewport;
    const dialog = dialogRef.current;
    if (!viewport || !dialog) return;
    const apply = (): void => {
      dialog.style.setProperty('--dialog-viewport-height', `${Math.round(viewport.height)}px`);
    };
    apply();
    viewport.addEventListener('resize', apply);
    return () => viewport.removeEventListener('resize', apply);
  }, []);

  // Состав изменился (409 SELECTION_CHANGED или предпросмотр с другим
  // числом): число вводится заново, фокус в поле. При открытии фокус остаётся
  // на «Отмена»: сравнение с прежним ключом, а не флаг первого запуска,
  // поэтому двойной запуск эффектов в StrictMode его не уводит.
  useEffect(() => {
    if (resetKey === openedWith.current) return;
    openedWith.current = resetKey;
    setTyped('');
    if (requireCount !== null) fieldRef.current?.focus();
  }, [resetKey]);

  const typedValue = parseTypedCount(typed);
  const countOk = requireCount === null || typedValue === requireCount;
  const canConfirm = countOk && !pending && !loading && !confirmDisabled;
  const hintId = `${fieldId}-hint`;

  // Двойное нажатие держит замок в `useBulkConfirm`, у самого запроса:
  // второй замок здесь был бы лишним.
  const confirm = (): void => {
    if (!canConfirm) return;
    onConfirm();
  };

  return (
    <dialog
      ref={dialogRef}
      className="confirm-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={warning ? warningId : undefined}
      onCancel={(event) => {
        // Escape. Закрываем сами, а не браузер: во время запроса нельзя.
        event.preventDefault();
        if (!pending) onCancel();
      }}
    >
      <div className="confirm-dialog-body">
        <h2 id={titleId} className="text-lg font-semibold text-ink-900 sm:text-xl">
          {title}
        </h2>

        {warning ? (
          <div id={warningId} className="mt-3">
            {warning}
          </div>
        ) : null}

        {notice ? (
          <Alert tone="warning" className="mt-3">
            {notice}
          </Alert>
        ) : null}

        {children}

        {requireCount !== null ? (
          <div className="mt-4">
            <label className="field-label" htmlFor={fieldId}>
              {typeLabel}
            </label>
            <TextInput
              ref={fieldRef}
              id={fieldId}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              enterKeyHint="done"
              className="sm:max-w-[12rem]"
              value={typed}
              disabled={pending}
              aria-describedby={countOk ? undefined : hintId}
              onChange={(event) => setTyped(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  confirm();
                }
              }}
            />
            {countOk ? null : (
              <p id={hintId} className="mt-1 text-sm text-ink-600">
                {typed.trim() === ''
                  ? t('admin.confirm.typeHint', { count: requireCount })
                  : t('admin.confirm.typeMismatch')}
              </p>
            )}
          </div>
        ) : null}

        {error ? (
          <Alert tone="danger" className="mt-4" title={t('errors.title')}>
            {error}
          </Alert>
        ) : null}
      </div>

      <div className="confirm-dialog-actions">
        {/* Внутренняя сетка: обе кнопки шириной большей из подписей. */}
        <div className="confirm-dialog-buttons">
          <Button
            ref={cancelRef}
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={onCancel}
          >
            {t('common.cancel')}
          </Button>
          <Button
            ref={confirmRef}
            type="button"
            variant={tone === 'danger' ? 'dangerSolid' : 'primary'}
            disabled={!canConfirm}
            aria-busy={pending ? 'true' : undefined}
            onClick={confirm}
          >
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

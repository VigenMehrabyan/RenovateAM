/**
 * Ход подтверждения массовой операции, общий для заявок и лидов (К-П4.1).
 *
 *  - Ожидаемое число M в режиме «все по фильтру» уходит на сервер вместе с
 *    фильтром. Если состав изменился, сервер отвечает `409 SELECTION_CHANGED`
 *    с новым числом в `details`: диалог показывает его, заново запрашивает
 *    состав и требует подтвердить ещё раз (К-П2.26). Если предпросмотр уже
 *    при открытии показал другое число, ждать отказа сервера незачем.
 *  - `SELECTION_TOO_LARGE`: текст «сузьте фильтры» с числами из `details`.
 *  - Любая другая ошибка: текст по коду в диалоге, диалог не закрывается,
 *    выбор сохраняется, страница перезапрашивает список (К-П2.35).
 *  - Пока запрос идёт, второй не уходит (К-П2.34): синхронный замок, а не
 *    только `disabled`, которое появляется лишь после перерисовки.
 */
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BULK_MAX_BY_FILTER } from '@/lib/api-types';
import type { BulkReport } from '@/lib/api-types';
import { ApiError } from '@/lib/http';
import { useErrorMessage } from '@/lib/use-error-message';

function detailValue(error: ApiError, field: string): number | undefined {
  return error.details.find((detail) => detail.field === field)?.value;
}

export interface BulkConfirm {
  /** Сколько записей затронет операция (M в режиме фильтра, N по `ids`). */
  expected: number;
  notice: string | null;
  error: string | null;
  pending: boolean;
  /** Меняется, когда состав нужно запросить заново. */
  previewKey: number;
  /** Меняется, когда введённое число нужно очистить. */
  resetKey: number;
  overLimit: boolean;
  /** Предпросмотр принёс число: в режиме фильтра оно становится ожидаемым. */
  syncTotal: (total: number) => void;
  confirm: () => Promise<void>;
}

export function useBulkConfirm({
  allMatching,
  initialExpected,
  submit,
  onDone,
  onFailed,
}: {
  allMatching: boolean;
  initialExpected: number;
  /** Отправляет операцию с текущим ожидаемым числом. */
  submit: (expected: number) => Promise<BulkReport>;
  onDone: (report: BulkReport) => void;
  /** Операция отклонена целиком: страница перезапрашивает список. */
  onFailed?: () => void;
}): BulkConfirm {
  const { t } = useTranslation();
  const toMessage = useErrorMessage();
  const [expected, setExpected] = useState(initialExpected);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);
  const [resetKey, setResetKey] = useState(0);
  const lock = useRef(false);

  const changedTo = useCallback(
    (total: number, before: number) => {
      setNotice(t('admin.confirm.selectionChanged', { total, expected: before }));
      setExpected(total);
      setResetKey((key) => key + 1);
    },
    [t],
  );

  const syncTotal = useCallback(
    (total: number) => {
      if (allMatching && total !== expected) changedTo(total, expected);
    },
    [allMatching, expected, changedTo],
  );

  const confirm = useCallback(async () => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      const report = await submit(expected);
      onDone(report);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'SELECTION_CHANGED') {
        const total = detailValue(caught, 'total');
        if (total !== undefined) changedTo(total, expected);
        else setError(toMessage(caught));
        setPreviewKey((key) => key + 1);
      } else if (caught instanceof ApiError && caught.code === 'SELECTION_TOO_LARGE') {
        setError(
          t('admin.selection.overLimit', {
            total: detailValue(caught, 'total') ?? expected,
            limit: detailValue(caught, 'limit') ?? BULK_MAX_BY_FILTER,
          }),
        );
      } else {
        setError(toMessage(caught));
      }
      onFailed?.();
    } finally {
      lock.current = false;
      setPending(false);
    }
  }, [submit, expected, onDone, onFailed, changedTo, toMessage, t]);

  return {
    expected,
    notice,
    error,
    pending,
    previewKey,
    resetKey,
    overLimit: allMatching && expected > BULK_MAX_BY_FILTER,
    syncTotal,
    confirm,
  };
}

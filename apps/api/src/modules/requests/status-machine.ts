import { DEFAULT_ROLE_PERMISSIONS, permissionsForRole } from '@common/auth/permissions';
import { RequestStatus, UserRole } from '@db/enums';

/**
 * Статусная машина заявки (docs/ARCHITECTURE.md §8).
 *
 * Чистый модуль без зависимостей: матрица переходов и правило актора
 * проверяются юнит-тестами без БД и без DI.
 */
export const TRANSITIONS: Readonly<Record<RequestStatus, readonly RequestStatus[]>> = {
  [RequestStatus.NEW]: [RequestStatus.IN_PROGRESS, RequestStatus.NEEDS_INFO],
  [RequestStatus.IN_PROGRESS]: [RequestStatus.NEEDS_INFO, RequestStatus.QUOTE_READY],
  [RequestStatus.NEEDS_INFO]: [RequestStatus.IN_PROGRESS, RequestStatus.QUOTE_READY],
  [RequestStatus.QUOTE_READY]: [
    RequestStatus.ACCEPTED,
    RequestStatus.REJECTED,
    RequestStatus.NEEDS_INFO,
  ],
  [RequestStatus.ACCEPTED]: [],
  [RequestStatus.REJECTED]: [],
};

/** Статусы, в которых заявка считается активной (инвариант «одна активная»). */
export const ACTIVE_STATUSES: readonly RequestStatus[] = [
  RequestStatus.NEW,
  RequestStatus.IN_PROGRESS,
  RequestStatus.NEEDS_INFO,
  RequestStatus.QUOTE_READY,
];

/**
 * Статусы, в которых ход за клиентом: смета ждёт решения либо сметчику нужны
 * данные. Такие заявки всплывают в начало списка кабинета — клиент открывает
 * кабинет, чтобы узнать, что от него требуется, а не чтобы читать архив.
 */
export const CLIENT_ATTENTION_STATUSES: readonly RequestStatus[] = [
  RequestStatus.QUOTE_READY,
  RequestStatus.NEEDS_INFO,
];

/** Терминальные статусы: решение необратимо. */
export const TERMINAL_STATUSES: readonly RequestStatus[] = [
  RequestStatus.ACCEPTED,
  RequestStatus.REJECTED,
];

/** Переходы, которые делает ТОЛЬКО клиент-владелец: это его решение. */
export const CLIENT_ONLY_TRANSITIONS: readonly RequestStatus[] = [
  RequestStatus.ACCEPTED,
  RequestStatus.REJECTED,
];

/**
 * Кто переводит заявку:
 * - CLIENT_OWNER: клиент-владелец, только своё решение по смете;
 * - STAFF: сотрудник с правом requests.status.change, строго по графу;
 * - ADMIN_ANY: с правом requests.status.change_any, любой статус из любого
 *   (решение заказчика 7а.4), с обязательным комментарием там, где админ
 *   решает за клиента или отменяет его решение.
 */
export type TransitionActor = 'CLIENT_OWNER' | 'STAFF' | 'ADMIN_ANY';

export type TransitionCheck =
  | { allowed: true }
  | { allowed: false; reason: 'INVALID_TRANSITION' | 'WRONG_ACTOR' | 'COMMENT_REQUIRED' };

/** Допустим ли переход по матрице (без учёта актора). */
export function canTransition(from: RequestStatus, to: RequestStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Роль сотрудника: у неё есть вход в админку.
 *
 * Выражено правом, а не сравнением с ESTIMATOR и ADMIN (К-П5.3). Сервисы
 * эту функцию больше не вызывают, они спрашивают права актора; она
 * осталась для таблицы ролей в тестах статусной машины.
 */
export function isStaffRole(role: UserRole): boolean {
  return permissionsForRole(DEFAULT_ROLE_PERMISSIONS, role).includes('admin.access');
}

/**
 * Переход сделан «вручную»: обычному сотруднику он не разрешён (вне графа
 * либо решение за клиента). Такая запись журнала помечается is_manual и
 * дублируется в журнал действий администратора.
 */
export function isManualTransition(from: RequestStatus, to: RequestStatus): boolean {
  return !canTransition(from, to) || CLIENT_ONLY_TRANSITIONS.includes(to);
}

/** Переход администратора без графа: комментарий нужен там, где решается за клиента. */
function checkAdminAny(params: {
  from: RequestStatus;
  to: RequestStatus;
  comment?: string | null;
}): TransitionCheck {
  if (params.from === params.to) return { allowed: false, reason: 'INVALID_TRANSITION' };
  const needsComment =
    params.to === RequestStatus.NEEDS_INFO ||
    TERMINAL_STATUSES.includes(params.to) ||
    TERMINAL_STATUSES.includes(params.from);
  if (needsComment && !params.comment?.trim()) {
    return { allowed: false, reason: 'COMMENT_REQUIRED' };
  }
  return { allowed: true };
}

/**
 * Полная проверка перехода: матрица, актор и обязательность комментария.
 *
 * - ACCEPTED / REJECTED делает только клиент-владелец;
 * - все остальные переходы — только сотрудник;
 * - переход в NEEDS_INFO требует комментария (он уходит клиенту письмом);
 * - ADMIN_ANY: любой статус, кроме текущего; комментарий обязателен для
 *   NEEDS_INFO, ACCEPTED, REJECTED и для любого выхода из ACCEPTED/REJECTED.
 *   Условие «смета есть» для QUOTE_READY проверяет сервис для всех.
 */
export function checkTransition(params: {
  from: RequestStatus;
  to: RequestStatus;
  actor: TransitionActor;
  comment?: string | null;
}): TransitionCheck {
  if (params.actor === 'ADMIN_ANY') return checkAdminAny(params);

  if (!canTransition(params.from, params.to)) {
    return { allowed: false, reason: 'INVALID_TRANSITION' };
  }

  const clientOnly = CLIENT_ONLY_TRANSITIONS.includes(params.to);
  if (clientOnly && params.actor !== 'CLIENT_OWNER') {
    return { allowed: false, reason: 'WRONG_ACTOR' };
  }
  if (!clientOnly && params.actor !== 'STAFF') {
    return { allowed: false, reason: 'WRONG_ACTOR' };
  }

  if (params.to === RequestStatus.NEEDS_INFO && !params.comment?.trim()) {
    return { allowed: false, reason: 'COMMENT_REQUIRED' };
  }

  return { allowed: true };
}

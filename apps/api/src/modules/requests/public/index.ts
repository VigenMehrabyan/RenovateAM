import type { BulkAction, BulkReport } from '@common/bulk/bulk';
import type { Actor } from '@common/types/auth-user';
import type { DecisionResult, RejectionReason, RequestStatus, UserRole } from '@db/enums';
import type { FileMeta } from '@modules/files/public';
import type { QuickEstimateView } from '@modules/pricing/public';

/** DI-токен публичного сервиса модуля requests. */
export const REQUESTS_PUBLIC_SERVICE = 'REQUESTS_PUBLIC_SERVICE';

/** Смета в том виде, в каком её видит клиент: ключа в хранилище здесь нет. */
export interface RequestQuoteView {
  id: string;
  totalAmount: number;
  createdAt: string;
}

/** Смета вместе с ключом файла — для выдачи подписанной ссылки. */
export interface RequestQuoteWithKey extends RequestQuoteView {
  fileKey: string;
}

/** Откуда в заявке взялся файл. */
export type RequestFileSource =
  /** Приложен к самой заявке при отправке. */
  | 'REQUEST'
  /** Дослан сообщением в обсуждении. */
  | 'DISCUSSION';

/**
 * Файл заявки с пометкой происхождения. Файлы из переписки попадают в общий
 * список файлов заявки: искать вложение по ленте клиент не должен.
 */
export interface RequestFileView extends FileMeta {
  source: RequestFileSource;
}

/**
 * Автор сообщения. Роль — снимок на момент написания, а не текущая роль
 * учётной записи: сотрудник может уволиться или сменить роль, а лента
 * обязана остаться читаемой.
 */
export interface CommentAuthorView {
  /** null, если учётная запись удалена. */
  id: string | null;
  /** null, если учётной записи больше нет: остаётся роль и дата. */
  name: string | null;
  /** Клиенту-владельцу SUPER_ADMIN приходит как ADMIN (К-З.8). */
  role: UserRole;
}

/** Сообщение обсуждения. Неизменяемо: правок и удалений нет. */
export interface CommentView {
  id: string;
  author: CommentAuthorView;
  text: string;
  createdAt: string;
  /** Вложения сообщения. Они же видны в общем списке файлов заявки. */
  files: FileMeta[];
}

export interface RequestDecisionView {
  result: DecisionResult;
  reason: RejectionReason | null;
  comment: string | null;
  createdAt: string;
}

export interface RequestView {
  id: string;
  number: number;
  userId: string;
  status: RequestStatus;
  /** Адрес объекта. Принадлежит заявке: объектов у клиента может быть несколько. */
  address: string;
  needsManual: boolean;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
  estimate: QuickEstimateView | null;
  files: RequestFileView[];
  /** Актуальная смета. Клиент видит её у себя, а не только сметчик в админке. */
  quote: RequestQuoteView | null;
  decision: RequestDecisionView | null;
}

export interface StatusLogView {
  id: string;
  fromStatus: RequestStatus | null;
  toStatus: RequestStatus;
  actorId: string | null;
  /** ФИО автора перехода. Только сотруднику; клиенту всегда null (К-П3.8). */
  actorName: string | null;
  /** Автор удалён (мягко). Только сотруднику; клиенту всегда false (К-Е.5). */
  actorDeleted: boolean;
  /** Переход сделан администратором вне графа. */
  manual: boolean;
  comment: string | null;
  createdAt: string;
}

/** Карточка заявки: всё то же плюс журнал статусов и лента обсуждения. */
export interface RequestDetailView extends RequestView {
  statusLog: StatusLogView[];
  /** Обсуждение по заявке, от старых сообщений к новым. */
  comments: CommentView[];
}

/**
 * Признак архива. Только для сотрудника: клиент архивацию не видит, в его
 * ответах этих полей нет (решение заказчика 7а.2).
 */
export interface StaffArchiveFields {
  archivedAt: string | null;
  archivedById: string | null;
}

export type StaffRequestView = RequestView & StaffArchiveFields;
export type StaffRequestDetailView = RequestDetailView & StaffArchiveFields;

/** Команда смены статуса — единственная точка перехода в системе. */
export interface TransitionCommand {
  requestId: string;
  to: RequestStatus;
  actor: Actor;
  comment?: string;
}

/** Область очереди: вкладка и фильтры. Телефон admin переводит в userIds. */
export interface RequestsFilter {
  archived: boolean;
  status?: RequestStatus;
  /** Пустой массив не совпадает ни с одной заявкой. */
  userIds?: string[];
}

/** Выбор массовой операции: идентификаторы либо вся область фильтра. */
export type RequestsSelection =
  { ids: string[] } | { filter: RequestsFilter; expectedTotal: number };

/** Состав выбора для диалога подтверждения. Ничего не меняет. */
export interface RequestsPreview {
  total: number;
  /** Все шесть статусов, включая нулевые. */
  byStatus: Record<RequestStatus, number>;
  /** Заявки со сметой или решением клиента: первые 10 по убыванию номера. */
  flagged: Array<{
    id: string;
    number: number;
    status: RequestStatus;
    hasQuote: boolean;
    hasDecision: boolean;
  }>;
  flaggedTotal: number;
}

export interface RequestsPublicService {
  /**
   * Заявка для сотрудника. null, если её нет либо она архивная, а у актора
   * нет права requests.archive.view: для него такой заявки не существует.
   */
  getForStaff(requestId: string, actor: Actor): Promise<StaffRequestView | null>;
  /** Карточка заявки с журналом и лентой; null по тем же правилам видимости. */
  getDetailForStaff(requestId: string, actor: Actor): Promise<StaffRequestDetailView | null>;
  /** Проверка владения заявкой. */
  isOwnedBy(requestId: string, userId: string): Promise<boolean>;
  /** Смена статуса с журналом и уведомлениями. */
  transitionStatus(command: TransitionCommand): Promise<RequestView>;
  /** Очередь сметчика с вкладкой и фильтрами. */
  listForStaff(params: {
    filter: RequestsFilter;
    page: number;
    pageSize: number;
    sortDirection: 'asc' | 'desc';
  }): Promise<{ items: StaffRequestView[]; total: number }>;
  /** Размер вкладок «Активные» и «Архив» целиком, без фильтров. */
  countTabs(): Promise<{ active: number; archived: number }>;
  /**
   * Массовая операция: каждая заявка в своей транзакции, отчёт по каждой.
   * В режиме фильтра область пересчитывается и сверяется с expectedTotal
   * (422 SELECTION_TOO_LARGE, 409 SELECTION_CHANGED, ничего не меняя).
   */
  bulk(action: BulkAction, selection: RequestsSelection, actor: Actor): Promise<BulkReport>;
  /** Состав выбора для диалога подтверждения. */
  preview(selection: { ids: string[] } | { filter: RequestsFilter }): Promise<RequestsPreview>;
  /**
   * Регистрирует загруженную сметчиком смету. Файл в хранилище кладёт admin,
   * строку в таблице заводит владелец агрегата — прежняя смета остаётся
   * в истории с `is_current = false` (MVP §7).
   */
  registerQuote(params: {
    requestId: string;
    authorId: string;
    fileKey: string;
    totalAmount: number;
  }): Promise<RequestQuoteView>;
  /** Актуальная смета заявки вместе с ключом файла. */
  getCurrentQuote(requestId: string): Promise<RequestQuoteWithKey | null>;
}

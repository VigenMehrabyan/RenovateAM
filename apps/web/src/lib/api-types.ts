/**
 * Типы контрактов API (docs/ARCHITECTURE.md §5). Общего пакета shared-types
 * в репозитории нет, поэтому фронт держит собственное объявление —
 * оно повторяет таблицу §5.6 один в один.
 */
import type {
  CeilingHeight,
  FinishPackage,
  ObjectType,
  PropertyCondition,
  WorkScope,
} from '@renovateam/pricing-core';

/**
 * Роль учётной записи. `SUPER_ADMIN` владелец (все права), `ADMIN` созданный
 * им администратор (всё, кроме ставок и раздела «Сотрудники»). План
 * 2026-12-admin-users, контракт §3.1.
 */
export type UserRole = 'CLIENT' | 'ESTIMATOR' | 'ADMIN' | 'SUPER_ADMIN';

export type RequestStatus =
  'NEW' | 'IN_PROGRESS' | 'NEEDS_INFO' | 'QUOTE_READY' | 'ACCEPTED' | 'REJECTED';

export const REQUEST_STATUSES: readonly RequestStatus[] = [
  'NEW',
  'IN_PROGRESS',
  'NEEDS_INFO',
  'QUOTE_READY',
  'ACCEPTED',
  'REJECTED',
];

/** Матрица переходов статусов (ARCHITECTURE §8.1). UI не предлагает запрещённых. */
export const STATUS_TRANSITIONS: Readonly<Record<RequestStatus, readonly RequestStatus[]>> = {
  NEW: ['IN_PROGRESS', 'NEEDS_INFO'],
  IN_PROGRESS: ['NEEDS_INFO', 'QUOTE_READY'],
  NEEDS_INFO: ['IN_PROGRESS', 'QUOTE_READY'],
  QUOTE_READY: ['ACCEPTED', 'REJECTED', 'NEEDS_INFO'],
  ACCEPTED: [],
  REJECTED: [],
};

/** Переходы, доступные сотруднику: решение клиента сметчик за него не принимает. */
export const STAFF_TRANSITIONS: Readonly<Record<RequestStatus, readonly RequestStatus[]>> = {
  NEW: ['IN_PROGRESS', 'NEEDS_INFO'],
  IN_PROGRESS: ['NEEDS_INFO', 'QUOTE_READY'],
  NEEDS_INFO: ['IN_PROGRESS', 'QUOTE_READY'],
  QUOTE_READY: ['NEEDS_INFO'],
  ACCEPTED: [],
  REJECTED: [],
};

export type FileKind = 'BTI' | 'DESIGN';

export type DecisionResult = 'ACCEPTED' | 'REJECTED';

export type RejectionReason =
  'TOO_EXPENSIVE' | 'TOO_LONG' | 'CHOSE_ANOTHER' | 'POSTPONED' | 'OTHER';

export const REJECTION_REASONS: readonly RejectionReason[] = [
  'TOO_EXPENSIVE',
  'TOO_LONG',
  'CHOSE_ANOTHER',
  'POSTPONED',
  'OTHER',
];

/**
 * Права пользователя (план 2026-12-admin-archive-delete, контракт §3.1).
 * Сайт показывает и прячет элементы по праву, а не по роли: роли завтра
 * станет больше, а проверки переписывать не придётся. Скрытая кнопка не
 * защита, сервер проверяет право всегда.
 */
export type Permission =
  | 'admin.access'
  | 'requests.read_all'
  | 'requests.status.change'
  | 'requests.status.change_any'
  | 'requests.comment'
  | 'quotes.upload'
  | 'quotes.download'
  | 'requests.archive.view'
  | 'requests.archive'
  | 'requests.restore'
  | 'requests.delete'
  | 'chat.leads.read'
  | 'chat.leads.handle'
  | 'chat.leads.delete'
  | 'pricing.rates.read'
  | 'pricing.rates.write'
  | 'users.read'
  | 'files.download_any'
  | 'staff.read'
  | 'staff.create'
  | 'staff.update'
  | 'staff.password.reset'
  | 'staff.role.change'
  | 'staff.delete';

export interface AuthUser {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  locale: string;
  emailVerified: boolean;
  /**
   * Права по роли из access-токена, вычислены сервером (`/auth/me`,
   * `/auth/login`). Необязательно в типе: ответ сервера прошлой версии поля
   * не несёт, и тогда у пользователя нет ни одного права.
   */
  permissions?: readonly Permission[];
  /**
   * Пароль временный: до смены сайт показывает только экран смены пароля, а
   * сервер на прочие запросы отвечает `403 PASSWORD_CHANGE_REQUIRED`.
   * Необязательно в типе по той же причине, что и права: сервер прошлой
   * версии поля не несёт, и тогда смена не требуется.
   */
  mustChangePassword?: boolean;
}

export interface MeResponse extends AuthUser {
  phone: string;
  address: string;
  /** Срок временного пароля (ISO); `null`, если пароль выбран самим человеком. */
  tempPasswordExpiresAt?: string | null;
}

export interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}

export interface RatesResponse {
  versionId: string;
  baseRateAmd: number;
  workScope: Record<WorkScope, number>;
  objectType: Record<ObjectType, number>;
  condition: Record<PropertyCondition, number>;
  ceilingHeight: Record<CeilingHeight, number>;
  rangeMin: number;
  rangeMax: number;
  validityDays: number;
}

/**
 * Сохранённый быстрый расчёт. Параметры лежат плоско, признак ручного
 * рассмотрения зовётся `needsManualReview` — так же, как в `EstimateResult`
 * из pricing-core и в ответе `POST /pricing/estimate`.
 */
export interface QuickEstimateView {
  id: string;
  rateVersionId: string;
  areaSqm: number;
  objectType: ObjectType;
  workScope: WorkScope;
  finishPackage: FinishPackage;
  condition: PropertyCondition;
  ceilingHeight: CeilingHeight;
  /** null при дизайнерском пакете — сумм не существует. */
  amountBase: number | null;
  amountMin: number | null;
  amountMax: number | null;
  needsManualReview: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface FileMeta {
  id: string;
  kind: FileKind;
  originalName: string;
  mime: string;
  size: number;
  uploadedAt: string | null;
}

/** Откуда файл взялся в заявке: приложен при отправке или дослан в обсуждении. */
export type RequestFileSource = 'REQUEST' | 'DISCUSSION';

/** Файл заявки с пометкой происхождения — искать вложение по ленте не нужно. */
export interface RequestFileMeta extends FileMeta {
  source: RequestFileSource;
}

/**
 * Сообщение обсуждения. Роль автора — снимок на момент написания: сотрудник
 * мог уволиться или сменить роль, а лента обязана остаться читаемой.
 */
export interface CommentView {
  id: string;
  author: { id: string | null; name: string | null; role: UserRole };
  text: string;
  createdAt: string;
  files: FileMeta[];
}

/** Лимит длины сообщения. Тот же предел проверяет сервер. */
export const MAX_COMMENT_LENGTH = 4000;

export interface StatusLogEntry {
  id: string;
  fromStatus: RequestStatus | null;
  toStatus: RequestStatus;
  actorId?: string | null;
  /** ФИО автора перехода. Клиенту всегда `null`: сотрудников ему не показывают. */
  actorName?: string | null;
  /** Переход сделан администратором вне обычного графа. */
  manual?: boolean;
  /** Автор перехода удалён (мягко). Клиенту всегда `false`. */
  actorDeleted?: boolean;
  comment: string | null;
  createdAt: string;
}

export interface RequestResponse {
  id: string;
  number: number;
  status: RequestStatus;
  /** Адрес объекта. Принадлежит заявке, а не профилю пользователя. */
  address: string;
  needsManual: boolean;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
  estimate: QuickEstimateView | null;
  files: RequestFileMeta[];
  quote: { id: string; totalAmount: number; createdAt: string } | null;
  decision: {
    result: DecisionResult;
    reason: RejectionReason | null;
    comment: string | null;
    createdAt: string;
  } | null;
  statusLog?: StatusLogEntry[];
  /** Лента обсуждения. Приходит в карточке заявки — и клиенту, и сотруднику. */
  comments?: CommentView[];
  client?: AdminClient;
  /** Только в ответе админки: когда и кем заявка отправлена в архив. */
  archivedAt?: string | null;
  archivedBy?: { id: string; fullName: string } | null;
}

export interface AdminClient {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  address: string;
}

export interface AdminQueueItem {
  id: string;
  number: number;
  status: RequestStatus;
  needsManual: boolean;
  createdAt: string;
  client: AdminClient;
  estimateSummary: { amountMin: number; amountMax: number } | null;
  filesCount: number;
  duplicatePhoneCount: number;
  archivedAt: string | null;
  archivedBy: { id: string; fullName: string } | null;
}

export interface AdminQueueResponse {
  items: AdminQueueItem[];
  /** По вкладке и всем фильтрам. */
  total: number;
  page: number;
  pageSize: number;
  /**
   * Размер вкладок целиком, без фильтров статуса и телефона. `archive`
   * равен `null`, если у пользователя нет права видеть архив.
   */
  counts: { active: number; archive: number | null };
}

/* ------------------------- массовые операции (§3.3) ------------------------- */

/** Не больше 100 идентификаторов в одном вызове (как максимальный `pageSize`). */
export const BULK_MAX_IDS = 100;
/** Не больше 500 записей в режиме «все по фильтру». */
export const BULK_MAX_BY_FILTER = 500;
/** Больше стольких записей или режим «все по фильтру»: подтверждение вводом числа. */
export const TYPED_CONFIRM_THRESHOLD = 5;

/** Статусы, которые клиент ещё ждёт: их архивация требует отдельного подтверждения. */
export const OPEN_STATUSES: readonly RequestStatus[] = [
  'NEW',
  'IN_PROGRESS',
  'NEEDS_INFO',
  'QUOTE_READY',
];

export interface RequestsBulkFilter {
  /** Вкладка, обязательна. */
  archived: boolean;
  status?: RequestStatus;
  phone?: string;
}

export type RequestsBulkBody =
  { ids: string[] } | { filter: RequestsBulkFilter; expectedTotal: number };

export type RequestsPreviewBody = { ids: string[] } | { filter: RequestsBulkFilter };

export interface RequestsPreview {
  total: number;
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

export type BulkItemCode = 'ALREADY_ARCHIVED' | 'NOT_ARCHIVED' | 'NOT_FOUND' | 'INTERNAL_ERROR';

export interface BulkReportItem {
  id: string;
  /** Номер заявки; `null` у лидов чата и у не найденных. */
  number: number | null;
  result: 'DONE' | 'SKIPPED' | 'FAILED';
  code: BulkItemCode | null;
  /** Только удаление заявок: объекты хранилища, которые не стёрлись. */
  filesNotDeleted: number;
}

export interface BulkReport {
  action: 'ARCHIVE' | 'RESTORE' | 'DELETE';
  done: number;
  skipped: number;
  failed: number;
  items: BulkReportItem[];
}

export interface RateVersion {
  id: string;
  isActive: boolean;
  note: string | null;
  createdAt: string;
  createdBy: { id: string; fullName: string } | null;
  rates: Record<string, number>;
}

export interface UploadUrlResponse {
  fileId: string;
  uploadUrl: string;
  expiresAt: string;
  requiredHeaders: Record<string, string>;
}

export interface DownloadUrlResponse {
  url: string;
  expiresAt: string;
}

/* ------------------------------- сотрудники (§3.3) ------------------------------- */

/** Роли сотрудников в списке раздела «Сотрудники». */
export type StaffRole = 'SUPER_ADMIN' | 'ADMIN' | 'ESTIMATOR';

/**
 * Роль, которую можно назначить. Сейчас сервер отдаёт одно значение `ADMIN`
 * (решение заказчика 7а.3); тип шире, чтобы новая роль в серверной константе
 * появилась в форме без правки сайта (К-Д.2).
 */
export type AssignableStaffRole = StaffRole;

/** Статус пароля по часам сервера: сайт часы браузера не использует. */
export type PasswordState = 'ACTIVE' | 'PENDING' | 'EXPIRED';

export interface StaffMember {
  id: string;
  fullName: string;
  email: string;
  /** `+374XXXXXXXX`. */
  phone: string;
  role: StaffRole;
  mustChangePassword: boolean;
  tempPasswordExpiresAt: string | null;
  tempPasswordExpired: boolean;
  passwordState: PasswordState;
  /**
   * Исход последнего письма с временным паролем: `true` принято каналом,
   * `false` не принято, `null` письма не было или пароль уже не временный.
   */
  passwordEmailSent: boolean | null;
  createdAt: string;
  createdBy: { id: string; fullName: string } | null;
  /** Строка самого владельца: пометка «Это вы». */
  isSelf: boolean;
  /** Что можно сделать с записью. Решает сервер, сайт только показывает. */
  can: {
    edit: boolean;
    editEmail: boolean;
    resetPassword: boolean;
    changeRole: boolean;
    delete: boolean;
  };
}

export interface StaffListResponse {
  items: StaffMember[];
  assignableRoles: AssignableStaffRole[];
  tempPasswordTtlHours: number;
}

export interface StaffDetailResponse {
  staff: StaffMember;
  assignableRoles: AssignableStaffRole[];
  tempPasswordTtlHours: number;
}

export interface CreateStaffBody {
  fullName: string;
  email: string;
  phone: string;
  role: string;
}

export type UpdateStaffBody = Partial<Pick<CreateStaffBody, 'fullName' | 'email' | 'phone'>>;

/** Ответ создания и перегенерации: пароля в нём нет, только исход письма. */
export interface StaffPasswordResult {
  staff: StaffMember;
  passwordEmailSent: boolean;
}

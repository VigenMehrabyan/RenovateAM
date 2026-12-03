/** Обёртки над эндпоинтами из docs/ARCHITECTURE.md §5.6. */
import type { ApiLocale } from '@/i18n';
import type {
  AdminQueueResponse,
  BulkReport,
  CommentView,
  DecisionResult,
  DownloadUrlResponse,
  FileKind,
  FileMeta,
  LoginResponse,
  MeResponse,
  RateVersion,
  RatesResponse,
  RejectionReason,
  RequestResponse,
  RequestStatus,
  RequestsBulkBody,
  RequestsPreview,
  RequestsPreviewBody,
  StaffDetailResponse,
  StaffListResponse,
  StaffMember,
  StaffPasswordResult,
  CreateStaffBody,
  UpdateStaffBody,
  UploadUrlResponse,
} from './api-types';
import { apiRequest, setAccessToken } from './http';
import type {
  CeilingHeight,
  FinishPackage,
  ObjectType,
  PropertyCondition,
  WorkScope,
} from '@renovateam/pricing-core';

/* ----------------------------------- auth ---------------------------------- */

export interface RegisterPayload {
  fullName: string;
  email: string;
  phone: string;
  address: string;
  password: string;
  locale: ApiLocale;
  quickEstimateIds?: string[];
}

export const authApi = {
  // emailVerificationSent=false — аккаунт создан, но письмо почтовый канал
  // не принял: интерфейс обязан сказать об этом, а не отправлять ждать письма.
  register: (payload: RegisterPayload) =>
    apiRequest<{ userId: string; emailVerificationSent: boolean }>('/auth/register', {
      method: 'POST',
      body: payload,
      skipRefresh: true,
    }),

  login: async (email: string, password: string): Promise<LoginResponse> => {
    const result = await apiRequest<LoginResponse>('/auth/login', {
      method: 'POST',
      body: { email, password },
      skipRefresh: true,
    });
    setAccessToken(result.accessToken);
    return result;
  },

  logout: () => apiRequest<void>('/auth/logout', { method: 'POST', skipRefresh: true }),

  me: () => apiRequest<MeResponse>('/auth/me'),

  verify: (token: string) =>
    apiRequest<{ verified: true }>('/auth/verify', {
      method: 'POST',
      body: { token },
      skipRefresh: true,
    }),

  /**
   * Запрос письма со ссылкой восстановления. Ответ сервера одинаков для
   * существующего и несуществующего адреса (ARCHITECTURE §6.5) — интерфейс
   * обязан показывать один и тот же экран, а не «такого адреса нет».
   */
  forgotPassword: (email: string) =>
    apiRequest<{ accepted: true }>('/auth/forgot-password', {
      method: 'POST',
      body: { email },
      skipRefresh: true,
    }),

  resetPassword: (token: string, password: string) =>
    apiRequest<{ reset: true }>('/auth/reset-password', {
      method: 'POST',
      body: { token, password },
      skipRefresh: true,
    }),

  /**
   * Смена своего пароля (контракт §3.3). Ответ той же формы, что у входа:
   * новая пара токенов без признака временного пароля, человек остаётся
   * внутри. Значения полей в кеш запросов не попадают: это не `useQuery`.
   */
  changePassword: async (currentPassword: string, newPassword: string): Promise<LoginResponse> => {
    const result = await apiRequest<LoginResponse>('/auth/change-password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
    setAccessToken(result.accessToken);
    return result;
  },

  resendVerification: () =>
    apiRequest<{ sent: true; nextAllowedAt: string }>('/auth/resend-verification', {
      method: 'POST',
    }),
};

/* --------------------------------- pricing --------------------------------- */

export interface EstimatePayload {
  areaSqm: number;
  objectType: ObjectType;
  workScope: WorkScope;
  finishPackage: FinishPackage;
  condition: PropertyCondition;
  ceilingHeight: CeilingHeight;
  locale: ApiLocale;
}

export type EstimateApiResponse =
  | {
      id: string;
      needsManualReview: false;
      rateVersionId: string;
      amountBase: number;
      amountMin: number;
      amountMax: number;
      currency: 'AMD';
      expiresAt: string;
    }
  | {
      id: string;
      needsManualReview: true;
      rateVersionId: string;
      reason: 'DESIGNER_PACKAGE';
      expiresAt: string;
    };

export const pricingApi = {
  rates: async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      return await apiRequest<RatesResponse>('/pricing/rates', {
        signal: controller.signal,
        skipRefresh: true,
      });
    } finally {
      clearTimeout(timeout);
    }
  },
  /** Сохраняет расчёт для аналитики; цену UI берёт из локального движка. */
  estimate: (payload: EstimatePayload) =>
    apiRequest<EstimateApiResponse>('/pricing/estimate', { method: 'POST', body: payload }),
};

/* -------------------------------- requests --------------------------------- */

export const requestsApi = {
  create: (payload: {
    address: string;
    quickEstimateId?: string;
    comment?: string;
    fileIds?: string[];
  }) => apiRequest<RequestResponse>('/requests', { method: 'POST', body: payload }),
  mine: () => apiRequest<RequestResponse[]>('/requests/me'),
  byId: (id: string) => apiRequest<RequestResponse>(`/requests/${id}`),
  /** Ссылка на смету своей заявки: у клиента свой маршрут, /admin ему закрыт. */
  quoteDownloadUrl: (id: string) =>
    apiRequest<DownloadUrlResponse>(`/requests/${id}/quote/download-url`),
  decide: (
    id: string,
    payload: { result: DecisionResult; reason?: RejectionReason; comment?: string },
  ) => apiRequest<RequestResponse>(`/requests/${id}/decision`, { method: 'POST', body: payload }),
  /**
   * Новое сообщение в обсуждении. Маршрут один на обе стороны: сметчик
   * отвечает из карточки заявки, а не из отдельного места.
   *
   * Правки и удаления нет намеренно — таких эндпоинтов не существует.
   */
  addComment: (id: string, payload: { text: string; fileIds?: string[] }) =>
    apiRequest<CommentView>(`/requests/${id}/comments`, { method: 'POST', body: payload }),
};

/* ---------------------------------- files ---------------------------------- */

export const filesApi = {
  uploadUrl: (
    payload: {
      requestId?: string;
      kind: FileKind;
      originalName: string;
      mime: string;
      size: number;
    },
    signal?: AbortSignal,
  ) =>
    apiRequest<UploadUrlResponse>('/files/upload-url', {
      method: 'POST',
      body: payload,
      ...(signal ? { signal } : {}),
    }),

  confirm: (id: string, signal?: AbortSignal) =>
    apiRequest<{ id: string; uploadedAt: string; size: number }>(`/files/${id}/confirm`, {
      method: 'POST',
      ...(signal ? { signal } : {}),
    }),

  drafts: () => apiRequest<FileMeta[]>('/files/drafts'),

  remove: (id: string) => apiRequest<void>(`/files/${id}`, { method: 'DELETE' }),

  downloadUrl: (id: string) => apiRequest<DownloadUrlResponse>(`/files/${id}/download-url`),
};

/* ---------------------------------- admin ---------------------------------- */

export interface AdminQueueQuery {
  status?: RequestStatus;
  phone?: string;
  /** Вкладка. Без параметра сервер отдаёт активные (контракт §3.2). */
  archived?: boolean;
  page?: number;
  pageSize?: number;
  sort?: 'createdAt:asc' | 'createdAt:desc';
}

function toQueryString(query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

export const adminApi = {
  queue: ({ archived, ...query }: AdminQueueQuery) =>
    apiRequest<AdminQueueResponse>(
      `/admin/requests${toQueryString({
        ...query,
        archived: archived === undefined ? undefined : String(archived),
      })}`,
    ),

  /*
   * Массовые операции (контракт §3.3). Отдельных эндпоинтов «одна заявка» нет:
   * карточка шлёт `{ ids: [id] }` и читает единственную строку отчёта.
   * Повтор безопасен: уже сделанное сервер отмечает как пропущенное.
   */
  bulkArchive: (body: RequestsBulkBody) =>
    apiRequest<BulkReport>('/admin/requests/bulk/archive', { method: 'POST', body }),

  bulkRestore: (body: RequestsBulkBody) =>
    apiRequest<BulkReport>('/admin/requests/bulk/restore', { method: 'POST', body }),

  bulkDelete: (body: RequestsBulkBody) =>
    apiRequest<BulkReport>('/admin/requests/bulk/delete', { method: 'POST', body }),

  /** Состав выбора для диалога подтверждения. Ничего не меняет. */
  bulkPreview: (body: RequestsPreviewBody) =>
    apiRequest<RequestsPreview>('/admin/requests/bulk/preview', { method: 'POST', body }),

  request: (id: string) => apiRequest<RequestResponse>(`/admin/requests/${id}`),

  changeStatus: (id: string, payload: { to: RequestStatus; comment?: string }) =>
    apiRequest<RequestResponse>(`/admin/requests/${id}/status`, { method: 'PATCH', body: payload }),

  uploadQuote: (id: string, file: File, totalAmount: number) => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('totalAmount', String(totalAmount));
    return apiRequest<{ id: string; totalAmount: number; createdAt: string; isCurrent: boolean }>(
      `/admin/requests/${id}/quote`,
      { method: 'POST', formData },
    );
  },

  quoteDownloadUrl: (id: string) =>
    apiRequest<DownloadUrlResponse>(`/admin/requests/${id}/quote/download-url`),

  rateVersions: () => apiRequest<{ items: RateVersion[] }>('/admin/pricing/rates/versions'),

  updateRates: (payload: { rates: Record<string, number>; note?: string }) =>
    apiRequest<{ versionId: string; createdAt: string }>('/admin/pricing/rates', {
      method: 'PUT',
      body: payload,
    }),
};

/* --------------------------------- staff ----------------------------------- */

/**
 * Раздел «Сотрудники» (план 2026-12-admin-users, контракт §3.3). Пароля нет
 * ни в одном ответе: он уходит письмом самому сотруднику, сайт видит только
 * исход письма (`passwordEmailSent`).
 */
export const staffApi = {
  list: () => apiRequest<StaffListResponse>('/admin/staff'),

  byId: (id: string) => apiRequest<StaffDetailResponse>(`/admin/staff/${id}`),

  create: (body: CreateStaffBody) =>
    apiRequest<StaffPasswordResult>('/admin/staff', { method: 'POST', body }),

  update: (id: string, body: UpdateStaffBody) =>
    apiRequest<{ staff: StaffMember }>(`/admin/staff/${id}`, { method: 'PATCH', body }),

  changeRole: (id: string, role: string) =>
    apiRequest<{ staff: StaffMember; changed: boolean }>(`/admin/staff/${id}/role`, {
      method: 'PATCH',
      body: { role },
    }),

  resetPassword: (id: string) =>
    apiRequest<StaffPasswordResult>(`/admin/staff/${id}/temporary-password`, { method: 'POST' }),

  remove: (id: string) => apiRequest<void>(`/admin/staff/${id}`, { method: 'DELETE' }),
};

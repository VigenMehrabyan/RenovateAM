/**
 * Мок API раздела «Сотрудники» по контракту плана 2026-12-admin-users (§3.3,
 * §3.4). Не второй контракт, а его прямое прочтение: `StaffMember` с `can`
 * по правилам §3.3, `passwordState` и `passwordEmailSent` от сервера, коды
 * `409`, `404`, `422`. Когда backend готов, ответы сверяются с живым API
 * (план §4.3, «мок не становится вторым контрактом») и правятся здесь.
 *
 * Пароля нет ни в одном ответе: так и в контракте.
 */
import { vi } from 'vitest';
import type { AssignableStaffRole, StaffMember, StaffRole } from '@/lib/api-types';

export const OWNER_ID = '11111111-1111-4111-8111-111111111111';

export interface StaffCall {
  method: string;
  path: string;
  body: unknown;
}

export interface StaffMock {
  staff: StaffMember[];
  assignableRoles: AssignableStaffRole[];
  calls: StaffCall[];
  /** Почтовый канал принимает письма с паролем. */
  mailAccepted: boolean;
  /** Подмена ответа: вернуть Response (или обещание), чтобы ответить по-своему. */
  override: ((call: StaffCall) => Response | Promise<Response> | null) | null;
  callsTo: (method: string, pattern: RegExp) => StaffCall[];
}

function json(status: number, body: unknown): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function staffError(
  status: number,
  code: string,
  details?: Array<{ field: string; code: string }>,
): Response {
  return json(status, {
    error: { code, message: code, ...(details ? { details } : {}), requestId: 'mock' },
  });
}

const SELF_CAN = {
  edit: true,
  editEmail: false,
  resetPassword: false,
  changeRole: false,
  delete: false,
};
const FULL_CAN = {
  edit: true,
  editEmail: true,
  resetPassword: true,
  changeRole: true,
  delete: true,
};
const NONE_CAN = {
  edit: false,
  editEmail: false,
  resetPassword: false,
  changeRole: false,
  delete: false,
};

export function makeOwner(overrides: Partial<StaffMember> = {}): StaffMember {
  return {
    id: OWNER_ID,
    fullName: 'Анна Григорян',
    email: 'anna.grigoryan@renovateam.am',
    phone: '+37491234567',
    role: 'SUPER_ADMIN',
    mustChangePassword: false,
    tempPasswordExpiresAt: null,
    tempPasswordExpired: false,
    passwordState: 'ACTIVE',
    passwordEmailSent: null,
    createdAt: '2026-08-01T10:00:00.000Z',
    createdBy: null,
    isSelf: true,
    can: SELF_CAN,
    ...overrides,
  };
}

export function makeStaff(index: number, overrides: Partial<StaffMember> = {}): StaffMember {
  return {
    id: `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`,
    fullName: `Сотрудник ${index}`,
    email: `staff${index}@renovateam.am`,
    phone: `+374930000${String(index).padStart(2, '0')}`,
    role: 'ADMIN',
    mustChangePassword: true,
    tempPasswordExpiresAt: '2026-12-06T10:05:00.000Z',
    tempPasswordExpired: false,
    passwordState: 'PENDING',
    passwordEmailSent: true,
    createdAt: new Date(Date.UTC(2026, 11, 3, 10, index)).toISOString(),
    createdBy: { id: OWNER_ID, fullName: 'Анна Григорян' },
    isSelf: false,
    can: FULL_CAN,
    ...overrides,
  };
}

/** Чужой владелец (на будущее, К-Ж.2): всё `false`. */
export function makeOtherOwner(): StaffMember {
  return makeStaff(90, {
    fullName: 'Второй Владелец',
    role: 'SUPER_ADMIN',
    mustChangePassword: false,
    tempPasswordExpiresAt: null,
    passwordState: 'ACTIVE',
    passwordEmailSent: null,
    can: NONE_CAN,
  });
}

const TTL_HOURS = 72;
const ROLES: readonly StaffRole[] = ['SUPER_ADMIN', 'ADMIN', 'ESTIMATOR'];

/** Ставит мок на `fetch`. Возвращает его состояние для проверок. */
export function installStaffMock(
  staff: StaffMember[] = [makeOwner()],
  options: { assignableRoles?: AssignableStaffRole[] } = {},
): StaffMock {
  let counter = 50;
  const mock: StaffMock = {
    staff,
    assignableRoles: options.assignableRoles ?? ['ADMIN'],
    calls: [],
    mailAccepted: true,
    override: null,
    callsTo: (method, pattern) =>
      mock.calls.filter((call) => call.method === method && pattern.test(call.path)),
  };

  const sorted = (): StaffMember[] =>
    [...mock.staff].sort((a, b) =>
      a.createdAt === b.createdAt
        ? b.id.localeCompare(a.id)
        : b.createdAt.localeCompare(a.createdAt),
    );

  const issuePassword = (member: StaffMember): StaffMember => {
    member.mustChangePassword = true;
    member.passwordState = 'PENDING';
    member.tempPasswordExpired = false;
    member.tempPasswordExpiresAt = '2026-12-06T10:05:00.000Z';
    member.passwordEmailSent = mock.mailAccepted;
    return member;
  };

  /** Почта и телефон: занятость по правилам §3.4. */
  const conflicts = (
    body: { email?: string; phone?: string },
    selfId: string | null,
  ): Response | null => {
    const emailTaken =
      body.email !== undefined &&
      mock.staff.some(
        (member) => member.id !== selfId && member.email === body.email?.toLowerCase(),
      );
    const phoneTaken =
      body.phone !== undefined &&
      mock.staff.some((member) => member.id !== selfId && member.phone === body.phone);
    if (emailTaken) {
      return staffError(409, 'EMAIL_ALREADY_REGISTERED', [
        { field: 'email', code: 'TAKEN' },
        ...(phoneTaken ? [{ field: 'phone', code: 'TAKEN' }] : []),
      ]);
    }
    if (phoneTaken)
      return staffError(409, 'PHONE_ALREADY_USED', [{ field: 'phone', code: 'TAKEN' }]);
    return null;
  };

  const handle = async (call: StaffCall): Promise<Response> => {
    const override = await mock.override?.(call);
    if (override) return override;
    const path = call.path.split('?')[0] ?? '';

    if (path === '/admin/staff' && call.method === 'GET') {
      return json(200, {
        items: sorted(),
        assignableRoles: mock.assignableRoles,
        tempPasswordTtlHours: TTL_HOURS,
      });
    }

    if (path === '/admin/staff' && call.method === 'POST') {
      const body = call.body as { fullName: string; email: string; phone: string; role: string };
      if (!mock.assignableRoles.includes(body.role as AssignableStaffRole)) {
        return staffError(422, 'ROLE_NOT_ASSIGNABLE', [{ field: 'role', code: 'NOT_ASSIGNABLE' }]);
      }
      const conflict = conflicts(body, null);
      if (conflict) return conflict;
      counter += 1;
      const member = issuePassword(
        makeStaff(counter, {
          fullName: body.fullName,
          email: body.email.toLowerCase(),
          phone: body.phone,
          role: body.role as StaffRole,
          createdAt: new Date(Date.UTC(2026, 11, 3, 12, counter)).toISOString(),
        }),
      );
      mock.staff.push(member);
      return json(201, { staff: member, passwordEmailSent: member.passwordEmailSent });
    }

    const match = /^\/admin\/staff\/([^/]+)(\/role|\/temporary-password)?$/.exec(path);
    if (match) {
      const [, id, tail] = match;
      const member = mock.staff.find((item) => item.id === id);
      if (!member) return staffError(404, 'NOT_FOUND');

      if (!tail && call.method === 'GET') {
        return json(200, {
          staff: member,
          assignableRoles: mock.assignableRoles,
          tempPasswordTtlHours: TTL_HOURS,
        });
      }
      if (!tail && call.method === 'PATCH') {
        if (!member.can.edit) return staffError(403, 'SUPER_ADMIN_PROTECTED');
        const body = call.body as { fullName?: string; email?: string; phone?: string };
        if (body.email !== undefined && member.isSelf) {
          return staffError(403, 'SELF_ACTION_FORBIDDEN');
        }
        const conflict = conflicts(body, member.id);
        if (conflict) return conflict;
        if (body.fullName !== undefined) member.fullName = body.fullName;
        if (body.email !== undefined) member.email = body.email.toLowerCase();
        if (body.phone !== undefined) member.phone = body.phone;
        return json(200, { staff: member });
      }
      if (tail === '/temporary-password' && call.method === 'POST') {
        if (member.isSelf) return staffError(403, 'SELF_ACTION_FORBIDDEN');
        if (member.role === 'SUPER_ADMIN') return staffError(403, 'SUPER_ADMIN_PROTECTED');
        issuePassword(member);
        return json(200, { staff: member, passwordEmailSent: member.passwordEmailSent });
      }
      if (tail === '/role' && call.method === 'PATCH') {
        const role = (call.body as { role: string }).role;
        if (
          !ROLES.includes(role as StaffRole) ||
          !mock.assignableRoles.includes(role as StaffRole)
        ) {
          return staffError(422, 'ROLE_NOT_ASSIGNABLE', [
            { field: 'role', code: 'NOT_ASSIGNABLE' },
          ]);
        }
        const changed = member.role !== role;
        member.role = role as StaffRole;
        return json(200, { staff: member, changed });
      }
      if (!tail && call.method === 'DELETE') {
        if (member.isSelf) return staffError(403, 'SELF_ACTION_FORBIDDEN');
        if (member.role === 'SUPER_ADMIN') return staffError(403, 'SUPER_ADMIN_PROTECTED');
        mock.staff = mock.staff.filter((item) => item.id !== id);
        return json(204, null);
      }
    }

    return json(200, {});
  };

  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^.*\/api\/v1/, '');
    const call: StaffCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    };
    mock.calls.push(call);
    return handle(call);
  }) as unknown as typeof fetch;

  return mock;
}

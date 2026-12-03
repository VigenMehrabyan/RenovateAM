import { describe, expect, it } from 'vitest';
import { RequestStatus } from '../../generated/prisma/enums';
import { checkTransition, isManualTransition, TRANSITIONS } from './status-machine';

/**
 * Режим ADMIN_ANY (решения заказчика 7а.4, 7а.5). Прежние режимы проверяет
 * status-machine.test.ts, он не правится (К-П3.2).
 */
const ALL = Object.values(RequestStatus);
const TERMINAL: string[] = [RequestStatus.ACCEPTED, RequestStatus.REJECTED];

describe('checkTransition: ADMIN_ANY', () => {
  it('любой статус из любого, кроме текущего: 30 пар с комментарием', () => {
    let allowed = 0;
    for (const from of ALL) {
      for (const to of ALL) {
        const check = checkTransition({ from, to, actor: 'ADMIN_ANY', comment: 'по телефону' });
        if (from === to) {
          expect(check).toEqual({ allowed: false, reason: 'INVALID_TRANSITION' });
        } else {
          expect(check, `${from} -> ${to}`).toEqual({ allowed: true });
          allowed += 1;
        }
      }
    }
    expect(allowed).toBe(30);
  });

  it('комментарий обязателен для NEEDS_INFO, ACCEPTED, REJECTED и выхода из ACCEPTED/REJECTED', () => {
    for (const from of ALL) {
      for (const to of ALL) {
        if (from === to) continue;
        const needs = to === 'NEEDS_INFO' || TERMINAL.includes(to) || TERMINAL.includes(from);
        for (const comment of [undefined, '   ']) {
          const check = checkTransition({ from, to, actor: 'ADMIN_ANY', comment: comment ?? null });
          expect(check, `${from} -> ${to}`).toEqual(
            needs ? { allowed: false, reason: 'COMMENT_REQUIRED' } : { allowed: true },
          );
        }
      }
    }
  });

  it('«вручную» всё, что не разрешено сметчику', () => {
    for (const from of ALL) {
      for (const to of ALL) {
        const staffCan = TRANSITIONS[from].includes(to) && !TERMINAL.includes(to);
        expect(isManualTransition(from, to), `${from} -> ${to}`).toBe(!staffCan);
      }
    }
  });
});

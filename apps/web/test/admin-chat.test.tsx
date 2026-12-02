import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '@/App';
import { installChatMock } from '@/features/chat/mock/chat-mock-server';
import type { ChatMockServer } from '@/features/chat/mock/chat-mock-server';
import { makeUser, renderWithProviders } from './render';

/**
 * Админские экраны чата (docs/CHAT.md §5.2, §7.4) против того же мок-слоя,
 * что и виджет: лид в списке появляется ровно после того, как разговор его
 * создал, — отдельных фикстур нет, и список не может разойтись с контрактом.
 */
let mock: { server: ChatMockServer; restore: () => void };
const STAFF = makeUser({ role: 'ESTIMATOR' });

beforeEach(() => {
  window.sessionStorage.clear();
  mock = installChatMock();
});

afterEach(() => {
  mock.restore();
});

/** Проводит разговор через API: вопрос, контакты — получается лид. */
async function seedLead(): Promise<string> {
  const created = (await (
    await mock.server.fetch('/api/v1/chat/sessions', {
      method: 'POST',
      body: JSON.stringify({ locale: 'RU' }),
    })
  ).json()) as { sessionId: string };

  await mock.server.fetch(`/api/v1/chat/sessions/${created.sessionId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ text: 'Сколько стоит ремонт 60 м² под ключ?' }),
  });
  await mock.server.fetch(`/api/v1/chat/sessions/${created.sessionId}/contacts`, {
    method: 'POST',
    body: JSON.stringify({ name: 'Ани', email: 'ani@example.am', phone: '099099457' }),
  });
  return created.sessionId;
}

describe('админка: список лидов из чата', () => {
  it('показывает лид с контактами и первым вопросом', async () => {
    await seedLead();
    renderWithProviders(<App />, { route: '/admin/chat', user: STAFF });

    expect(await screen.findByRole('heading', { name: 'Лиды из чата' })).toBeInTheDocument();
    const row = (await screen.findByRole('link', { name: 'Ани' })).closest('tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('+37499099457')).toBeInTheDocument();
    expect(within(row as HTMLElement).getByText('ani@example.am')).toBeInTheDocument();
    expect(
      within(row as HTMLElement).getByText('Сколько стоит ремонт 60 м² под ключ?'),
    ).toBeInTheDocument();
  });

  it('анонимный разговор без контактов в список не попадает', async () => {
    const created = (await (
      await mock.server.fetch('/api/v1/chat/sessions', {
        method: 'POST',
        body: JSON.stringify({ locale: 'RU' }),
      })
    ).json()) as { sessionId: string };
    await mock.server.fetch(`/api/v1/chat/sessions/${created.sessionId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text: 'Сколько стоит?' }),
    });

    renderWithProviders(<App />, { route: '/admin/chat', user: STAFF });

    expect(
      await screen.findByText('Лидов по этим условиям нет.', undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
  });
});

describe('админка: разговор целиком', () => {
  it('показывает переписку и отмечает лид обработанным', async () => {
    const id = await seedLead();
    renderWithProviders(<App />, { route: `/admin/chat/${id}`, user: STAFF });

    expect(
      await screen.findByRole('heading', { name: 'Разговор из чата' }, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.getByText('Сколько стоит ремонт 60 м² под ключ?')).toBeInTheDocument();
    expect(screen.getAllByText('Посетитель').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Бот').length).toBeGreaterThan(0);

    // Контакты лида — ради них менеджер и открывает разговор. Этой проверки
    // не было, и экран показывал «не указано» при заполненных полях.
    expect(screen.getByText('Ани')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '+37499099457' })).toHaveAttribute(
      'href',
      'tel:+37499099457',
    );
    expect(screen.getByRole('link', { name: 'ani@example.am' })).toBeInTheDocument();
    expect(screen.queryByText('Контактов нет: посетитель только попросил человека.')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Обработан' }));

    expect(
      await screen.findByText('Лид отмечен обработанным', undefined, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Обработан' })).not.toBeInTheDocument();
  });
});

/**
 * Разговор в той форме, в какой его отдаёт настоящий сервер
 * (`GET /admin/chat/sessions/:id`, снято с локального запуска API): контакты
 * в `name`/`phone`/`email`, у каждого сообщения `answerSource`.
 *
 * Мок чата ИИ не умеет и пишет только `KEYWORDS`, поэтому ответы модели
 * подаются фикстурой — все четыре случая из docs/CHAT.md §8.4 разом.
 */
const SOURCES_SESSION_ID = '6ddbc8d2-da8a-43d0-b707-94df51a7acb4';
const SOURCES_SESSION = {
  id: SOURCES_SESSION_ID,
  name: 'Ани',
  phone: '+37499099457',
  email: 'ani@example.am',
  locale: 'RU',
  firstQuestion: 'Вы работаете в Гюмри?',
  handoffRequested: true,
  handled: false,
  lastMessageAt: '2026-12-01T19:56:44.000Z',
  createdAt: '2026-12-01T19:56:40.000Z',
  pageUrl: '/',
  messages: [
    {
      id: 'm1',
      role: 'VISITOR',
      text: 'Вы работаете в Гюмри?',
      entryId: null,
      answerSource: null,
      createdAt: '2026-12-01T19:56:41.000Z',
    },
    {
      id: 'm2',
      role: 'BOT',
      text: 'Да, работаем по всей Армении.',
      entryId: 'coverage_area',
      answerSource: 'MODEL',
      createdAt: '2026-12-01T19:56:41.500Z',
    },
    {
      id: 'm3',
      role: 'BOT',
      text: 'Ответ после забракованного ИИ.',
      entryId: 'price_per_sqm',
      answerSource: 'MODEL_FAILED',
      createdAt: '2026-12-01T19:56:42.000Z',
    },
    {
      id: 'm4',
      role: 'BOT',
      text: 'Ответ поиском по базе.',
      entryId: 'renovation_duration',
      answerSource: 'KEYWORDS',
      createdAt: '2026-12-01T19:56:43.000Z',
    },
    {
      id: 'm5',
      role: 'BOT',
      text: 'Ответ, записанный до появления ИИ.',
      entryId: 'warranty',
      answerSource: null,
      createdAt: '2026-12-01T19:56:44.000Z',
    },
  ],
};

describe('админка: источник ответа бота', () => {
  it('у каждого ответа бота видно, чем он получен, у посетителя и старых ответов пометки нет', async () => {
    const underlying = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(`/admin/chat/sessions/${SOURCES_SESSION_ID}`)) {
        return new Response(JSON.stringify(SOURCES_SESSION), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return underlying(input, init);
    }) as typeof fetch;

    try {
      renderWithProviders(<App />, { route: `/admin/chat/${SOURCES_SESSION_ID}`, user: STAFF });
      await screen.findByRole('heading', { name: 'Разговор из чата' }, { timeout: 3000 });

      const item = (text: string): HTMLElement => {
        const li = screen.getByText(text).closest('li');
        if (!li) throw new Error(`сообщение «${text}» не в элементе списка`);
        return li;
      };

      expect(
        within(item('Да, работаем по всей Армении.')).getByText('Ответ ИИ'),
      ).toBeInTheDocument();
      expect(
        within(item('Ответ после забракованного ИИ.')).getByText(
          'ИИ забракован, ответ из базы знаний',
        ),
      ).toBeInTheDocument();
      expect(
        within(item('Ответ поиском по базе.')).getByText('Из базы знаний'),
      ).toBeInTheDocument();

      // Ровно три пометки: у реплики посетителя и у ответа до ИИ их нет.
      const labels = ['Ответ ИИ', 'ИИ забракован, ответ из базы знаний', 'Из базы знаний'];
      for (const text of ['Вы работаете в Гюмри?', 'Ответ, записанный до появления ИИ.']) {
        const li = screen
          .getAllByText(text)
          .map((node) => node.closest('li'))
          .find((node): node is HTMLLIElement => node !== null);
        expect(li).toBeDefined();
        for (const label of labels) {
          expect(within(li as HTMLElement).queryByText(label)).toBeNull();
        }
      }

      // Контакты из настоящей формы ответа сервера.
      expect(screen.getByRole('link', { name: '+37499099457' })).toBeInTheDocument();
    } finally {
      globalThis.fetch = underlying;
    }
  });
});

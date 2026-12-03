import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locale } from '@db/enums';
import { formatYerevanTime, renderTemplate } from './templates';
import type { NotificationEvent } from './public';

const LOCALES: Locale[] = ['RU', 'HY', 'EN'];
const LINK = 'https://renovateam.am/verify?token=abc123';
const RESET_LINK = 'https://renovateam.am/reset?token=abc123';
const ADMIN_LINK = 'https://renovateam.am/admin/chat/0b2f17c0-0000-4000-8000-000000000001';
const LOGIN_LINK = 'https://renovateam.am/login';
const PASSWORD = 'Xk7pQ2mZ9aRt4w';
/** 6 декабря 2026, 14:37 UTC: в Ереване (UTC+4) 18:37. */
const EXPIRES_AT = new Date('2026-12-06T14:37:00Z');

/** Письма сотрудникам с временным паролем: создание и новый пароль. */
function staffEvents(locale: Locale): NotificationEvent[] {
  return (['STAFF_INVITE', 'STAFF_TEMP_PASSWORD'] as const).map((type) => ({
    type,
    to: 'anna@example.com',
    locale,
    fullName: 'Анна Петросян',
    role: 'ADMIN',
    login: 'anna@example.com',
    temporaryPassword: PASSWORD,
    expiresAt: EXPIRES_AT,
    loginLink: LOGIN_LINK,
  }));
}

/** По одному событию каждого типа — на одной локали. */
function events(locale: Locale): NotificationEvent[] {
  return [
    { type: 'EMAIL_VERIFICATION', to: 'client@example.com', locale, link: LINK },
    { type: 'PASSWORD_RESET', to: 'client@example.com', locale, link: RESET_LINK },
    { type: 'REQUEST_SUBMITTED', to: 'client@example.com', locale, requestNumber: 12 },
    {
      type: 'REQUEST_NEEDS_INFO',
      to: 'client@example.com',
      locale,
      requestNumber: 12,
      comment: 'План БТИ без масштаба',
    },
    { type: 'QUOTE_READY', to: 'client@example.com', locale, requestNumber: 12 },
    {
      type: 'DECISION_MADE',
      to: 'manager@example.com',
      locale,
      requestNumber: 12,
      result: 'ACCEPTED',
    },
    {
      type: 'REQUEST_COMMENT',
      to: 'client@example.com',
      locale,
      requestNumber: 12,
      byStaff: true,
      comment: 'Пришлите, пожалуйста, поэтажный план',
    },
    {
      type: 'REQUEST_COMMENT',
      to: 'manager@example.com',
      locale,
      requestNumber: 12,
      byStaff: false,
      comment: 'План прикладываю',
    },
    {
      type: 'CHAT_LEAD',
      to: 'manager@example.com',
      locale,
      name: 'Ани',
      phone: '+37499099457',
      email: 'ani@example.com',
      question: 'сколько стоит ремонт 60 м² под ключ',
      adminLink: ADMIN_LINK,
    },
    {
      type: 'CHAT_HANDOFF',
      to: 'manager@example.com',
      locale,
      name: 'Ани',
      phone: '+37499099457',
      question: 'хочу поговорить с человеком',
      adminLink: ADMIN_LINK,
    },
  ];
}

describe('шаблоны писем', () => {
  it('ссылка есть и в HTML, и в тексте', () => {
    for (const locale of LOCALES) {
      const message = renderTemplate({
        type: 'EMAIL_VERIFICATION',
        to: 'client@example.com',
        locale,
        link: LINK,
      });

      // В HTML — и кнопкой (href), и текстом рядом: часть почтовиков вырезает
      // оформленные ссылки, адрес должен остаться копируемым.
      expect(message.html).toContain(`href="${LINK}"`);
      expect(message.html.split(LINK).length - 1).toBeGreaterThanOrEqual(3);
      expect(message.text).toContain(LINK);
    }
  });

  it('письмо восстановления ведёт на /reset и называет срок жизни ссылки', () => {
    for (const [locale, ttl] of [
      ['RU', '60 минут'],
      ['HY', '60 րոպե'],
      ['EN', '60 minutes'],
    ] as const) {
      const message = renderTemplate({
        type: 'PASSWORD_RESET',
        to: 'client@example.com',
        locale,
        link: RESET_LINK,
      });

      expect(message.html).toContain(`href="${RESET_LINK}"`);
      expect(message.text).toContain(RESET_LINK);
      expect(message.text, `${locale} ttl`).toContain(ttl);
    }
  });

  it('подставляемые значения экранируются в HTML и остаются как есть в тексте', () => {
    const comment = 'Смета <script>alert("x")</script> & план "БТИ" от O\'Брайена';
    const message = renderTemplate({
      type: 'REQUEST_NEEDS_INFO',
      to: 'client@example.com',
      locale: 'RU',
      requestNumber: 7,
      comment,
    });

    expect(message.html).not.toContain('<script>');
    expect(message.html).toContain('&lt;script&gt;');
    expect(message.html).toContain('&amp;');
    expect(message.html).toContain('&quot;');
    expect(message.html).toContain('&#39;');
    // Текстовая версия — не разметка, экранировать в ней нечего.
    expect(message.text).toContain(comment);
  });

  it('текст сообщения из обсуждения попадает в письмо экранированным', () => {
    const comment = '<b>Срочно</b> & «план БТИ»';
    const message = renderTemplate({
      type: 'REQUEST_COMMENT',
      to: 'client@example.com',
      locale: 'RU',
      requestNumber: 12,
      byStaff: true,
      comment,
    });

    expect(message.html).not.toContain('<b>Срочно</b>');
    expect(message.html).toContain('&lt;b&gt;Срочно&lt;/b&gt;');
    expect(message.html).toContain('&amp;');
    expect(message.text).toContain(comment);
    expect(message.subject).toContain('№12');
  });

  it('ссылка не вырывается из атрибута href', () => {
    const message = renderTemplate({
      type: 'EMAIL_VERIFICATION',
      to: 'client@example.com',
      locale: 'RU',
      link: 'https://renovateam.am/verify?token="><img src=x onerror=alert(1)>',
    });

    expect(message.html).not.toContain('<img');
    expect(message.html).toContain('&quot;&gt;&lt;img');
  });

  it('письмо о лиде — карточка и ссылка в админку, а не пересказ разговора', () => {
    const message = renderTemplate({
      type: 'CHAT_LEAD',
      to: 'manager@example.com',
      locale: 'RU',
      name: 'Ани',
      phone: '+37499099457',
      email: 'ani@example.com',
      question: 'сколько стоит ремонт 60 м² под ключ',
      adminLink: ADMIN_LINK,
    });

    expect(message.text).toContain('Ани');
    expect(message.text).toContain('+37499099457');
    expect(message.text).toContain('ani@example.com');
    expect(message.text).toContain('сколько стоит ремонт 60 м² под ключ');
    expect(message.text).toContain(ADMIN_LINK);
    expect(message.html).toContain(`href="${ADMIN_LINK}"`);
  });

  it('человека позвали без контактов — письмо говорит об этом прямо', () => {
    const message = renderTemplate({
      type: 'CHAT_HANDOFF',
      to: 'manager@example.com',
      locale: 'RU',
      name: '',
      phone: '',
      question: '',
      adminLink: ADMIN_LINK,
    });

    expect(message.text).toContain('Контакты посетитель не оставил');
    expect(message.text).toContain('Вопрос задать не успел');
    // Единственный путь к посетителю — админка, и ссылка на неё обязана быть.
    expect(message.text).toContain(ADMIN_LINK);
  });

  it('имя и вопрос посетителя экранируются: это произвольный текст из чата', () => {
    const message = renderTemplate({
      type: 'CHAT_LEAD',
      to: 'manager@example.com',
      locale: 'RU',
      name: '<b>Ани</b>',
      phone: '+37499099457',
      email: 'ani@example.com',
      question: '<script>alert("x")</script>',
      adminLink: ADMIN_LINK,
    });

    expect(message.html).not.toContain('<script>');
    expect(message.html).not.toContain('<b>Ани</b>');
    expect(message.html).toContain('&lt;script&gt;');
  });

  it('для всех локалей и типов событий заполнены subject, text и html', () => {
    for (const locale of LOCALES) {
      for (const event of [...events(locale), ...staffEvents(locale)]) {
        const message = renderTemplate(event);

        expect(message.subject.trim().length, `${locale}/${event.type} subject`).toBeGreaterThan(0);
        expect(message.text.trim().length, `${locale}/${event.type} text`).toBeGreaterThan(0);
        expect(message.html.trim().length, `${locale}/${event.type} html`).toBeGreaterThan(0);
      }
    }
  });

  it('шапка общая у всех писем, включая письма сотрудникам', () => {
    for (const locale of LOCALES) {
      for (const event of [...events(locale), ...staffEvents(locale)]) {
        const { html } = renderTemplate(event);
        expect(html.startsWith('<!doctype html>')).toBe(true);
        expect(html).toContain('>RenovateAM<');
        expect(html).toContain('max-width:600px');
      }
    }
  });

  it('письма сотрудникам: без оговорки о ценах и со своей строкой вместо «если не запрашивали»', () => {
    for (const locale of LOCALES) {
      for (const event of staffEvents(locale)) {
        const { html, text } = renderTemplate(event);
        for (const body of [html, text]) {
          expect(body, `${locale}/${event.type}`).not.toContain(DISCLAIMER[locale]);
          expect(body, `${locale}/${event.type}`).not.toContain(IGNORE[locale]);
          expect(body, `${locale}/${event.type}`).toContain(STAFF_IGNORE[locale]);
        }
      }
    }
  });

  it('письма сотрудникам: пароль, срок по Еревану и ссылка на /login в HTML и в тексте', () => {
    for (const locale of LOCALES) {
      for (const event of staffEvents(locale)) {
        const { html, text, subject } = renderTemplate(event);
        const where = `${locale}/${event.type}`;
        // Пароль отдельной строкой текста и моноширинным блоком в HTML.
        expect(text, where).toContain(`${SECRET_LABEL[locale]}: ${PASSWORD}`);
        expect(html, where).toMatch(new RegExp(`user-select:all;">${PASSWORD}</span>`));
        expect(html, where).toContain('monospace');
        // Срок: 14:37 UTC это 18:37 в Ереване, с пометкой.
        for (const body of [html, text]) {
          expect(body, where).toContain('06.12.2026 18:37');
          expect(body, where).toContain(YEREVAN[locale]);
          expect(body, where).toContain(LOGIN_LINK);
          expect(body, where).toContain('anna@example.com');
          // Роль называет только письмо о создании (дизайн §10.6).
          if (event.type === 'STAFF_INVITE') expect(body, where).toContain(ROLE[locale]);
        }
        expect(html, where).toContain(`href="${LOGIN_LINK}"`);
        expect(subject, where).toContain('RenovateAM');
        // Пароль не в теме: тема видна в списке писем и в уведомлениях телефона.
        expect(subject, where).not.toContain(PASSWORD);
      }
    }
  });

  it('создание и новый пароль различаются темой и первым абзацем', () => {
    const [invite, reset] = staffEvents('RU').map(renderTemplate);
    expect(invite!.subject).toBe('RenovateAM: доступ в админку');
    expect(reset!.subject).toBe('RenovateAM: новый временный пароль');
    expect(invite!.text).toContain('Для вас создана учётная запись');
    expect(reset!.text).toContain('Прежний пароль больше не действует');
  });

  it('пароль и имя в письме сотруднику экранируются', () => {
    const [event] = staffEvents('RU');
    const message = renderTemplate({
      ...event!,
      fullName: '<b>Анна</b>',
      temporaryPassword: '<i>x</i>',
    } as NotificationEvent);
    expect(message.html).not.toContain('<b>Анна</b>');
    expect(message.html).not.toContain('<i>x</i>');
    expect(message.html).toContain('&lt;i&gt;x&lt;/i&gt;');
  });

  it('срок по Еревану: UTC+4 без перехода на летнее время', () => {
    expect(formatYerevanTime(new Date('2026-12-31T20:05:00Z'))).toBe('01.01.2027 00:05');
    expect(formatYerevanTime(new Date('2026-07-01T00:00:00Z'))).toBe('01.07.2026 04:00');
  });

  it('во всех письмах клиентам и менеджеру — общий макет: шапка, оговорка о ценах и просьба игнорировать', () => {
    for (const locale of LOCALES) {
      for (const event of events(locale)) {
        const { html, text } = renderTemplate(event);

        expect(html.startsWith('<!doctype html>')).toBe(true);
        expect(html).toContain('>RenovateAM<');
        expect(html).toContain('max-width:600px');
        // Цены предварительные + «если вы не запрашивали это письмо» — в обеих версиях.
        for (const line of [DISCLAIMER[locale], IGNORE[locale]]) {
          expect(html, `${locale}/${event.type} html`).toContain(line);
          expect(text, `${locale}/${event.type} text`).toContain(line);
        }
      }
    }
  });

  it('вёрстка почтовая: таблицы и инлайновые стили, без флексбокса, шрифтов и картинок', () => {
    const { html } = renderTemplate({
      type: 'EMAIL_VERIFICATION',
      to: 'client@example.com',
      locale: 'RU',
      link: LINK,
    });

    expect(html).toContain('<table role="presentation"');
    expect(html).not.toMatch(/display:\s*(flex|grid)/);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<button');
    expect(html).not.toMatch(/@font-face|fonts\.googleapis|https?:\/\/[^"']*\.(?:woff|css)/);
    // Действие — оформленная ссылка.
    expect(html).toMatch(/<a class="rn-action" href=/);
  });
});

const DISCLAIMER: Record<Locale, string> = {
  RU: 'предварительные',
  HY: 'նախնական',
  EN: 'preliminary',
};

const IGNORE: Record<Locale, string> = {
  RU: 'просто проигнорируйте его',
  HY: 'պարզապես անտեսեք այն',
  EN: 'simply ignore it',
};

const STAFF_IGNORE: Record<Locale, string> = {
  RU: 'без входа пароль перестанет действовать через 72 часа',
  HY: 'առանց մուտքի գաղտնաբառը կդադարի գործել 72 ժամից',
  EN: 'without a sign-in the password stops working in 72 hours',
};

const SECRET_LABEL: Record<Locale, string> = {
  RU: 'Временный пароль',
  HY: 'Ժամանակավոր գաղտնաբառ',
  EN: 'Temporary password',
};

const YEREVAN: Record<Locale, string> = {
  RU: 'время Еревана',
  HY: 'Երևանի ժամանակով',
  EN: 'Yerevan time',
};

const ROLE: Record<Locale, string> = {
  RU: 'Администратор',
  HY: 'Ադմինիստրատոր',
  EN: 'Administrator',
};

describe('письма без «нейросетевых» знаков', () => {
  /**
   * Решение заказчика (декабрь 2026): ни тире, ни многоточия одним знаком,
   * ни точки посередине, ни стрелок, ни «лапок» в том, что видит клиент.
   * Проверяется исходник шаблонов без комментариев: туда попадает каждая
   * строка каждого письма на всех трёх языках.
   */
  it('ни в темах, ни в текстах писем, ни в макете', () => {
    for (const file of ['templates.ts', 'email-layout.ts']) {
      const code = readFileSync(join(__dirname, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      const lines = code.split('\n').filter((line) => /[—–…·→“”]/.test(line));
      expect(lines, file).toEqual([]);
    }
  });
});

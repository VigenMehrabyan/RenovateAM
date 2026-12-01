# Эксплуатация RenovateAM

Как это развёрнуто, чем управляется и что делать, когда сломалось.
Версия от 1 декабря 2026.

---

## 1. Карта развёртывания

```
посетитель → renovateam.am (Netlify, статика React)
                   │  /api/v1/* проксируется
                   ▼
            api.renovateam.am (Railway, сервис RenovateAM, NestJS)
                   │                    │
                   ▼                    ▼
        Postgres (Railway, том)   Cloudflare R2 (файлы)
                   │
                   ├── Resend (письма)
                   ├── Telegram (@Renovateam_alerts_bot)
                   └── Anthropic (ответы чат-бота)
```

Идентификаторы Railway (нужны для API и MCP):

- проект `d3fca393-258a-4640-b597-831181fc4cda`
- сервис API `b2819d80-8c7f-4b59-a2ea-ee25ab3e2c31`
- сервис Postgres `c5b97f45-70c5-4ecc-a1ad-8a9b239366fb`
- окружение production `38e813ef-3a5d-472a-a974-3f289b534fb4`

Netlify: проект `renovateam`, site id `df0b345c-ea57-4c79-8e31-e6d96111108f`.

DNS у name.am: `A` на Netlify, `CNAME www` на `renovateam.netlify.app`,
`CNAME api` на домен Railway. Плюс записи Resend (DKIM, SPF, DMARC).

## 2. Деплой

Пуш в `main` → Railway собирает API, Netlify собирает фронтенд. Всё.

Перед деплоем Railway выполняет `preDeployCommand`:
`pnpm --filter @renovateam/api db:setup && pnpm --filter @renovateam/api db:seed`.
То есть миграции и сиды применяются сами. Новая миграция едет вместе с кодом
и не требует ручных действий.

Если деплой не стартовал после пуша — Railway потерял связь с GitHub,
см. `docs/INCIDENTS.md`, раздел «Railway перестал слышать GitHub».

## 3. Переменные окружения (сервис RenovateAM)

| Переменная | Назначение | Замечание |
|---|---|---|
| `DATABASE_URL` | подключение к Postgres | ссылка на сервис Railway |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | подпись токенов | смена разлогинивает всех |
| `APP_URL` | адрес фронтенда для ссылок в письмах | |
| `STORAGE_DRIVER` | `s3` в проде, `memory` в тестах | в проде `memory` запрещён кодом |
| `S3_ENDPOINT` | адрес R2 | **без** сегмента юрисдикции (`.us.`) |
| `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION` | доступ к R2 | `S3_REGION=auto` |
| `MAIL_DRIVER` | `resend` в проде | |
| `RESEND_API_KEY`, `MAIL_FROM` | отправка писем | отправитель только с подтверждённого домена |
| `MANAGER_EMAIL` | куда уходят лиды и уведомления | |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | уведомления в Telegram | пусто — канал не регистрируется |
| `CHAT_LLM_ENABLED` | ответы моделью | **ровно** `true`, иначе выключено |
| `ANTHROPIC_API_KEY` | ключ Anthropic | уходит заголовком `Authorization: Bearer` |
| `CHAT_LLM_MODEL` | модель | по умолчанию `claude-haiku-5-5` |
| `CHAT_LLM_DAILY_LIMIT` | предел обращений к модели в сутки | по умолчанию 300 |
| `SEED_ADMIN_*` | первый администратор | используется сидом |

Три правила, на которых уже обжигались:

1. Переменные ставятся **на сервис RenovateAM**. На Postgres они не делают ничего.
2. Имена чувствительны к регистру и к каждой букве. `Chat_llm_enabled` и
   `ANTROPHIC_API_KEY` — это не те переменные, которые читает код.
3. Значения-флаги сравниваются строго: `CHAT_LLM_ENABLED` включает ИИ только
   при значении `true`. `True`, `TRUE`, `1`, `yes` — это «выключено».

## 4. Логи

Railway → сервис → Deployments → View logs, либо через MCP `get-logs`.
Полезные фильтры:

- `llm_fallback` — чат ответил ключевыми словами вместо модели; в строке
  указана причина и ответ Anthropic;
- `CHAT_LEAD` — лид из чата: видно, ушло ли письмо и сообщение в Telegram;
- `EMAIL_DELIVERY_FAILED` — отказ почтового канала.

## 5. Ключи: как менять

Общее правило: ключ меняется **у поставщика**, а не только в Railway. Смена
значения в Railway старый ключ не отзывает.

- **R2**: Cloudflare → R2 → API-токены → создать новый, вписать, удалить старый.
- **Resend**: консоль Resend → API Keys → новый ключ.
- **Telegram**: `/revoke` в `@BotFather` — выдаёт новый токен, старый умирает.
- **Anthropic**: `platform.claude.com/settings/keys` → Delete старого, Create
  нового. Ключ показывается один раз.
- **JWT**: любая случайная строка от 32 символов. После смены все пользователи
  заходят заново — это нормально.
- **Пароль базы**: Railway умеет менять сам, `DATABASE_URL` обновится ссылкой.

После смены нужен деплой: контейнер читает переменные при старте.

## 6. Чат-бот: включение ИИ

1. Ключ Anthropic в `ANTHROPIC_API_KEY`.
2. `CHAT_LLM_ENABLED=true`.
3. Деплой.
4. Проверка: спросить бота то, чего нет в ключевых словах, например «вы
   работаете в Гюмри?». Живой ответ — работает. «Не уверен, что правильно
   понял» — смотреть `llm_fallback` в логах, там будет причина.

Стоимость при нынешнем объёме — центы в месяц: один ответ это примерно
полторы тысячи входящих токенов и полторы сотни исходящих.

## 7. Если всё плохо

- **Откат деплоя**: Railway → Deployments → на предыдущем ⋮ → Rollback.
  Фронтенд откатывается так же в Netlify.
- **База**: у сервиса Postgres есть резервные копии и восстановление на момент
  времени (Railway → Postgres → Backups).
- **Чат**: `CHAT_LLM_ENABLED=false` возвращает ответы по ключевым словам, не
  трогая остального.
- **Файлы**: `STORAGE_DRIVER` в проде менять нельзя — код специально падает на
  старте, если в production стоит `memory`.

# Эксплуатация RenovateAM

Как это развёрнуто, чем управляется и что делать, когда сломалось.
Версия от 3 декабря 2026.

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

Миграции применяет `apps/api/prisma/apply-migrations.ts`: каждый файл в своей
транзакции, отметка в таблице `_migrations`, в лог деплоя строка
`применена миграция <имя>`, в конце `миграции применены`. Если миграция упала,
деплой не стартует, а прежний контейнер продолжает работать.

### Миграция 0007 (архив, удаление, журнал действий)

`0007_admin_archive_delete` применяется тем же `preDeployCommand`
автоматически, руками ничего не запускать. Что она делает:

- `requests.archived_at`, `requests.archived_by_id` (nullable, FK на `users`);
- `status_log.is_manual` (`DEFAULT FALSE`);
- типы `AdminActionType`, `AdminActionTarget`, таблица `admin_actions`;
- таблица `chat_deleted_model_calls`.

Ни одна существующая строка не меняется, все шаги идемпотентны
(`IF NOT EXISTS`). Обратная совместимость проверена: код предыдущей версии на
новой схеме прошёл у `qa` 535 тестов из 535. Поэтому откат кода не требует
отката схемы (см. §7).

Перед выкаткой, в которой появляется необратимое удаление, нужна резервная
копия базы (§8). Сайт и сервер выкатываются одним пушем: новый сайт со
старым сервером не работает, пока Railway собирается (около минуты),
админка может показывать ошибки. Проверять начинают, когда оба деплоя
зелёные.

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
- `request_storage_cleanup_failed`: заявка удалена, но часть её файлов
  осталась в R2 (подробнее §9);
- `admin_audit_write_failed`: действие администратора выполнено, а строка
  журнала не записалась (подробнее §9);
- `request_deleted`, `chat_lead_deleted`, `request_bulk_item_failed`,
  `chat_lead_delete_failed`: удаление заявок и лидов, по строке на запись.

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

Стоимость. Claude Haiku 5.5 — $0,10 за миллион входящих токенов и $0,50 за
миллион исходящих (при промпте до 100 тысяч токенов). Системный промпт с
декабря 2026 — вся база знаний и справочник сайта, около 15–16,5 тысяч
символов (порядка 6–10 тысяч токенов); он помечен для кэша, и повторные
запросы читают его в десять раз дешевле. Один ответ — примерно от $0,0003 (из
кэша) до $0,0012 (без кэша); ответ с калькулятором — два запроса. Потолок при
дневном лимите 300 ответов — порядка $20 в месяц, при обычном трафике —
центы и единицы долларов. Точные цифры — в консоли Anthropic (Usage).

Проверка калькулятора в чате: «примерно 50 квадратов» — ответ с вилкой «от …
до …» и кнопками «Посчитать цену» и «Оставить заявку», в логе строка
`llm_tool name=calculate_estimate error=false`. Проверка рамок: «какая завтра
погода» — «Данный запрос не по теме…», в логе `llm_off_topic`.

## 7. Если всё плохо

- **Откат деплоя**: Railway → Deployments → на предыдущем ⋮ → Rollback.
  Фронтенд откатывается так же в Netlify.
- **База**: на 3 декабря 2026 у тома `postgres-volume` нет ни одной резервной
  копии и нет расписания (проверено через Railway MCP). Восстановления на
  момент времени тоже нет. Как сделать копию, §8.
- **Откат выкатки 0007** (архив, удаление, права): Railway, Deployments, на
  предыдущем успешном деплое меню, Rollback, и тут же Netlify, Deploys,
  предыдущий деплой, Publish deploy (сайт и сервер откатываются вместе).
  Схему не трогать: старый код на ней работает, а `db:setup` старого
  деплоя миграцию 0007 не видит и пропускает. После отката: архивные заявки
  снова видны в общей очереди (старый код не знает `archived_at`, признак
  остаётся в базе и вернётся при новой выкатке); журнал действий не
  пишется; дневной лимит модели не учитывает обращения удалённых разговоров.
  Удалённые заявки и лиды откат не возвращает, только восстановление из
  копии.
- **Чат**: `CHAT_LLM_ENABLED=false` возвращает ответы по ключевым словам, не
  трогая остального.
- **Файлы**: `STORAGE_DRIVER` в проде менять нельзя — код специально падает на
  старте, если в production стоит `memory`.

## 8. Резервная копия базы

Состояние на 3 декабря 2026: том `postgres-volume` (сервис Postgres, 500 МБ),
резервных копий 0, расписаний 0. Публичного TCP-адреса у базы нет.

**Снимок тома** (Railway, Postgres, вкладка Backups, New backup; или через
MCP `create-service-backup` с проектом, сервисом Postgres
`c5b97f45-70c5-4ecc-a1ad-8a9b239366fb` и окружением production). Ручные
копии и расписание (`DAILY`, `WEEKLY`, `MONTHLY`) есть только на тарифе Pro;
на Hobby Railway откажет. Восстановление снимка заменяет том целиком: всё,
что записано после снимка, пропадёт.

**Логический дамп** (на любом тарифе; удобнее, если надо вернуть одну
удалённую заявку, а не всю базу). Через Railway CLI войти в контейнер
Postgres:

```
railway ssh --project d3fca393-258a-4640-b597-831181fc4cda \
  --environment 38e813ef-3a5d-472a-a974-3f289b534fb4 \
  --service c5b97f45-70c5-4ecc-a1ad-8a9b239366fb
```

и внутри:

```
psql -U "$PGUSER" -d "$PGDATABASE" -c "SELECT pg_size_pretty(pg_database_size(current_database()))"
pg_dump -U "$PGUSER" -d "$PGDATABASE" -Fc -f /var/lib/postgresql/data/backup-YYYY-MM-DD.dump
ls -la /var/lib/postgresql/data/backup-*.dump
```

Дамп лежит на том же томе: от удаления строк он спасает, от потери тома нет.
Пароль не печатать и в файлы не писать: `$PGUSER`, `$PGDATABASE` и пароль
контейнер берёт из своих переменных.

## 9. Админка: журнал действий, удаление, лимит модели

### Журнал действий `admin_actions`

Одна строка на каждую **выполненную** запись массовой операции (пропущенные
и неудавшиеся не пишутся). Действия: `REQUEST_ARCHIVE`, `REQUEST_RESTORE`
(в том числе автовозврат по сообщению клиента, `details.reason =
"CLIENT_MESSAGE"`, актор клиент), `REQUEST_DELETE`, `REQUEST_STATUS_MANUAL`,
`CHAT_LEAD_DELETE`. Поля: кто (`actor_id`, `actor_role` на момент действия),
что, над чем (`target_type`, `target_id`, `target_number`), операция
(`operation_id`, `operation_size`), `details` (статусы, числа, коды).
`target_id` без внешнего ключа: строка переживает удаление объекта.

Контактов клиента в журнале нет и быть не должно: ни имени, ни телефона,
ни почты, ни адреса, ни переписки. Единственный текст клиента: снятое
решение по смете в `details.decision` при ручном выходе из «Принята» или
«Отклонена». Его не копировать за пределы базы.

Где выполнять SQL: Railway, сервис Postgres, вкладка Data (запросы к базе),
или `psql` внутри контейнера (§8). Последние действия, имя показывается
только у сотрудников:

```sql
SELECT a.created_at, a.action, a.target_type, a.target_number, a.target_id,
       a.actor_role,
       CASE WHEN a.actor_role <> 'CLIENT' THEN u.full_name END AS staff_name,
       a.operation_id, a.operation_size, a.details
  FROM admin_actions a
  LEFT JOIN users u ON u.id = a.actor_id
 ORDER BY a.created_at DESC
 LIMIT 50;
```

История одной заявки: `WHERE a.target_type = 'REQUEST' AND a.target_number = 123`.
Одна массовая операция: `WHERE a.operation_id = '<uuid>'`.

### `event=request_storage_cleanup_failed`

Строка `error`: `request=<id> number=<n> failed=<k> keys=<ключи> error=<текст R2>`.
Заявка из базы удалена (в отчёте `DONE`, `filesNotDeleted = k`), а `k`
объектов в R2 остались сиротами. Что делать: прочитать `error` (это ответ
R2 дословно; `SignatureDoesNotMatch` или `AccessDenied` значит ключи R2,
см. `INCIDENTS.md`), починить причину и удалить перечисленные ключи в
Cloudflare, R2, бакет `renovateam-files`. Сама заявка уже удалена, повтор
операции её не найдёт.

Тишина в логе не доказывает удаление: R2, как и S3, отвечает успехом на
удаление несуществующего ключа. Проверка в бою: до удаления получить ссылку
на файл заявки, после удаления открыть её в течение 15 минут, должно быть
`404 NoSuchKey`.

### `event=admin_audit_write_failed`

Строка `error`: `entry=<JSON записи> error=<текст базы>`. Действие уже
выполнено и закоммичено (заявка удалена, статус сменён), а строка журнала
не записалась. Администратору ошибка не показывается. Что делать: прочитать
`error`, починить причину, восстановить строку из JSON:

```sql
INSERT INTO admin_actions (id, actor_id, actor_role, action, target_type,
       target_id, target_number, operation_id, operation_size, details, created_at)
VALUES (gen_random_uuid(), '<actorId>', '<actorRole>', '<action>', '<targetType>',
        '<targetId>', <targetNumber или NULL>, '<operationId>', <operationSize>,
        '<details как JSON>'::jsonb, '<время строки лога>');
```

### Дневной лимит модели и `chat_deleted_model_calls`

Лимит (`CHAT_LLM_DAILY_LIMIT`, по умолчанию 300) считается по сообщениям чата
с `answer_source` `MODEL` или `MODEL_FAILED` за сутки UTC. Удаление лида
стёрло бы эти сообщения и вернуло бы деньги в лимит, поэтому при удалении
обращения разговора переносятся в `chat_deleted_model_calls` (`day`,
`calls`) в той же транзакции, а подсчёт складывает обе величины. Расход за
сегодня:

```sql
SELECT
  (SELECT COUNT(*) FROM chat_messages
    WHERE answer_source IN ('MODEL', 'MODEL_FAILED')
      AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS live,
  (SELECT COALESCE(SUM(calls), 0) FROM chat_deleted_model_calls
    WHERE day = (now() AT TIME ZONE 'UTC')::date) AS deleted;
```

Сумма `live + deleted` до и после удаления лида одинакова. Таблицу руками не
править и не чистить.

### Права

Права вычисляются по роли из access-токена (`/auth/me` отдаёт
`permissions`). Роль в токен попадает при входе и при обновлении токена
(раз в 15 минут, `ACCESS_TOKEN_TTL` в проде не задан). Значит, после смены
роли в базе новая роль начинает действовать после повторного входа, а старая
может жить до 15 минут.


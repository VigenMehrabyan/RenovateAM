# План: клик по строке, архив и удаление, статусы без ограничений, права

Шаг 2 цикла (`.claude/skills/agile-cycle/SKILL.md`). Дата 3 декабря 2026.
Вход: `docs/requirements/2026-12-admin-archive-delete.md` (81 критерий,
раздел «7а. Решения заказчика» главнее рекомендаций в тексте).
Автор: product-manager. Кода нет, это план и граница работ.

Коротко: на сервере появляется каркас прав (одна таблица «роль, права»),
признак архива у заявки, журнал действий администратора (новый модуль
`audit`), массовые операции над заявками и лидами чата с отчётом по каждой
записи, ручная смена статуса администратором вне графа. Сайт получает вкладки,
чекбоксы, выбор «всё по фильтру», диалоги подтверждения и клик по всей строке.
Новых эндпоинтов 6 (4 массовые операции и 2 предпросмотра), новых кодов
ошибок в конверте 2 (`SELECTION_CHANGED`, `SELECTION_TOO_LARGE`), изменённых
ответов 6. Переменных окружения не добавляется.

План дополнен по вопросам дизайнера
(`docs/requirements/2026-12-admin-archive-delete-design.md`, раздел 10) и
решениям ведущего от 3 декабря: предпросмотр состава, `422
SELECTION_TOO_LARGE` при M больше 500 без «обработать первые 500», новое
число в `details` ответа `409`, карточки вместо таблицы на телефоне.

---

## 1. Архитектурные решения

### Р-1. Каркас прав

- **Где живёт карта.** Один файл `apps/api/src/common/auth/permissions.ts`:
  перечень прав (`PERMISSIONS`, тип `Permission`), `ALL_PERMISSIONS`,
  таблица `DEFAULT_ROLE_PERMISSIONS: Record<string, readonly Permission[]>`
  (для трёх ролей `satisfies Record<UserRole, ...>`), DI-токен
  `ROLE_PERMISSIONS`. ADMIN = `ALL_PERMISSIONS` (не список, а ссылка на
  перечень: новое право у супер-админа появляется само). CLIENT = `[]`:
  права клиента на своё держатся на владении, а не на праве.
  Почему `common`, а не модуль: таблица нужна guard-у, всем модулям и ни
  одной таблицы БД не трогает; модулем с публичным сервисом она бы только
  добавила слой.
- **Как права попадают к запросу.** `JwtAuthGuard` после проверки токена
  кладёт в `request.user` поле `permissions`, вычисленное по роли из токена и
  таблице из токена `ROLE_PERMISSIONS` (провайдер в `AppModule`,
  `useValue: DEFAULT_ROLE_PERMISSIONS`). В токен права не пишутся (К-П5.5).
  Неизвестная роль даёт пустой набор. Тип `AuthUser` получает
  `permissions: readonly Permission[]`; тип `Actor = { id; role; permissions }`
  объявляется там же и идёт во все публичные методы, где сегодня
  `actor: { id, role }`.
- **Проверка на эндпоинте.** Декоратор `@RequirePermissions(...perms)`
  (`common/decorators/require-permissions.decorator.ts`) и глобальный
  `PermissionsGuard` (`common/guards/permissions.guard.ts`, регистрируется
  `APP_GUARD` после `JwtAuthGuard`). Метаданные класса и метода
  **объединяются** (`getAllAndMerge`): нужен каждый из перечисленных. Нет
  права: `403 FORBIDDEN`. `RolesGuard` и `@Roles` удаляются.
- **Проверки внутри сервисов** (К-П5.3) идут по `actor.permissions`:
  чтение чужой заявки `requests.read_all`, комментарий в чужой
  `requests.comment`, смета `quotes.download`, файл `files.download_any`,
  смена статуса `requests.status.change` / `requests.status.change_any`.
  `isStaffRole` в `status-machine.ts` остаётся (на нём держится
  `status-machine.test.ts`, К-П3.2 запрещает его правку), но выражается правом:
  `DEFAULT_ROLE_PERMISSIONS[role]` содержит `admin.access`; сервисы его больше
  не вызывают. `notifyComment` определяет сторону переписки
  (`authorRole !== CLIENT`), это не право, как и `DiscussionPanel.tsx:75`.
- **Фиктивная роль в тесте** (К-П5.6): тест подменяет `ROLE_PERMISSIONS`
  через `overrides` в `test/harness.ts`, подписывает access-токен с ролью
  `TEST_ROLE` и ходит только в читающие эндпоинты (роль в БД пишется enum-ом
  `UserRole`, писать фиктивной ролью нельзя, и это не нужно).
- **Фронт.** Права приходят в `GET /auth/me` и в `POST /auth/login`
  (`user.permissions`), вычисленные по роли из токена (то есть ровно то, что
  проверяет сервер). Хелпер `can(user, permission)` в
  `features/auth/auth-context.tsx`; `isStaff(user)` становится
  `can(user, 'admin.access')`. Скрытая кнопка не защита, сервер проверяет всегда.

### Р-2. Архив

- Колонки `requests.archived_at TIMESTAMPTZ(3) NULL` и
  `requests.archived_by_id UUID NULL` (FK на `users`, `ON DELETE SET NULL`).
  Связи Prisma с `User` не заводим (как у `chat_sessions`): модель `User`
  принадлежит `auth`, имя архивировавшего берётся через
  `AuthPublicService.getUsersByIds`.
- Архив и возврат **не трогают `updated_at`**: кабинет клиента сортирует по
  нему, и перестановка строк нарушила бы К-П2.1 и К-П2.20. Поэтому запись
  через `$executeRaw` своей таблицы
  (`UPDATE requests SET archived_at = now(), archived_by_id = $2 WHERE id = $1 AND archived_at IS NULL`),
  а не `prisma.request.update` с `@updatedAt`.
- Архив в `status_log` не пишется (К-П2.8), только в журнал действий.
- **Видимость.** Без права `requests.archive.view` архивная заявка не
  существует: `404 NOT_FOUND` на карточку, смену статуса, смету (загрузка и
  ссылка), `GET /requests/:id` и `POST /requests/:id/comments` со стороны
  сотрудника. Клиент-владелец видит свою заявку как раньше. Проверка одна,
  в `requests` (хелпер видимости по `actor`), а не в каждом контроллере.
- **Автовозврат** (К-П2.21): в `RequestsService.addComment`, если автор
  владелец заявки и `archived_at IS NOT NULL`, снятие архива идёт в **той же
  транзакции**, что вставка сообщения (обе таблицы принадлежат `requests`).
  После коммита: запись в журнал действий (`REQUEST_RESTORE`,
  `details.reason = "CLIENT_MESSAGE"`, актор клиент), письмо менеджеру как
  сегодня. Сотрудник, пишущий в архивную заявку, архив не снимает (К-П2.9).

### Р-3. Журнал действий администратора

- Новый модуль `apps/api/src/modules/audit` (листовой, без зависимостей),
  таблица `admin_actions`, `/// @owner: audit`, публичный сервис
  `AUDIT_PUBLIC_SERVICE` с одним методом `record(entry)`. Почему не `admin`:
  писать в журнал должны `requests` (автовозврат, ручной статус, удаление) и
  `chat` (удаление лидов), а `admin` сам зависит от `requests`, получился бы
  цикл.
- Поля: `id`, `actor_id` (FK на users, `SET NULL`), `actor_role` (снимок),
  `action` (`REQUEST_ARCHIVE`, `REQUEST_RESTORE`, `REQUEST_DELETE`,
  `REQUEST_STATUS_MANUAL`, `CHAT_LEAD_DELETE`), `target_type` (`REQUEST`,
  `CHAT_SESSION`), `target_id` (без FK: строка переживает удаление объекта),
  `target_number`, `operation_id` (одна массовая операция), `operation_size`
  (сколько в операции), `details JSONB`, `created_at`. Одна строка на
  каждую **выполненную** запись; пропущенные не пишутся.
- Без контактов клиента (К-П4.11, 7а.7): в `details` только статусы, числа,
  коды и текст решения клиента (см. Р-5). Имя, телефон, почта, адрес, текст
  переписки в журнал не попадают.
- Транзакции через модули в проекте запрещены (`ARCHITECTURE.md` §2.1),
  поэтому запись в журнал идёт **после** коммита действия. `record` не
  бросает исключений: сбой пишется в лог `error` строкой
  `event=admin_audit_write_failed` со всеми полями записи, чтобы её можно было
  восстановить.

### Р-4. Удаление заявки

Оркеструет `requests` (владелец агрегата); `admin` только разбирает выбор и
зовёт публичный метод.

1. Ключи файлов: `FilesPublicService.listStorageKeysByRequest(requestId)`
   (новый): все строки `files` с этим `request_id`, подтверждённые и нет,
   включая вложения переписки (К-П2.12).
2. Транзакция `requests`: `SELECT ... FOR UPDATE` строки заявки, ключи смет
   `quotes.file_key` (все версии), снимок для журнала (номер, статус, есть ли
   смета и решение), `DELETE FROM requests`. Каскад БД убирает
   `status_log`, `decisions`, `quotes`, `comments`, `comment_files`, `files`
   (FK уже `ON DELETE CASCADE`, код модуля в чужую таблицу не ходит).
3. После коммита: `FilesPublicService.deleteObjects(keys)` (новый) удаляет
   объекты R2 **по одному ключу** штатным `DeleteObjectCommand` с
   параллельностью 8. Пакетный `DeleteObjects` сознательно не берём: он
   требует контрольной суммы тела, а R2 на этом проекте уже отвергал
   контрольные суммы SDK (`INCIDENTS.md`, «Файлы не прикрепляются», п.1);
   одиночное удаление проверено в бою 1 декабря. Метод не бросает, возвращает
   `failedKeys`; ошибка поставщика пишется в лог дословно
   (`event=request_storage_cleanup_failed request=<id> number=<n> failed=<k> keys=<...> error=<текст R2>`).
4. Отчёт: заявка `DONE`, `filesNotDeleted = failedKeys.length` (К-П2.13).
5. Журнал: `REQUEST_DELETE`, `details = { status, hadQuote, hadDecision, filesNotDeleted }`.

Массовое удаление: шаги 1-2 по каждой заявке в своей транзакции (К-П2.31),
сбой одной заявки даёт `FAILED` и не трогает остальные; шаг 3 после всех
заявок, ключи всех удалённых сразу. Время: БД-фаза 500 заявок по замеру
backend; R2-фаза при 3 объектах на заявку около 1500 удалений / 8 потоков.
Backend замеряет БД-фазу на тестовой базе и пишет цифры в отчёт (К-П2.28).

Известное окно гонки: файл, привязанный к заявке между шагом 1 и шагом 2,
уйдёт каскадом, а его ключ мы не узнаем: объект в R2 станет сиротой без
строки в логе. Окно миллисекундное; требования (§5) принимают сироту как
редкий случай, чистильщик в бэклоге (п.5). Привязка к уже удалённой заявке
(`attachToRequest`, `createUploadUrl` с `requestId`, `createComment`) ловит
нарушение FK и отвечает `404 NOT_FOUND`, а не 500.

### Р-5. Смена статуса администратором

- `checkTransition` получает третий вид актора `ADMIN_ANY` (у кого
  `requests.status.change_any`); режимы `STAFF` и `CLIENT_OWNER` не
  меняются, `status-machine.test.ts` проходит без правок (К-П3.2).
- Правила `ADMIN_ANY`: `to === from` даёт `INVALID_TRANSITION` (409);
  комментарий обязателен (`422 COMMENT_REQUIRED`), если цель `NEEDS_INFO`,
  `ACCEPTED`, `REJECTED` или если прежний статус `ACCEPTED`/`REJECTED`;
  остальное разрешено. Инвариант `QUOTE_READY` без текущей сметы остаётся
  (`409 QUOTE_REQUIRED`, проверка в сервисе, как сегодня).
- Пометка «вручную»: новая колонка `status_log.is_manual`, `true`, если
  переход не разрешён обычному сотруднику (`!canTransition(from, to)` или
  цель `ACCEPTED`/`REJECTED`). Чистая функция `isManualTransition(from, to)`
  в `status-machine.ts`. Каждый ручной переход дополнительно пишется в журнал
  действий (`REQUEST_STATUS_MANUAL`, `details = { from, to, comment, decision? }`).
- Ручные `ACCEPTED`/`REJECTED`: `Decision` **не создаётся** (К-П3.5).
- Выход из `ACCEPTED`/`REJECTED`: если есть `Decision`, он удаляется в той
  же транзакции, что смена статуса и запись `status_log`; снимок
  (результат, причина, комментарий клиента, дата) уходит в
  `admin_actions.details.decision`. **Решение PM, на подтверждение:** не в
  комментарий `status_log`, потому что тот виден клиенту в кабинете
  (`CabinetRequestPage.tsx:509`), ограничен 2000 знаков (комментарий админа
  до 2000 плюс комментарий клиента до 2000 не помещаются) и был бы машинным
  русским текстом у армяноязычного клиента. Текст решения при этом не
  теряется (7а.4), он в журнале действий.
- **Защита от гонки** (К-П3.7): запись делает
  `tx.request.updateMany({ where: { id, status: from }, ... })`; ноль строк
  значит, статус уже другой (или заявки нет): `409 INVALID_STATUS_TRANSITION`
  (или `404 NOT_FOUND`), в журнал ничего. `fromStatus` в `status_log` равен
  условию `where`, то есть всегда правдив. То же условие получает
  `decide()` клиента: проигравший в гонке с админом получает 409, а не
  затирает чужой переход.
- Письма как сегодня (К-П3.10, 7а.6): `NEEDS_INFO` и `QUOTE_READY` уходят
  клиенту и при ручной смене; `DECISION_MADE` только из решения клиента.
- Архив смена статуса не трогает (К-П3.12): `archived_at` вне `data`.
- Имя автора перехода: `StatusLogView` получает `actorName` (через
  `getUsersByIds`) и `manual`. Клиенту `actorName` всегда `null` (К-П3.8).

### Р-6. Удаление лидов чата и дневной лимит модели

- Удаление лида: транзакция `chat`: `SELECT ... FOR UPDATE` сессии (новое
  сообщение посетителя в этот момент ждёт блокировку и затем падает на FK),
  подсчёт её сообщений с `answer_source IN ('MODEL','MODEL_FAILED')` по дням
  UTC, прибавка к счётчику, `DELETE FROM chat_sessions` (сообщения уходят
  каскадом).
- **Лимит не сбрасывается так:** новая таблица
  `chat_deleted_model_calls (day DATE PRIMARY KEY, calls INT)`, владелец
  `chat`. При удалении разговора его обращения к модели переносятся в неё
  (`INSERT ... ON CONFLICT (day) DO UPDATE SET calls = calls + EXCLUDED.calls`)
  в той же транзакции. `countModelCalls(since)` = сообщения за сутки +
  `calls` за этот день. Горячий путь чата не меняется (ни одной новой записи
  на сообщение), обратного заполнения не нужно, переносится всё, а не только
  сегодняшнее, чтобы статистика расхода по дням не врала. Почему не мягкое
  удаление: оно требует фильтра `deleted_at` во всех запросах чата и задания
  на окончательную чистку, которого в проекте нет; почему не отдельный счётчик
  на каждое обращение: он меняет горячий путь и требует переноса сегодняшнего
  расхода в день выкатки. Пункт 8 бэклога требований этим решением закрыт.
- Посетитель, чей разговор удалили: `appendMessages`, `saveContacts`,
  `requestHandoff` ловят отсутствие сессии (P2025, P2003) и отвечают
  `404 CHAT_SESSION_NOT_FOUND`, виджет молча начинает новую сессию (К-П4.9).
  Если в этот момент уже был сделан запрос к модели, его ответ не
  сохранится и в лимит не попадёт: недосчёт одного обращения, принимаем.
- «Все по фильтру» в чате = только лиды списка (`lead_captured_at` или
  `handoff_requested_at` не пусты) с фильтром `handled`. Анонимные разговоры
  не затрагиваются ни в каком режиме: по `ids` сессия не-лид даёт
  `SKIPPED NOT_FOUND` (К-П4.5, 7а.11).
- Журнал: `CHAT_LEAD_DELETE`, `details = { handled, handoffRequested, messages }`,
  без контактов (К-П4.11). Лог: `event=chat_lead_deleted session=<id>`,
  тоже без контактов.

### Р-7. «Выбрать всё по фильтру» и массовые операции

- Один формат выбора на оба списка: либо `ids` (1-100, UUID, без повторов),
  либо `filter` + `expectedTotal`. Ровно одно из двух.
- Сервер сам пересчитывает область по фильтру и вкладке. Больше 500: ничего
  не делает, `422 SELECTION_TOO_LARGE` (решение ведущего: «обработать первые
  500 и повторить» не делаем, сайт просит сузить фильтры). Число не равно
  `expectedTotal`: ничего не делает, `409 SELECTION_CHANGED`. Порядок
  проверок: тело (422 `VALIDATION_FAILED`), право (403), пересчёт, предел
  (422 `SELECTION_TOO_LARGE`), сравнение (409), выполнение.
- Числа в ошибках: элемент `details` получает необязательное поле
  `value?: number` (`ApiErrorBody` в `error-codes.ts`; на сайте
  `ApiErrorDetail` в `lib/http.ts`). Обратно совместимо: прежние `details`
  его не несут. `409`: `[{ field: 'total', code: 'MISMATCH', value: <новое M> }]`;
  `422 SELECTION_TOO_LARGE`: `[{ field: 'total', code: 'TOO_LARGE', value: <M> }, { field: 'limit', code: 'MAX', value: 500 }]`.
- **Предпросмотр** (К-П2.16, К-П2.7, К-П4.4): для режима «все по фильтру» у
  сайта нет состава выбора, поэтому диалог перед подтверждением зовёт
  предпросмотр (тот же формат выбора, без `expectedTotal`, ничего не меняет):
  для заявок `total`, `byStatus`, до 10 номеров заявок со сметой или решением
  клиента и их общее число; для лидов `total`, `unhandled`,
  `handoffUnhandled`. Работает и для `ids` (карточка и выбор на странице),
  чтобы диалог строился одним путём. «Есть смета» = есть хотя бы одна строка
  `quotes`; «есть решение» = есть `decisions`.
- Список ids фиксируется в момент сверки; заявки, появившиеся позже, в
  операцию не попадают.
- Каждая запись в своей транзакции; ответ всегда `200` с отчётом, если
  запрос корректен и права есть (К-П2.30). Повтор безопасен: уже сделанное
  даёт `SKIPPED` (К-П2.33). Повтор после `401` и обновления токена
  (`apps/web/src/lib/http.ts`) поэтому тоже безопасен.
- Стабильный порядок списка (К-П2.37): `ORDER BY created_at <dir>, number <dir>`.
- Пределы и порог ввода числа: константы `BULK_MAX_IDS = 100`,
  `BULK_MAX_BY_FILTER = 500` (сервер и сайт), `TYPED_CONFIRM_THRESHOLD = 5`
  (сайт).

---

## 2. Миграция `apps/api/prisma/migrations/0007_admin_archive_delete/migration.sql`

Существующие: `0001_init` ... `0006_chat_answer_source`, следующий номер
`0007`. Раннер оборачивает файл в `BEGIN/COMMIT`, поэтому без
`CONCURRENTLY`. Все шаги идемпотентны, ни одна существующая строка не
меняется, все новые колонки nullable или с `DEFAULT`: старый код работает на
новой схеме, откат деплоя не требует отката миграции (К-С.1).

```sql
-- RenovateAM: архив заявок, ручные переходы статусов, журнал действий
-- администратора, учёт обращений к модели удалённых разговоров.
-- docs/requirements/2026-12-admin-archive-delete-plan.md, Р-2, Р-3, Р-5, Р-6.
--
-- Идёт на боевую базу: ни одна существующая строка не меняется, новые
-- колонки nullable или с DEFAULT, поэтому код предыдущей версии работает на
-- новой схеме без изменений. Каждый шаг идемпотентен.

-- --------------------------------------------------------------------------
-- requests: признак архива (владелец requests)
-- --------------------------------------------------------------------------
-- Архив не статус: заявка в любом статусе может лежать в архиве, а статус
-- видит клиент. NULL значит «активная», поэтому все существующие заявки
-- остаются в очереди.
ALTER TABLE "requests" ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMPTZ(3);
ALTER TABLE "requests" ADD COLUMN IF NOT EXISTS "archived_by_id" UUID;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'requests_archived_by_id_fkey') THEN
        ALTER TABLE "requests"
            ADD CONSTRAINT "requests_archived_by_id_fkey"
            FOREIGN KEY ("archived_by_id") REFERENCES "users" ("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
    -- Автор архива без даты архива бессмыслен. Обратное допустимо: учётную
    -- запись архивировавшего могут удалить (SET NULL), дата останется.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'requests_archived_by_requires_at') THEN
        ALTER TABLE "requests"
            ADD CONSTRAINT "requests_archived_by_requires_at"
            CHECK ("archived_by_id" IS NULL OR "archived_at" IS NOT NULL);
    END IF;
END
$$;

-- Вкладки очереди: «archived_at IS NULL» или «IS NOT NULL», сортировка по дате.
CREATE INDEX IF NOT EXISTS "requests_archived_at_created_at_idx"
    ON "requests" ("archived_at", "created_at");

-- --------------------------------------------------------------------------
-- status_log: пометка ручного перехода (владелец requests)
-- --------------------------------------------------------------------------
-- TRUE, если переход сделан администратором вне графа TRANSITIONS.
-- Все прежние записи сделаны по графу, поэтому DEFAULT FALSE правдив.
ALTER TABLE "status_log"
    ADD COLUMN IF NOT EXISTS "is_manual" BOOLEAN NOT NULL DEFAULT FALSE;

-- --------------------------------------------------------------------------
-- admin_actions: журнал действий администратора (владелец audit)
-- --------------------------------------------------------------------------
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AdminActionType') THEN
        CREATE TYPE "AdminActionType" AS ENUM (
            'REQUEST_ARCHIVE',
            'REQUEST_RESTORE',
            'REQUEST_DELETE',
            'REQUEST_STATUS_MANUAL',
            'CHAT_LEAD_DELETE'
        );
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AdminActionTarget') THEN
        CREATE TYPE "AdminActionTarget" AS ENUM ('REQUEST', 'CHAT_SESSION');
    END IF;
END
$$;

-- target_id без внешнего ключа намеренно: строка журнала обязана пережить
-- удаление заявки или разговора, ради этого журнал и заводится.
-- Контактов клиента здесь нет и не будет (решение заказчика 7а.7).
CREATE TABLE IF NOT EXISTS "admin_actions" (
    "id"             UUID PRIMARY KEY,
    "actor_id"       UUID REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "actor_role"     "UserRole" NOT NULL,
    "action"         "AdminActionType" NOT NULL,
    "target_type"    "AdminActionTarget" NOT NULL,
    "target_id"      UUID NOT NULL,
    "target_number"  INTEGER,
    "operation_id"   UUID NOT NULL,
    "operation_size" INTEGER NOT NULL CHECK ("operation_size" >= 1),
    "details"        JSONB,
    "created_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "admin_actions_created_at_idx"
    ON "admin_actions" ("created_at");
CREATE INDEX IF NOT EXISTS "admin_actions_target_type_target_id_idx"
    ON "admin_actions" ("target_type", "target_id");
CREATE INDEX IF NOT EXISTS "admin_actions_actor_id_created_at_idx"
    ON "admin_actions" ("actor_id", "created_at");
CREATE INDEX IF NOT EXISTS "admin_actions_operation_id_idx"
    ON "admin_actions" ("operation_id");

-- --------------------------------------------------------------------------
-- chat_deleted_model_calls: расход модели удалённых разговоров (владелец chat)
-- --------------------------------------------------------------------------
-- Дневной лимит считается по сообщениям (answer_source MODEL и MODEL_FAILED).
-- Удаление разговора стёрло бы его обращения из подсчёта и «вернуло» деньги
-- в лимит. При удалении обращения переносятся сюда по дням UTC в той же
-- транзакции, подсчёт складывает обе величины.
CREATE TABLE IF NOT EXISTS "chat_deleted_model_calls" (
    "day"   DATE PRIMARY KEY,
    "calls" INTEGER NOT NULL DEFAULT 0 CHECK ("calls" >= 0)
);
```

Изменения `schema.prisma` (делает backend, затем `prisma:generate`):

```prisma
enum AdminActionType { REQUEST_ARCHIVE REQUEST_RESTORE REQUEST_DELETE REQUEST_STATUS_MANUAL CHAT_LEAD_DELETE }
enum AdminActionTarget { REQUEST CHAT_SESSION }

model Request {
  // ... как было, плюс:
  archivedAt   DateTime? @map("archived_at") @db.Timestamptz(3)
  /// FK задаётся миграцией 0007; связи с User нет намеренно (User принадлежит auth).
  archivedById String?   @map("archived_by_id") @db.Uuid
  @@index([archivedAt, createdAt])
}

model StatusLogEntry {
  // ... как было, плюс:
  isManual Boolean @default(false) @map("is_manual")
}

/// @owner: audit. Журнал действий администратора. Строка переживает удаление объекта.
model AdminAction {
  id            String            @id @default(uuid()) @db.Uuid
  actorId       String?           @map("actor_id") @db.Uuid
  actorRole     UserRole          @map("actor_role")
  action        AdminActionType
  targetType    AdminActionTarget @map("target_type")
  targetId      String            @map("target_id") @db.Uuid
  targetNumber  Int?              @map("target_number")
  operationId   String            @map("operation_id") @db.Uuid
  operationSize Int               @map("operation_size")
  details       Json?
  createdAt     DateTime          @default(now()) @map("created_at") @db.Timestamptz(3)
  @@index([createdAt])
  @@index([targetType, targetId])
  @@index([actorId, createdAt])
  @@index([operationId])
  @@map("admin_actions")
}

/// @owner: chat. Обращения к модели из удалённых разговоров, по дням UTC.
model ChatDeletedModelCalls {
  day   DateTime @id @db.Date
  calls Int      @default(0)
  @@map("chat_deleted_model_calls")
}
```

`apps/api/test/harness.ts`: в список очищаемых таблиц добавить
`admin_actions` и `chat_deleted_model_calls`.

---

## 3. Контракт API

Один текст для `backend` и `frontend`. Префикс `/api/v1`, как у всех
эндпоинтов. Ошибки в конверте `{ error: { code, message, details?, requestId } }`.
Сайт текст `message` не показывает никогда.

### 3.1 Права

```ts
type Permission =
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
  | 'files.download_any';
```

| Роль | Права |
|---|---|
| CLIENT | нет (своё по владению) |
| ESTIMATOR | `admin.access`, `requests.read_all`, `requests.status.change`, `requests.comment`, `quotes.upload`, `quotes.download`, `chat.leads.read`, `chat.leads.handle`, `files.download_any` |
| ADMIN | все 18 |

### 3.2 Изменения существующих ответов

**`GET /auth/me`** (любой вошедший): к прежнему профилю добавляется
`permissions: Permission[]` (по роли из access-токена).

**`POST /auth/login`**: `user` получает `permissions: Permission[]`.

**`GET /admin/requests`** (`admin.access` + `requests.read_all`):

```ts
interface AdminQueueQuery {
  status?: RequestStatus;
  phone?: string;                       // +374XXXXXXXX
  archived?: 'true' | 'false';          // НОВОЕ. Нет параметра = 'false' (К-П2.3)
  page?: number;                        // >= 1, по умолчанию 1
  pageSize?: number;                    // 1-100, по умолчанию 20
  sort?: 'createdAt:asc' | 'createdAt:desc';
}
interface AdminQueueResponse {
  items: AdminQueueItem[];
  total: number;                        // по вкладке и всем фильтрам
  page: number;
  pageSize: number;
  /** НОВОЕ. Размер вкладок целиком, без status и phone. archive = null без requests.archive.view. */
  counts: { active: number; archive: number | null };
}
interface AdminQueueItem {
  // прежние поля: id, number, status, needsManual, createdAt, client,
  //               estimateSummary, filesCount, duplicatePhoneCount
  archivedAt: string | null;                            // НОВОЕ
  archivedBy: { id: string; fullName: string } | null;  // НОВОЕ
}
```

Порядок: `created_at` по `sort`, при равенстве `number` в ту же сторону.
Ошибки: `403 FORBIDDEN` (нет права; `archived=true` без
`requests.archive.view`), `422 VALIDATION_FAILED`.

**`GET /admin/requests/:id`** (`admin.access` + `requests.read_all`):
прежний ответ плюс `archivedAt: string | null`,
`archivedBy: { id: string; fullName: string } | null`; записи `statusLog`
по форме 3.2 ниже. `404 NOT_FOUND`: заявки нет или она архивная, а у
пользователя нет `requests.archive.view`.

**Запись журнала статусов** (в `/admin/requests/:id`, `/requests/:id`, везде,
где есть `statusLog`):

```ts
interface StatusLogEntry {
  id: string;
  fromStatus: RequestStatus | null;
  toStatus: RequestStatus;
  actorId: string | null;
  actorName: string | null;   // НОВОЕ. ФИО автора; клиенту всегда null
  manual: boolean;            // НОВОЕ. Переход администратором вне графа
  comment: string | null;
  createdAt: string;
}
```

**`GET /requests/me`, `GET /requests/:id`** (клиент): форма прежняя, полей
архива нет и не будет (клиент архивацию не видит, 7а.2). Сотрудник без
`requests.archive.view` на архивной заявке: `404 NOT_FOUND`.

**`POST /requests/:id/comments`**: владелец пишет в архивную заявку:
`201`, заявка возвращается в «Активные». Сотрудник без
`requests.archive.view` на архивной: `404 NOT_FOUND`. Заявку удалили между
проверкой и записью: `404 NOT_FOUND` (не 500).

**`POST /requests/:id/decision`**: статус сменился параллельно (например,
админ): `409 DECISION_ALREADY_MADE`, если статус уже терминальный, иначе
`409 INVALID_STATUS_TRANSITION`.

**`PATCH /admin/requests/:id/status`** (`admin.access` +
`requests.status.change`; режим «любой статус» при
`requests.status.change_any`): тело и ответ прежние
(`{ to: RequestStatus; comment?: string }`, ответ `RequestResponse`).

| Ответ | Когда |
|---|---|
| `200` | переход выполнен |
| `404 NOT_FOUND` | заявки нет; архивная без `requests.archive.view` |
| `403 FORBIDDEN` | нет права; сметчик ставит `ACCEPTED`/`REJECTED` (как сегодня) |
| `409 INVALID_STATUS_TRANSITION` | сметчик вне графа; `to` равен текущему (любой); статус успел смениться параллельно |
| `409 QUOTE_REQUIRED` | `QUOTE_READY` без текущей сметы (и для админа) |
| `422 COMMENT_REQUIRED` | `NEEDS_INFO` без комментария (все); у админа также цель `ACCEPTED`/`REJECTED` и любой выход из `ACCEPTED`/`REJECTED` |

Комментарий перехода виден клиенту в истории кабинета (К-П3.9). Перевод в
`REJECTED` закрывает обсуждение для всех (`409 DISCUSSION_CLOSED` на
`POST /requests/:id/comments`), выход из `REJECTED` открывает.

**`GET /admin/chat/sessions`**: форма ответа прежняя, меняется только
проверка (`admin.access` + `chat.leads.read`).

Остальные существующие эндпоинты админки меняют только проверку:

| Эндпоинт | Права |
|---|---|
| `GET /admin/requests/:id` | `admin.access`, `requests.read_all` |
| `POST /admin/requests/:id/quote` | `admin.access`, `quotes.upload` |
| `GET /admin/requests/:id/quote/download-url` | `admin.access`, `quotes.download` |
| `GET /admin/pricing/rates/versions` | `admin.access`, `pricing.rates.read` |
| `PUT /admin/pricing/rates` | `admin.access`, `pricing.rates.write` |
| `GET /admin/users` | `admin.access`, `users.read` |
| `GET /admin/chat/sessions/:id` | `admin.access`, `chat.leads.read` |
| `POST /admin/chat/sessions/:id/handled` | `admin.access`, `chat.leads.handle` |

Итог для трёх ролей тот же, что сегодня (К-П5.2): аноним `401`, клиент `403`
на всё `/admin/*`, сметчик `403` только на ставки и пользователи.

### 3.3 Новые эндпоинты

| Метод и путь | Права | Назначение |
|---|---|---|
| `POST /admin/requests/bulk/archive` | `admin.access`, `requests.archive` | В архив |
| `POST /admin/requests/bulk/restore` | `admin.access`, `requests.restore` | Вернуть из архива |
| `POST /admin/requests/bulk/delete` | `admin.access`, `requests.delete` | Удалить навсегда |
| `POST /admin/chat/sessions/bulk/delete` | `admin.access`, `chat.leads.delete` | Удалить лиды |
| `POST /admin/requests/bulk/preview` | `admin.access`, `requests.archive.view` | Состав выбора для диалога, ничего не меняет |
| `POST /admin/chat/sessions/bulk/preview` | `admin.access`, `chat.leads.delete` | Состав выбора лидов для диалога, ничего не меняет |

Право предпросмотра заявок `requests.archive.view`: им пользуются только
диалоги архива, возврата и удаления, а у кого есть любое из этих действий,
есть и это право (сегодня все они только у ADMIN).

Отдельных эндпоинтов для одной записи нет: карточка заявки и страница
разговора шлют `{ ids: [id] }` и читают единственную строку отчёта.

**Тело запроса для заявок:**

```ts
type RequestsBulkBody =
  | { ids: string[] }                              // 1-100 UUID без повторов
  | {
      filter: {
        archived: boolean;                         // обязательно: вкладка
        status?: RequestStatus;
        phone?: string;                            // +374XXXXXXXX
      };
      expectedTotal: number;                       // целое 1-500, число M из UI
    };
```

- `archive` с `filter.archived = true` и `restore` с `filter.archived = false`:
  `422` (выбор с чужой вкладки). `delete` принимает обе вкладки.
- По `ids` вкладка не важна: решает состояние заявки (см. коды ниже).

**Тело запроса для лидов чата:**

```ts
type ChatBulkBody =
  | { ids: string[] }                              // 1-100 UUID без повторов
  | { filter: { handled?: boolean }; expectedTotal: number };  // filter: {} значит все лиды
```

**Тело предпросмотра:** то же, что у операции, без `expectedTotal`
(`{ ids }` или `{ filter }`). Предел 500 к предпросмотру не применяется:
он отвечает и при M больше 500, чтобы сайт мог показать число.

```ts
interface RequestsPreview {
  total: number;                                  // сколько заявок в выборе сейчас
  byStatus: Record<RequestStatus, number>;        // все 6 ключей
  /** Заявки со сметой или решением клиента: первые 10 по убыванию номера. */
  flagged: Array<{ id: string; number: number; status: RequestStatus; hasQuote: boolean; hasDecision: boolean }>;
  flaggedTotal: number;                           // сколько их всего
}
interface ChatLeadsPreview {
  total: number;
  unhandled: number;                              // не обработано
  handoffUnhandled: number;                       // просили позвать человека и не обработано
}
```

Ошибки предпросмотра: `401`, `403 FORBIDDEN`, `422 VALIDATION_FAILED` (те же
строки `details`, кроме `expectedTotal`). Несуществующие `ids` в число не
входят.

**Ответ `200` операций (все четыре):**

```ts
interface BulkReport {
  action: 'ARCHIVE' | 'RESTORE' | 'DELETE';
  done: number;
  skipped: number;
  failed: number;
  /** Порядок: как в ids; в режиме фильтра как в списке (created_at, number по убыванию; у чата last_message_at по убыванию). */
  items: BulkReportItem[];
}
interface BulkReportItem {
  id: string;
  number: number | null;          // номер заявки; null у лидов чата и у не найденных
  result: 'DONE' | 'SKIPPED' | 'FAILED';
  code: BulkItemCode | null;      // null при DONE
  filesNotDeleted: number;        // только удаление заявок: объекты R2, которые не стёрлись; иначе 0
}
type BulkItemCode =
  | 'ALREADY_ARCHIVED'            // SKIPPED: архивация архивной
  | 'NOT_ARCHIVED'                // SKIPPED: возврат активной
  | 'NOT_FOUND'                   // SKIPPED: записи нет (уже удалена, не лид)
  | 'INTERNAL_ERROR';             // FAILED: сбой на этой записи, остальные выполнены
```

Удаление с `filesNotDeleted > 0` остаётся `DONE`: заявка удалена, сайт
показывает отдельную строку «файлы заявки №N не удалены из хранилища: K шт.».

**Ошибки (вся операция не выполнялась):**

| Код | HTTP | `details` |
|---|---|---|
| `INVALID_CREDENTIALS` / `ACCESS_TOKEN_EXPIRED` | 401 | |
| `FORBIDDEN` | 403 | |
| `VALIDATION_FAILED` | 422 | `[{ field, code }]`, ниже |
| `SELECTION_TOO_LARGE` **(новый)** | 422 | `[{ field: 'total', code: 'TOO_LARGE', value: M }, { field: 'limit', code: 'MAX', value: 500 }]` |
| `SELECTION_CHANGED` **(новый)** | 409 | `[{ field: 'total', code: 'MISMATCH', value: M }]`, M = число на сервере сейчас |

`details` для `VALIDATION_FAILED`:

| field | code | когда |
|---|---|---|
| `selection` | `REQUIRED` | нет ни `ids`, ни `filter` |
| `selection` | `AMBIGUOUS` | есть и `ids`, и `filter` |
| `ids` | `EMPTY` / `TOO_MANY` / `DUPLICATE` / `INVALID` | пусто / больше 100 / повтор / не UUID |
| `filter.archived` | `REQUIRED` / `INVALID` | нет вкладки / вкладка не та для действия |
| `expectedTotal` | `REQUIRED` / `INVALID` | нет / не целое или меньше 1 |

Порядок проверок на сервере: тело (422 `VALIDATION_FAILED`), права (403),
пересчёт области, предел (422 `SELECTION_TOO_LARGE`), сравнение с
`expectedTotal` (409), выполнение. Ни одна ошибка из таблицы не меняет данных.

**Поведение сайта на `SELECTION_CHANGED`:** взять новое M из
`details[0].value`, заново запросить предпросмотр (состав тоже мог
измениться), показать в диалоге новое число и снова потребовать
подтверждения (и ввода числа, если оно требовалось).

**Предел на сайте:** если `total` списка больше 500, уровень 2 («выбрать все
M») не предлагается, баннер просит сузить фильтры (указания дизайнера, §1).
`SELECTION_TOO_LARGE` от сервера (число выросло между показом и
подтверждением) показывается тем же текстом.

### 3.4 Новые коды и тексты на сайте

- Коды конверта, новые: `SELECTION_CHANGED`, `SELECTION_TOO_LARGE`.
  Сервер: `ErrorCode` в `error-codes.ts`. Сайт: строки
  `errors.SELECTION_CHANGED` и `errors.SELECTION_TOO_LARGE` в `ru.json`,
  `hy.json`, `en.json` (их читает `useCodeMessage` в
  `lib/use-error-message.ts`, сам файл менять не нужно).
- Коды строк отчёта (`BulkItemCode`) не являются кодами конверта: сайт
  берёт текст из `admin.bulk.reason.<CODE>` в трёх локалях.
- Существующие коды, которые сайт теперь обязан различать в админке:
  `NOT_FOUND` (заявка удалена или ушла в архив у сметчика),
  `CHAT_SESSION_NOT_FOUND` (разговор удалён), `COMMENT_REQUIRED`,
  `INVALID_STATUS_TRANSITION` (после него сайт перезапрашивает карточку).

---

## 4. Раздел работ

Ни один файл не правят двое. `designer` пишет только свой файл указаний,
`devops` только `docs/OPERATIONS.md`, `product-manager` только
`docs/STATUS.md`.

### 4.1 `designer` (до визуальной работы frontend)

Файл: `docs/requirements/2026-12-admin-archive-delete-design.md` (новый).

Указания на 360 и 1440 px, ru / hy / en: вкладки с числами; колонка
чекбоксов (44 px касание, неопределённое состояние шапки); состояния строки
(наведение, фокус клавиатурой внутри строки, выбрана, выбрана и наведена);
баннер «выбрать все M»; панель действий (на 360 закреплена внизу, не
перекрывает пагинацию; «Удалить навсегда» в тоне опасности и не ближе одного
касания к «В архив»); диалоги: архив (когда показывать: в режиме фильтра
всегда, по `ids` если есть незакрытые), удаление (разбивка по статусам,
выделение `QUOTE_READY`/`ACCEPTED`/`REJECTED`, поле ввода числа, фокус на
«Отмена»), удаление лидов (не обработано, просили позвонить); строка итога и
список неудавшихся с кнопкой «Повторить»; три пустых состояния; форма смены
статуса у админа (пять статусов, обязательный комментарий, подпись «увидит
клиент», подсказка про `REJECTED`); метка «вручную» и ФИО в журнале; кнопки
архива и удаления в карточке и на странице разговора; экраны «Заявка не
найдена» и «Разговор не найден». Самая длинная армянская строка на 360 px
показана явно.

Критерии, где designer задаёт вид: К-П1.5, К-П1.6, К-П2.2, К-П2.4, К-П2.10,
К-П2.16, К-П2.17, К-П2.23, К-П2.24, К-П2.32, К-П3.8, К-П3.9, К-П3.11, К-П4.4,
К-С.4.

### 4.2 `backend` (только `apps/api` и три документа)

Файлы:

- `apps/api/prisma/migrations/0007_admin_archive_delete/migration.sql` (новый, текст из раздела 2)
- `apps/api/prisma/schema.prisma`
- `apps/api/src/common/auth/permissions.ts` (новый), `permissions.test.ts` (новый)
- `apps/api/src/common/decorators/require-permissions.decorator.ts` (новый)
- `apps/api/src/common/guards/permissions.guard.ts` (новый)
- `apps/api/src/common/guards/roles.guard.ts`, `apps/api/src/common/decorators/roles.decorator.ts` (удалить)
- `apps/api/src/common/guards/jwt-auth.guard.ts`, `apps/api/src/common/types/auth-user.ts`
- `apps/api/src/common/errors/error-codes.ts` (`SELECTION_CHANGED`, `SELECTION_TOO_LARGE`, поле `value?` у элемента `details`)
- `apps/api/src/common/errors/all-exceptions.filter.ts` (передать `value` из `AppException.details` в ответ, если фильтр его теряет)
- `apps/api/src/app.module.ts` (`ROLE_PERMISSIONS`, глобальный `PermissionsGuard`, `AuditModule`)
- `apps/api/src/modules/audit/` (новый: `audit.module.ts`, `audit.service.ts`, `audit.repository.ts`, `public/index.ts`)
- `apps/api/src/modules/auth/auth.controller.ts` (`permissions` в `me` и `login`)
- `apps/api/src/modules/admin/admin.controller.ts`, `admin.service.ts`, `dto/queue-query.dto.ts`, `dto/bulk-selection.dto.ts` (новый)
- `apps/api/src/modules/requests/public/index.ts`, `requests.service.ts`, `requests.repository.ts`, `requests.controller.ts`, `requests.module.ts`, `status-machine.ts`
- `apps/api/src/modules/files/public/index.ts`, `files.service.ts`, `files.repository.ts`
- `apps/api/src/modules/chat/chat-admin.controller.ts`, `chat.service.ts`, `chat.repository.ts`, `public/index.ts`, `chat.module.ts`, `dto/bulk-delete.dto.ts` (новый)
- `apps/api/test/harness.ts` и тесты: `admin.test.ts`, `requests.test.ts`, `comments.test.ts`, `chat.test.ts`, `auth.test.ts`, новые `permissions.test.ts`, `admin-status.test.ts`, `admin-bulk.test.ts`, `chat-leads-delete.test.ts`
- `docs/ARCHITECTURE.md`: §2.2 (модуль `audit`), §2.3, §4 (новые колонки и таблицы, §4.7 `is_manual`), абзац «лента append-only» с оговоркой «каскадное удаление заявки целиком не есть правка ленты» (§4.11), §5.5 и §5.6, §6.3 (права вместо ролей), §8 (режим `ADMIN_ANY`, условие по прежнему статусу), строка про роли (сейчас в §6.3, «различаются только доступом»)
- `docs/CHAT.md`: §5.2 (bulk delete и preview), §7.4 (выбор строк и удаление в админке, по этому плану), §8.4 (лимит и `chat_deleted_model_calls`)
- `docs/MVP.md` §3: ссылка на каркас прав

Порядок внутри backend обязателен в первом пункте:

1. **До любого рефакторинга** написать матричный тест К-П5.2 «аноним,
   CLIENT, ESTIMATOR, ADMIN против каждого `/admin/*`» на текущем коде и
   увидеть его зелёным. Это эталон «как было».
2. Каркас прав, guard, `/auth/me`; матрица зелёная без правок теста.
3. Миграция, схема, `prisma:generate`, `db:setup` на тестовой базе дважды
   (идемпотентность).
4. Модуль `audit`.
5. Очередь, вкладки, архив, возврат, видимость, автовозврат.
6. Смена статуса (Р-5), гонка, `actorName`, `manual`.
7. Удаление заявок (Р-4), R2.
8. Удаление лидов, лимит модели (Р-6).
9. Документы.

Обязательные тесты (каждый проверяется «сломай и увидь красный», в отчёте
указать, что ломали):

- ADMIN = все права; фиктивная роль `TEST_ROLE` работает без правок кода.
- 30 пар статусов для ADMIN; вернуть админу граф: красный (К-П3.13).
- Комментарий обязателен для `ACCEPTED`/`REJECTED`/выхода из них; `Decision`
  не создаётся при ручном `ACCEPTED`; удаляется при выходе, снимок в
  `admin_actions`; клиент после возврата в `QUOTE_READY` решает заново.
- Гонка: переход с устаревшим `from` даёт 409 и ничего не пишет; убрать
  условие `status: from`: красный.
- Архив: `status_log`, `updated_at`, ответ `/requests/me` клиента
  байт в байт те же; писем нет.
- Сметчик: архивная заявка `404` на карточке, статусе, смете,
  `/requests/:id`, комментарии; `403` на трёх bulk и `archived=true`.
- Автовозврат по сообщению клиента; сообщение сотрудника архив не снимает.
- Удаление: шесть таблиц пусты по `request_id`; объекты файлов (включая
  вложения переписки и черновик-до-привязки) и все версии смет стёрты в
  `MemoryStorage`; сбой хранилища на одном ключе даёт `DONE` с
  `filesNotDeleted = 1` и строку лога; `quick_estimates`, чужие заявки,
  черновики клиента, учётная запись целы; номер не переиспользуется;
  `GET /admin/requests/:id` даёт `404`.
- Комментарий в заявку, удалённую между проверкой и записью: `404`, не 500.
- Валидация тела: каждая строка таблицы `details`; `SELECTION_CHANGED`
  при расхождении на 1 с новым числом в `details[0].value`;
  `SELECTION_TOO_LARGE` при 501 по фильтру; ничего не изменено.
- Предпросмотр: `byStatus`, `flagged` (не больше 10, по убыванию номера),
  `flaggedTotal`; лиды: `unhandled`, `handoffUnhandled`; данные не меняются;
  сметчик `403`.
- Частичный сбой: одна заявка падает, остальные `DONE`, отчёт 200.
- Идемпотентность: повтор архивации и удаления даёт `SKIPPED`.
- Чат: удаление стирает сессию и сообщения; **подсчёт обращений к модели
  за сутки до и после удаления одинаков**, убрать перенос: красный; лид
  `handled=false` не удаляется фильтром `handled=true`; анонимная сессия не
  удаляется ни фильтром, ни по `ids`; сообщение посетителя в удалённую
  сессию: `404 CHAT_SESSION_NOT_FOUND`; журнал без контактов.
- Замер: БД-фаза удаления 500 заявок на тестовой базе, цифра в отчёте.

Критерии backend: К-П2.1, К-П2.3, К-П2.6 (сервер), К-П2.7 (сервер), К-П2.8,
К-П2.9, К-П2.11, К-П2.12, К-П2.13, К-П2.14, К-П2.15 (сервер), К-П2.19,
К-П2.20 (сервер), К-П2.21, К-П2.22 (сервер), К-П2.25 (сервер), К-П2.26,
К-П2.28 (сервер), К-П2.29, К-П2.30, К-П2.31, К-П2.33, К-П2.37, К-П3.1,
К-П3.2, К-П3.3 (сервер), К-П3.4 (сервер), К-П3.5, К-П3.6, К-П3.7, К-П3.8
(сервер), К-П3.10, К-П3.11 (сервер), К-П3.12, К-П3.13, К-П4.1 (сервер),
К-П4.3, К-П4.5, К-П4.7, К-П4.9, К-П4.10 (сервер), К-П4.11, К-П5.1, К-П5.2,
К-П5.3 (сервер), К-П5.4 (сервер), К-П5.5, К-П5.6, К-П5.7, К-С.1, К-С.2
(api), К-С.3 (ARCHITECTURE, CHAT, MVP).

### 4.3 `frontend` (только `apps/web`)

Файлы:

- `apps/web/src/lib/api-types.ts` (`Permission`, `permissions` у пользователя, новые поля очереди, `StatusLogEntry`, `BulkReport`, константы пределов)
- `apps/web/src/lib/api.ts` (`archived` в очереди, `bulkArchive`, `bulkRestore`, `bulkDelete`)
- `apps/web/src/features/auth/auth-context.tsx` (`can()`, `isStaff` через право)
- `apps/web/src/components/guards.tsx`, `apps/web/src/components/Layout.tsx`
- `apps/web/src/features/admin-bulk/` (новый: хук выбора, панель действий, баннер «выбрать все», диалог подтверждения с вводом числа, строка итога, хук клика по строке)
- `apps/web/src/pages/admin/AdminQueuePage.tsx`, `AdminRequestPage.tsx`, `AdminChatPage.tsx`, `AdminChatSessionPage.tsx`, `AdminRatesPage.tsx`
- `apps/web/src/pages/CabinetRequestPage.tsx` (удалённая заявка: «Заявка не найдена», без падения; проверить, поправить если нужно)
- `apps/web/src/features/chat/api.ts`, `apps/web/src/features/chat/types.ts`, `apps/web/src/features/chat/mock/chat-mock-server.ts`
- `apps/web/src/lib/http.ts` (поле `value?` у `ApiErrorDetail`)
- `apps/web/src/i18n/locales/ru.json`, `hy.json`, `en.json` (`errors.SELECTION_CHANGED`, `errors.SELECTION_TOO_LARGE`, `admin.bulk.*`, `admin.queue.*`, `admin.request.*`, `admin.chat.*`; множественное число через i18next: ru `_one/_few/_many/_other`, hy и en `_one/_other`; без запрещённых знаков, `locales.test.ts` следит)
- тесты: `apps/web/test/admin-queue.test.tsx` (новый), `admin-request.test.tsx`, `admin-chat.test.tsx`, `routes.test.tsx`, `cabinet.test.tsx`, `test/render.tsx` (пользователь с `permissions`)

Правила, без которых работа не принимается:

- Работа идёт по указаниям `docs/requirements/2026-12-admin-archive-delete-design.md`.
  Решение ведущего: на ширине меньше 768 px списки заявок и лидов
  показываются карточками, а не таблицей со скроллом. Это отступление от
  буквы К-П1.6 («таблица скроллится внутри контейнера»), смысл сохранён: тап
  по любой части карточки открывает заявку, страница вбок не едет, цели
  касания от 44 px. `qa` принимает К-П1.6 в этой редакции.

- Клик по строке: обработчик на `<tr>`, номер остаётся `<a>` (единственный
  фокусируемый элемент строки, скринридер объявляет одну ссылку). Не
  открывать, если цель внутри `a, button, input, label` или помеченного
  элемента действия, если `getSelection()` не пуст, если нажат модификатор
  (его обрабатывает сама ссылка).
- Двойное нажатие подтверждения отправляет ровно один запрос: блокировка
  на время запроса и на кнопке действия, и на кнопке диалога.
- Видимость по праву, не по роли: вкладка «Архив», чекбоксы, кнопки,
  «любой статус» (`requests.status.change_any`: пять статусов, кроме
  текущего; «Переходов нет» админу никогда), ставки (`pricing.rates.read`).
- Мок не становится вторым контрактом (`INCIDENTS.md`, «Контакты лидов»):
  когда backend готов, ответы четырёх новых эндпоинтов, очереди, карточки,
  `/auth/me` и списка лидов **снимаются с локально запущенного API**
  (запуск разрешён, правка `apps/api` нет) и заменяют фикстуры тестов.
- До `qa` frontend смотрит готовое глазами по указаниям designer: 360 и
  1440 px, три языка, скриншоты в отчёте.

Обязательные тесты (каждый «сломай и увидь красный»):

- К-П1.8: клик по ячейке телефона и даты открывает заявку, по чекбоксу нет;
  без обработчика строки красный. То же для лидов чата.
- Выделенный текст в строке не открывает заявку.
- Вкладка в адресе (`?tab=archive`) переживает перезагрузку; смена вкладки
  снимает выбор и ведёт на страницу 1.
- Баннер «выбрать все M» и отправка `filter + expectedTotal`, а не `ids`.
- Порог ввода числа: при 5 кнопка активна сразу, при 6 только после ввода
  числа 6; в режиме фильтра всегда.
- К-П2.34: двойной клик даёт ровно один запрос; снять блокировку: красный.
- Итог «Удалено 18, пропущено 1, не удалось 1», неудавшиеся остаются
  выбранными, причина по коду из словаря.
- `409 SELECTION_CHANGED`: диалог показывает новое число из `details` и
  требует подтверждения заново; при `total` больше 500 уровень 2 не
  предлагается.
- Диалог режима «все по фильтру» строится по ответу предпросмотра
  (разбивка по статусам, номера со сметой или решением).
- Ширина меньше 768 px: строки списка заявок и лидов показаны карточками,
  тап по любой части карточки открывает заявку, чекбокс карточки её не
  открывает.
- Сметчик: нет вкладки «Архив», чекбоксов, кнопок; в карточке граф как
  сейчас. Админ: пять статусов, комментарий обязателен для
  `ACCEPTED`/`REJECTED`/выхода из них, подсказка при `REJECTED`, ФИО и
  «вручную» в журнале.
- `404` на карточке и разговоре: экран «не найдено» со ссылкой на список.

Критерии frontend: К-П1.1-К-П1.9, К-П2.2, К-П2.4, К-П2.5, К-П2.6 (UI),
К-П2.7 (диалог), К-П2.10, К-П2.15 (UI), К-П2.16, К-П2.17, К-П2.18, К-П2.20
(кабинет), К-П2.22 (UI), К-П2.23, К-П2.24, К-П2.25, К-П2.26 (UI), К-П2.27,
К-П2.28 (UI), К-П2.32, К-П2.34, К-П2.35, К-П2.36, К-П3.3 (UI), К-П3.4 (UI),
К-П3.5 (UI), К-П3.6 (UI), К-П3.8 (UI), К-П3.9, К-П3.11 (подсказка), К-П4.1,
К-П4.2, К-П4.4, К-П4.6, К-П4.8, К-П4.10 (UI), К-П5.3 (сайт), К-П5.4,
К-С.2 (web), К-С.4.

### 4.4 `devops`

- Файл: `docs/OPERATIONS.md`: где смотреть журнал действий (SQL к
  `admin_actions`), строки лога `event=request_storage_cleanup_failed` и
  `event=admin_audit_write_failed` и что с ними делать, новые таблицы в
  карте данных. Переменных окружения не добавляется.
- Перед выкаткой: резервная копия Postgres в Railway (новая функция
  необратимо удаляет данные). Кнопку нажимает человек.

### 4.5 `qa`

Приёмка по каждому из 81 критерия отдельно, гейты всего проекта, повтор
«сломай и увидь красный» минимум для: матрицы прав, 30 пар статусов, гонки
статуса, лимита модели после удаления чата, двойного клика, клика по строке,
неизменности архивной заявки у клиента.

### 4.6 `product-manager`

`docs/STATUS.md` после приёмки и после проверки в бою; сам прогон
`pnpm lint`, `pnpm typecheck`, `pnpm test` с цифрами в докладе (К-С.2, К-С.3).

---

## 5. Порядок и зависимости

```
День 1   designer: указания           backend: шаги 1-4 (эталон прав, права, миграция, audit)
         frontend: невизуальная часть по контракту на моках:
                   типы, api, can(), guards, хук выбора, хук клика по строке
День 2-3 frontend: экраны по указаниям designer, на моках
         backend: шаги 5-8
Затем    сверка: frontend снимает ответы с локального API, правит фикстуры
         frontend: просмотр глазами 360 и 1440, ru/hy/en; designer смотрит скриншоты
         qa: приёмка
         product-manager: гейты, STATUS.md
         devops: резервная копия, порядок выкатки; человек пушит в main
         проверка в бою
```

- Параллельно сразу: designer, backend, невизуальный frontend.
- Визуальный frontend ждёт только designer.
- Сверка с живым API ждёт backend целиком (шаги 5-8).
- `qa` ждёт обоих и сверку. Деплой только после зелёной приёмки.
- Сайт и сервер выкатываются одним пушем в `main`. Старый сайт с новым
  сервером работает (новые поля лишь добавлены, `archived` по умолчанию
  `false`); новый сайт со старым сервером нет, поэтому раздельной выкатки не
  делаем.

---

## 6. Риски и проверка в бою

### Риски

| Риск | Чем закрыт |
|---|---|
| Потеря настоящей заявки или лида | подтверждение всегда, ввод числа при N больше 5 и в режиме фильтра, `SELECTION_CHANGED`, выделение заявок со сметой и решением, журнал, резервная копия перед выкаткой |
| Мок и экран ошибаются одинаково | обязательная сверка с живым API (п. 4.3) |
| R2 отвергает пакетное удаление | удаление по одному ключу, путь проверен в бою; ошибка поставщика в лог дословно |
| Сироты в R2 | ключи неудачных удалений в логе; окно гонки «файл привязан в момент удаления» без ключа в логе; чистильщик в бэклоге |
| Изменение `updated_at` переставит кабинет клиента | архив через `$executeRaw`, тест «байт в байт» |
| Удаление чата обнулит дневной лимит модели | таблица переноса, тест с проверкой обратного |
| Регресс прав сметчика | матрица-эталон до рефакторинга |
| Долгий запрос на 500 заявок | БД-фаза по заявке, R2 после; замер backend; предел 500 |
| Запись в журнал не удалась после необратимого удаления | строка лога `error` со всеми полями записи |
| Миграция на боевой базе | только добавления, идемпотентна, старый код совместим; применяется `preDeployCommand` (`db:setup && db:seed`) |

### Проверка в бою после выкатки

Без учётной записи администратора (можем сами):

1. Railway, лог деплоя: `применена миграция 0007_admin_archive_delete`,
   сервис поднялся.
2. Тестовым клиентом (`mehvig+renovateam-test@gmail.com`): `GET /auth/me`
   содержит `permissions: []`; `GET /admin/requests` даёт `403`;
   кабинет открывается, `GET /requests/me` прежней формы.
3. `renovateam.am` открывается, `/admin` клиента уводит в кабинет.

С учётной записью администратора (**её у нас нет**, см. вопрос 2):

4. Очередь: вкладки с числами, клик по телефону открывает карточку, на
   телефоне строка открывается тапом.
5. Тестовым клиентом создать заявку с файлом; админом отправить в архив:
   у клиента кабинет без изменений; клиент пишет сообщение: заявка снова в
   «Активных».
6. Админом поставить «Принята» с комментарием, затем вернуть «Смета
   готова»: ФИО и «вручную» в журнале.
7. Удалить тестовую заявку: карточка «не найдена»; ссылка на файл,
   полученная до удаления, после истечения перестаёт работать, а новая не
   выдаётся (`404`); в логе нет `request_storage_cleanup_failed`.
8. Тестовый лид из виджета (с тестовыми контактами), удалить: страница
   разговора «не найдена». Дневной расход модели до и после удаления
   (SQL через Railway) одинаков.
9. `admin_actions` содержит строки 5-8, без контактов.

---

## 7. Решения PM на подтверждение и открытые вопросы

Решения ведущего (3 декабря, по вопросам дизайнера), уже заложены в план:

- При M больше 500 сервер отвечает `422 SELECTION_TOO_LARGE` с числом и
  пределом в `details`; сайт просит сузить фильтры; «обработать первые 500 и
  повторить» не делаем. Снимает противоречие внутри К-П2.28.
- На телефоне (меньше 768 px) списки карточками; К-П1.6 принимается по смыслу.

Решения PM (работа идёт по ним, если ведущий или заказчик не скажут иначе):

- Текст снятого решения клиента хранится в журнале действий
  (`admin_actions.details.decision`), а не в комментарии `status_log`,
  видимом клиенту (Р-5). Требование К-П3.6 и решение 7а.4 («текст остаётся в
  журнале») этим выполнены по смыслу; если заказчик хотел видеть его в
  журнале статусов карточки, это правка в одну строку, но с риском переполнить
  2000 знаков и показать клиенту служебный текст.
- Диалог архивации: в режиме «все по фильтру» всегда, по `ids` только если
  среди выбранных есть незакрытые (К-П2.7 описывает только второй случай).
- Отдельных эндпоинтов «одна заявка» нет: карточка шлёт `ids: [id]`.
- Предпросмотр состава отдельным эндпоинтом, а не «пробным» флагом у
  операции: у операции и предпросмотра разные права и разная реакция на
  предел 500, флаг смешал бы их в одном обработчике.

Открытые вопросы закрыты заказчиком 3 декабря:

1. **Решение клиента в архивной заявке возвращает её в «Активные»** (да):
   `decide()` снимает архив в той же транзакции, как сообщение клиента.
2. **Проверка в бою:** тестовая учётная запись `mehvig+renovateam-test@gmail.com`
   временно повышается до ADMIN, проверка идёт только на своих тестовых
   заявках, после проверки роль возвращается CLIENT.

Исходная формулировка вопросов:

1. **Клиент принял или отклонил смету в архивной заявке.** Требования
   возвращают заявку из архива только по сообщению клиента (К-П2.21).
   Решение клиента важнее сообщения: это деньги, а письмо `DECISION_MADE`
   уходит самому клиенту, не менеджеру. Рекомендация: возвращать в
   «Активные» и при решении (одна строка в `decide()`). Без «да» не делаем.
2. **Проверка в бою под администратором.** Учётной записи админа у команды
   нет. Варианты: заказчик проходит шаги 4-9 сам по списку; либо разрешает
   временно повысить тестовую учётную запись до ADMIN в боевой базе и
   вернуть роль после проверки (изменение прав в проде, только с его
   согласия).

---

## 8. Находки вне задачи (не делаем без отдельного решения)

1. Загрузка сметы в заявку, где переход в `QUOTE_READY` невозможен
   (у сметчика из `NEW`, `ACCEPTED`, `REJECTED`; у админа из
   `ACCEPTED`/`REJECTED` без комментария), сохраняет файл и строку сметы, а
   отвечает ошибкой 409 или 422 (`admin.service.ts:142-176`). Пользователь
   видит ошибку при сохранённой смете.
2. Ссылку на файл архивной заявки по идентификатору файла
   (`GET /files/:id/download-url`) сметчик по-прежнему получит: модуль
   `files` об архиве не знает, а зависимость `files` от `requests` дала бы
   цикл. Чтобы ей воспользоваться, нужен идентификатор, увиденный до
   архивации. Принимаем как ограничение К-П2.22, проверить при матрице ролей.
3. Клиенту в журнале статусов уже сегодня приходит `actorId` сотрудника
   (UUID, не имя). Не утечка контактов, но лишнее; не трогаем.

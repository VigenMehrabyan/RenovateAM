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

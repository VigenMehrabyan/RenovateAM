-- RenovateAM: сотрудники. Роль SUPER_ADMIN, временный пароль, мягкое
-- удаление, журнал действий над сотрудниками.
-- docs/requirements/2026-12-admin-users-plan.md, раздел 2.
--
-- Идёт на боевую базу, пока работает код предыдущей версии. Поэтому:
--  * ни одна существующая строка не меняется, роль владельца здесь НЕ
--    назначается (это отдельный шаг после выкатки, docs/OPERATIONS.md);
--  * новые колонки nullable или с DEFAULT, старый код их не читает;
--  * новые значения enum в этом файле нигде не используются: в одной
--    транзакции с ADD VALUE их использовать нельзя;
--  * каждый шаг идемпотентен.

-- --------------------------------------------------------------------------
-- Значения enum
-- --------------------------------------------------------------------------
ALTER TYPE "UserRole" ADD VALUE IF NOT EXISTS 'SUPER_ADMIN';

ALTER TYPE "AdminActionType" ADD VALUE IF NOT EXISTS 'STAFF_CREATE';
ALTER TYPE "AdminActionType" ADD VALUE IF NOT EXISTS 'STAFF_UPDATE';
ALTER TYPE "AdminActionType" ADD VALUE IF NOT EXISTS 'STAFF_PASSWORD_RESET';
ALTER TYPE "AdminActionType" ADD VALUE IF NOT EXISTS 'STAFF_ROLE_CHANGE';
ALTER TYPE "AdminActionType" ADD VALUE IF NOT EXISTS 'STAFF_DELETE';

ALTER TYPE "AdminActionTarget" ADD VALUE IF NOT EXISTS 'STAFF_USER';

-- --------------------------------------------------------------------------
-- users: временный пароль, мягкое удаление, кем создан (владелец auth)
-- --------------------------------------------------------------------------
-- TRUE: вход разрешён, но до смены пароля сервер отвечает только на
-- /auth/me, /auth/change-password, /auth/refresh, /auth/logout.
ALTER TABLE "users"
    ADD COLUMN IF NOT EXISTS "must_change_password" BOOLEAN NOT NULL DEFAULT FALSE;
-- Срок временного пароля. NULL: пароль выбран самим человеком.
ALTER TABLE "users"
    ADD COLUMN IF NOT EXISTS "temp_password_expires_at" TIMESTAMPTZ(3);
-- Мягкое удаление сотрудника. Строка остаётся ради имени в журналах.
ALTER TABLE "users"
    ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ(3);
-- Кто завёл сотрудника через раздел «Сотрудники». NULL у всех прежних.
ALTER TABLE "users"
    ADD COLUMN IF NOT EXISTS "created_by_id" UUID;
-- Исход последнего письма с временным паролем: TRUE принято каналом,
-- FALSE не принято, NULL письма не было или пароль уже сменён.
-- Предупреждение «Письмо не отправлено» переживает перезагрузку страницы.
ALTER TABLE "users"
    ADD COLUMN IF NOT EXISTS "temp_password_email_sent" BOOLEAN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_created_by_id_fkey') THEN
        ALTER TABLE "users"
            ADD CONSTRAINT "users_created_by_id_fkey"
            FOREIGN KEY ("created_by_id") REFERENCES "users" ("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
    -- Срок бывает только у временного пароля.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_temp_password_requires_flag') THEN
        ALTER TABLE "users"
            ADD CONSTRAINT "users_temp_password_requires_flag"
            CHECK ("temp_password_expires_at" IS NULL OR "must_change_password");
    END IF;
    -- Исход письма с паролем имеет смысл, только пока пароль временный.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_temp_email_sent_requires_flag') THEN
        ALTER TABLE "users"
            ADD CONSTRAINT "users_temp_email_sent_requires_flag"
            CHECK ("temp_password_email_sent" IS NULL OR "must_change_password");
    END IF;
END
$$;

-- Телефон уникален среди действующих сотрудников (К-А.8). У клиентов
-- телефоны не уникальны и нужны для поиска дублей заявок, удалённые
-- сотрудники номер освобождают. Индекс, а не проверка в коде: гонка двух
-- созданий не даёт дубль.
-- Если на боевой базе у двух сотрудников один номер, этот шаг упадёт,
-- деплой не начнётся, прежний контейнер продолжит работу (проверка до
-- выкатки: docs/OPERATIONS.md).
CREATE UNIQUE INDEX IF NOT EXISTS "users_staff_phone_key"
    ON "users" ("phone")
    WHERE "role" <> 'CLIENT' AND "deleted_at" IS NULL;

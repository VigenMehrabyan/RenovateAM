# План: сотрудники, роль SUPER_ADMIN, временный пароль, мягкое удаление

Шаг 2 цикла (`.claude/skills/agile-cycle/SKILL.md`). Дата 3 декабря 2026.
Вход: `docs/requirements/2026-12-admin-users.md` (82 критерия; раздел «7а.
Решения заказчика» главнее рекомендаций в тексте). Автор: product-manager.
Кода нет, это план и граница работ.

Коротко: владелец становится `SUPER_ADMIN` (полный перечень, 24 права),
созданные им люди получают `ADMIN` (16 прав: всё, кроме ставок и раздела
«Сотрудники»). Новый раздел «Сотрудники» (`/admin/staff`) только у владельца:
список, создание, правка, новый пароль, смена роли, мягкое удаление.
Временный пароль генерирует сервер и отправляет **письмом самому
сотруднику**; в ответе API и на экране владельца его нет. До смены пароля
сотрудник может только сменить пароль. Удалённый или понижённый сотрудник
теряет доступ сразу: сервер сверяет его с базой на каждом запросе.
Новых эндпоинтов 8 (7 в разделе, включая карточку `GET /admin/staff/:id`,
и `POST /auth/change-password`), новых кодов ошибок 8, изменённых ответов 4.
Указания дизайнера готовы (`2026-12-admin-users-design.md`), его вопросы
раздела 12 закрыты контрактом ниже. Миграция одна (`0008`), переменных окружения
не добавляется. Роль владельцу назначается отдельным шагом **после** выкатки
нового кода.

---

## Дополнение ведущего (обязательно для backend и frontend)

Вопросы дизайнера из раздела 12 `2026-12-admin-users-design.md`, которых
нет в контракте ниже:

1. **`GET /admin/staff/:id`** (`admin.access`, `staff.read`) отвечает
   `200 { staff: StaffMember }` для карточки сотрудника; удалённый, клиент
   или несуществующий: `404 NOT_FOUND`.
2. **Результат последнего письма с паролем хранится на сервере**, чтобы
   предупреждение «Письмо с паролем не отправлено» пережило перезагрузку
   страницы. В миграцию 0008 добавляется колонка
   `users.temp_password_email_sent boolean NULL` (NULL: письма не было).
   Создание и перегенерация записывают в неё `passwordEmailSent`. В
   `StaffMember` добавляется поле `passwordEmailSent: boolean | null`.
   Смена пароля сотрудником обнуляет колонку вместе с прочими признаками
   временного пароля.
3. Статус пароля (`mustChangePassword`, `tempPasswordExpired`) считает
   сервер по своим часам, как уже записано в `StaffMember`; сайт часы
   браузера не использует.
4. Решения ведущего по дизайну: у сотрудников в шапке нет пункта
   «Кабинет»; раздел называется «Сотрудники»; список сотрудников
   карточками до 1280 px; экран смены пароля просит текущий (временный)
   пароль.

## 0. Поправки к критериям

Решения заказчика 7а и найденное в коде меняют часть критериев. `qa`
принимает эти критерии **в редакции этой таблицы**.

| Критерий | Было | Стало | Почему |
|---|---|---|---|
| К-А.1 | ссылка «Администраторы» | ссылка и заголовок «Сотрудники» | 7а.1 |
| К-А.12 | пароль после потери ответа выдаётся перегенерацией | пароль ушёл письмом, потеря ответа ничего не теряет; список после перезагрузки показывает человека, повтор создания `409` | 7а.2 |
| К-А.13 | письмо-приглашение без пароля, `invitationSent` | **устарел** (7а.2), в прежнем виде не принимается. Вместо него: одно письмо `STAFF_INVITE` с адресом входа, логином, временным паролем и сроком; в ответе `passwordEmailSent`; исход хранится на сервере; при `false` владелец видит предупреждение и кнопку «Отправить новый пароль», в том числе после перезагрузки | 7а.2, дополнение ведущего |
| К-А.15 | 10 в минуту на пользователя | 10 в минуту на IP, как у входа и регистрации (`@Throttle`); в тестах троттлинг выключен (`AppThrottlerGuard`), поэтому проверяется юнит-тестом метаданных метода | так устроен весь проект |
| К-А.8 | нормализация «тем же правилом, что форма регистрации» | у формы регистрации нормализации нет; берётся существующая `normalizeArmenianPhone` из `apps/web/src/features/chat/contacts.ts` | находка в коде |
| К-Б.2 | пароль не попадает в письма | пароль попадает ровно в одно место: письмо самому сотруднику. Ни в логи (включая память-канал писем), ни в ответы API, ни в `admin_actions`, ни в Telegram, ни в письма менеджеру | 7а.2 |
| К-Б.3 | пароль один раз в ответе создания, `no-store` | пароль не возвращает **ни один** ответ API | 7а.2 |
| К-Б.4 | окно «Временный пароль» с копированием | **устарел** (7а.2), в прежнем виде не принимается: пароля на экране владельца нет. Вместо него: после действия итог «Пароль отправлен на <почта>» или предупреждение об отказе почты (дизайн §3, §4) | 7а.2 |
| К-А.4, К-А.3 | статус «пароль временный» | статус пароля считает сервер по своим часам (`passwordState`), сайт часы браузера не использует; список карточками до 1280 px, таблицей от 1280 px | дизайн §12 п.1, решение ведущего |
| (шапка) | не описано | у сотрудников в шапке нет пункта «Кабинет», адрес `/cabinet` работает | решение ведущего, дизайн §1.1 |
| К-Б.11 | `event=staff_password_changed` | у сотрудника `event=staff_password_changed user=<id>`, у клиента `event=password_changed user=<id>` | эндпоинт общий |
| К-В.1 | диалог называет имя и последствия | плюс адрес, на который уйдёт новый пароль | 7а.2 |
| К-В.2, К-В.5 | новый пароль в ответе и в окне | новый пароль в новом письме; «два разных пароля» проверяются по двум письмам | 7а.2 |
| К-В.7 | письмо не отправляется | письмо с новым паролем отправляется | 7а.2 |
| К-Г.1 | лишние поля дают `400` | дают `422 VALIDATION_FAILED` с `details` по полю: так `AllExceptionsFilter` уже переводит ответ `forbidNonWhitelisted` | так устроен фильтр |
| К-Ж.3 | блокировка строк супер-админов, тест «удаление последнего отклонено, предпоследнего проходит» | через API ни один `SUPER_ADMIN` не удаляется и не меняет роль (К-Ж.1, К-Ж.2), поэтому ноль супер-админов недостижим без SQL. Тест: два супер-админа в фикстуре, удаление и смена роли друг друга дают `403 SUPER_ADMIN_PROTECTED`, два одновременных встречных удаления оставляют двоих | К-Ж.2 запрещает то, что К-Ж.3 разрешал бы |
| К-С.1 | миграция в двух файлах | один файл `0008`: новые значения enum в нём нигде не используются, а `ADD VALUE` в транзакции разрешён с PostgreSQL 12. Проверено на PostgreSQL 16 двумя прогонами подряд. Версию боевой базы devops проверяет до выкатки (раздел 6) | проверено |
| К-С.2 | проверка «24 права» | то же, плюс владелец ни на минуту не теряет вход в админку (раздел 6) | задача |

---

## 1. Архитектурные решения

### Р-1. Роль SUPER_ADMIN и права

- `UserRole` получает значение `SUPER_ADMIN` (миграция 0008, `schema.prisma`).
  Роль владельца сменяется **не миграцией и не сидом**, а отдельным SQL
  после выкатки (Р-9, раздел 6).
- Перечень прав `PERMISSIONS` (`apps/api/src/common/auth/permissions.ts`)
  получает 6 новых, всего 24:

  ```ts
  'staff.read',            // раздел «Сотрудники», список
  'staff.create',          // создать сотрудника
  'staff.update',          // имя, почта, телефон
  'staff.password.reset',  // новый временный пароль
  'staff.role.change',     // смена роли
  'staff.delete',          // мягкое удаление
  ```

- Новая константа там же:

  ```ts
  /** Права только владельца. ADMIN = весь перечень минус этот список. */
  export const SUPER_ADMIN_ONLY = [
    'pricing.rates.read', 'pricing.rates.write',
    'staff.read', 'staff.create', 'staff.update',
    'staff.password.reset', 'staff.role.change', 'staff.delete',
  ] as const satisfies readonly Permission[];
  ```

- Таблица ролей:

  | Роль | Права | Сколько |
  |---|---|---|
  | `CLIENT` | нет | 0 |
  | `ESTIMATOR` | без изменений: `admin.access`, `requests.read_all`, `requests.status.change`, `requests.comment`, `quotes.upload`, `quotes.download`, `chat.leads.read`, `chat.leads.handle`, `files.download_any` | 9 |
  | `ADMIN` | `ALL_PERMISSIONS` минус `SUPER_ADMIN_ONLY`: `admin.access`, `requests.read_all`, `requests.status.change`, `requests.status.change_any`, `requests.comment`, `quotes.upload`, `quotes.download`, `requests.archive.view`, `requests.archive`, `requests.restore`, `requests.delete`, `chat.leads.read`, `chat.leads.handle`, `chat.leads.delete`, `users.read`, `files.download_any` | 16 |
  | `SUPER_ADMIN` | `ALL_PERMISSIONS` (ссылка на перечень, как раньше у `ADMIN`) | 24 |

  `ADMIN` вычисляется вычитанием, чтобы завтрашнее право по умолчанию было у
  админа; тест К-З.1 закрепляет **точный** список из 16, поэтому новое право
  делает тест красным, пока разработчик не решит, у кого оно.
- `ASSIGNABLE_STAFF_ROLES = ['ADMIN'] as const` (серверная константа, файл
  `apps/api/src/modules/auth/staff/staff-roles.ts`). Расширяется строкой
  (7а.3). Отдаётся сайту в ответе списка (`assignableRoles`).
- `isStaffRole` (`status-machine.ts`) правок не требует: он спрашивает
  `admin.access` в таблице, а у строки `SUPER_ADMIN` оно есть. Тест «у каждой
  роли enum есть строка таблицы» (`permissions.test.ts`) остаётся и ловит
  забытую строку.
- Сайт: тип `UserRole` и `Permission` расширяются, решение «показывать или
  нет» по-прежнему только через `can()`. Название роли в локалях: «Супер-админ»
  (ru), «Super admin» (en), hy см. открытый вопрос 1.

### Р-2. Где живёт логика сотрудников

- Таблица `users` принадлежит `auth`, поэтому весь раздел живёт в модуле
  `auth`, в подпапке `apps/api/src/modules/auth/staff/`: `staff.controller.ts`
  (`@Controller('admin/staff')`), `staff.service.ts`, `staff.repository.ts`,
  `staff-roles.ts`, `temp-password.ts`, `dto/`. Прецедент: `ChatAdminController`
  живёт в `chat` под адресом `/admin/chat` (контроллер у владельца таблиц, а не
  пересылка через `admin`). Проверка границ (`check-module-boundaries.mjs`)
  берёт модуль по первой папке, подпапка ей не мешает.
- Журнал пишет `auth` через `AUDIT_PUBLIC_SERVICE`: `AuthModule` импортирует
  `AuditModule` (листовой, цикла нет). `audit` таблицу `users` не читает
  (К-С.3).
- Письма через `NOTIFICATIONS_PUBLIC_SERVICE`, только после коммита.
- `AuthPublicService` получает метод проверки сессии (Р-5) и поле
  `deleted: boolean` в `PublicUser` (для пометки «удалён» в журнале статусов).

### Р-3. Временный пароль

- **Генерация** на сервере, `generateTemporaryPassword()` в
  `auth/staff/temp-password.ts`: длина 14, `crypto.randomInt` по алфавиту
  `ABCDEFGHJKLMNPQRSTUVWXYZ` + `abcdefghijkmnopqrstuvwxyz` + `23456789` (57
  знаков, без `0 O 1 l I`; около 81 бита). Если в результате нет заглавной,
  строчной или цифры, генерация повторяется целиком (без подстановки в
  позицию: подстановка смещала бы распределение). Только буквы и цифры: в
  HTML письма экранировать нечего, при копировании нечего потерять. Всегда
  проходит `PASSWORD_RULE`.
- **Хранение**: только bcrypt-хеш, cost 12 (`BCRYPT_COST`), в
  `password_hash`. Открытый пароль живёт в одной локальной переменной метода
  от генерации до `notifications.send` и никуда больше не передаётся.
- **Срок**: `TEMP_PASSWORD_TTL_MS = 72 * 60 * 60 * 1000` в
  `auth/staff/temp-password.ts`; при выдаче `must_change_password = true`,
  `temp_password_expires_at = now() + 72 ч`.
- **Письмо**: два новых события уведомлений, имена как в указаниях
  дизайнера (`2026-12-admin-users-design.md` §9): `STAFF_INVITE` при
  создании, `STAFF_TEMP_PASSWORD` при перегенерации. Поля одинаковые:

  ```ts
  | {
      type: 'STAFF_INVITE' | 'STAFF_TEMP_PASSWORD';
      to: string;                       // почта самого сотрудника
      locale: Locale;                   // у нового сотрудника RU (К-А.11)
      fullName: string;
      role: UserRole;                   // название роли на языке письма
      login: string;                    // та же почта
      temporaryPassword: string;
      expiresAt: Date;                  // в письме датой и временем по Asia/Yerevan, с пометкой «время Еревана»
      loginLink: string;                // `${APP_URL}/login`
    }
  ```

  Шаблон в `templates.ts`, тексты на трёх языках из дизайна §10.5
  (окончательные, без запрещённых знаков). Макет `email-layout.ts`
  получает два необязательных поля `EmailContent` (дизайн §9.1):
  - `secret: { label, value }`: блок пароля моноширинным шрифтом, `user-select:
    all`, значение экранируется как все подстановки; в текстовой версии
    отдельная строка «Временный пароль: <пароль>»;
  - выбор обвязки для служебных писем: без строки про предварительные суммы
    и со своей строкой вместо «Если вы не запрашивали это письмо» (письмо
    никто не запрашивал). Тест `templates.test.ts` «во всех письмах общий
    макет» меняется: шапка общая у всех, оговорка о ценах у всех, кроме двух
    писем сотрудникам.

  Каналы: Resend (бой) и память (тесты). Telegram события **не
  поддерживает** (`SUPPORTED` в `telegram.channel.ts` не меняется, тест это
  фиксирует). Тело письма, текст и HTML, не пишутся в лог ни при успехе, ни
  при отказе канала (дизайн §9.1, К-Б.2). `MemoryEmailChannel` сегодня пишет
  в лог `debug` весь текст письма: для двух писем сотрудникам он пишет только
  тип и адресата (`[текст скрыт: временный пароль]`), иначе тест К-Б.2
  краснеет.
- **Отказ канала**: создание и перегенерация **не откатываются** и не
  отвечают `502`: действие выполнено, пароль выпущен, отказ канала не ошибка
  запроса (дизайн §12 п.3). Создание `201`, перегенерация `200`, в ответе
  `passwordEmailSent: false` (как `emailVerificationSent` при регистрации),
  лог `error` `event=staff_temp_password_email_failed staff=<id> error=<текст
  провайдера>`. Почему не откат: учётная запись без известного пароля
  безвредна, а откат после отправки письма невозможен в общем случае (канал
  мог принять письмо и ответить ошибкой).
- **Исход письма хранится** (дополнение ведущего п.2): колонка
  `users.temp_password_email_sent BOOLEAN NULL`. Создание и перегенерация
  после попытки отправки пишут в неё `passwordEmailSent` отдельным
  `UPDATE` (письмо уходит после коммита основной транзакции). `NULL`: письма
  не было или пароль уже не временный; смена пароля, восстановление по почте
  и удаление ставят `NULL`. `StaffMember.passwordEmailSent` отдаёт её как
  есть, поэтому предупреждение «Письмо с паролем не отправлено» и статус в
  списке переживают перезагрузку. Владелец исправляет перегенерацией: новый
  пароль, новое письмо, новый исход.
- **Перегенерация**, одной транзакцией (`SELECT ... FOR UPDATE` строки
  сотрудника): новый хеш, `must_change_password = true`, срок заново 72 ч,
  все неотозванные `refresh_tokens` человека отзываются, неиспользованные
  `password_reset_tokens` и `verification_tokens` гасятся. После коммита:
  письмо, журнал, лог. Старый пароль не подходит ни для входа, ни как
  `currentPassword` (проверка идёт по новому хешу). Открытый access-токен
  человека в ту же секунду упирается в блок смены пароля (Р-4, Р-5): база
  уже говорит `must_change_password = true`.
- **Смена почты** владельцем пароль не отправляет (7а.2): нужна явная
  перегенерация. Сайт подсказывает это после сохранения новой почты, если у
  человека пароль ещё временный.

### Р-4. Обязательная смена пароля

- Признак `must_change_password` читается **из базы** на каждом запросе
  сотрудника (Р-5) и кладётся в `request.user.mustChangePassword`. В токен не
  пишется: перегенерация и смена пароля действуют сразу, без ожидания 15
  минут.
- Новый глобальный `PasswordChangeGuard`
  (`common/guards/password-change.guard.ts`), регистрируется `APP_GUARD`
  **между** `JwtAuthGuard` и `PermissionsGuard`. Правило: эндпоинт не
  `@Public()`, у пользователя `mustChangePassword = true`, на обработчике
  нет декоратора `@AllowWithPendingPasswordChange()`
  (`common/decorators/allow-pending-password-change.decorator.ts`): ответ
  `403 PASSWORD_CHANGE_REQUIRED`. Декоратор стоит ровно на двух
  обработчиках: `GET /auth/me`, `POST /auth/change-password`. `POST
  /auth/refresh` и `POST /auth/logout` публичные и guard проходят сами.
- Итог (К-Б.7): закрыто всё `/admin/*` (включая `/admin/chat`), `/requests/*`,
  `/files/*`, `POST /auth/resend-verification`. Публичное (расчёт, виджет
  чата, вход, восстановление) работает как у посетителя. Механизм отдельный от
  прав: пустой набор прав не закрыл бы эндпоинты без `@RequirePermissions`.
- **Тест маршрутов**: таблица строится не руками, а из роутера приложения
  (`app.getHttpAdapter().getInstance()._router.stack` или
  `DiscoveryService`), то есть новый маршрут попадает в проверку сам. Для
  каждого непубличного маршрута, кроме двух разрешённых, токен с флагом
  получает `403 PASSWORD_CHANGE_REQUIRED`. Снять guard: тест красный.
- **`POST /auth/change-password`** (любой вошедший, лимит 5 в минуту):
  1. тело `{ currentPassword, newPassword }`, `newPassword` по
     `PASSWORD_RULE` (иначе `422 VALIDATION_FAILED`);
  2. временный пароль истёк (`must_change_password` и
     `temp_password_expires_at < now()`): `403 TEMP_PASSWORD_EXPIRED`;
  3. `currentPassword` не совпал с хешем: `422 CURRENT_PASSWORD_WRONG`;
  4. `newPassword === currentPassword`: `422 PASSWORD_SAME_AS_CURRENT`;
  5. транзакция: новый хеш, `must_change_password = false`,
     `temp_password_expires_at = NULL`, `temp_password_email_sent = NULL`,
     все refresh-токены отозваны,
     неиспользованные ссылки восстановления погашены;
  6. новая пара токенов в **новой** цепочке (новый `familyId`), cookie
     refresh как при входе; ответ той же формы, что у входа. Человек остаётся
     внутри, прочие сессии не обновятся (их access-токены доживают до 15
     минут, требования это принимают, §5 «Вход и сессии»).
  7. лог `event=staff_password_changed user=<id>` (сотрудник) или
     `event=password_changed user=<id>` (клиент), без пароля.
- **Вход** (`POST /auth/login`): пароль верен, `must_change_password` и срок
  истёк: `403 TEMP_PASSWORD_EXPIRED`, токены не выдаются, лог
  `event=temp_password_expired_login user=<id>`. Проверка после сверки пароля:
  до неё ответ был бы признаком существования учётной записи.
- **Refresh**: при истёкшем временном пароле `401 REFRESH_INVALID`
  (истёкший временный пароль не открывает ничего).
- **Восстановление по почте** (`reset-password`) в той же транзакции
  снимает `must_change_password`, срок и исход письма (К-Б.10): пароль
  выбрал сам человек.
- **Экран смены пароля просит текущий (временный) пароль** (решение
  ведущего): `currentPassword` обязателен и при обязательной смене. Это
  закрывает случай «оставленная открытой вкладка»: сменить пароль может
  только тот, кто его знает.

### Р-5. Проверка сотрудника в базе на каждом запросе

Цель (7а.4, К-Е.12): удалённый или понижённый сотрудник теряет доступ сразу,
клиенты и производительность не страдают.

- `JwtAuthGuard` становится асинхронным. После проверки подписи:
  1. `tokenPerms = permissionsForRole(map, payload.role)`.
  2. Пустой набор (клиент): **в базу не ходим**, `mustChangePassword =
     false`. Для клиента ничего не меняется.
  3. Иначе одно чтение по первичному ключу:
     `AuthPublicService.getSessionState(userId)` возвращает
     `{ role, deleted, mustChangePassword } | null` (`SELECT role, deleted_at,
     must_change_password FROM users WHERE id = $1`).
  4. Нет строки или `deleted`: `401 INVALID_CREDENTIALS` (сообщение для лога
     «Session is no longer valid»), лог `warn`
     `event=staff_session_rejected user=<id> reason=deleted`.
  5. Права роли токена **не входят** в права роли из базы
     (`tokenPerms` не подмножество `permissionsForRole(map, state.role)`):
     `401 INVALID_CREDENTIALS`, лог `reason=role_changed`.
  6. Иначе `request.user = { id, role: payload.role, emailVerified,
     permissions: tokenPerms, mustChangePassword: state.mustChangePassword }`.
     Права по-прежнему по роли **токена** (К-П5.5 прошлой задачи).
- **Почему «подмножество», а не «роль равна»:** понижение (ADMIN в
  ESTIMATOR или в CLIENT, удаление) рвёт сессию сразу; повышение (ADMIN в
  SUPER_ADMIN при назначении владельца, ESTIMATOR в ADMIN) сессию **не
  рвёт**, старый токен работает со старыми правами до обновления. Это
  ровно то, что нужно для шага назначения владельца (раздел 6: ни одного
  `401` у владельца), и оставляет зелёными два существующих теста без правок:
  «повышенный в БД сметчик до обновления токена остаётся сметчиком» и
  фиктивная роль `TEST_ROLE` (её права входят в права `ESTIMATOR`, под
  которым она записана в базе).
- **Публичный эндпоинт** с токеном, не прошедшим проверку: как сегодня с
  невалидным токеном, запрос идёт анонимно (`request.user` не ставится).
- **Клиенты сайта не ломаются:** на любой `401` `apps/web/src/lib/http.ts`
  один раз делает `/auth/refresh`. Понижённому refresh выдаст токен с новой
  ролью, удалённому откажет (Р-6), и сайт закроет сессию штатно.
- **Производительность:** одно чтение по ключу на запрос сотрудника, только
  трёх колонок; сотрудников единицы, админка делает 3-6 запросов на экран.
  Прецедент `EmailVerifiedGuard` (то же чтение на каждый защищённый запрос
  клиента, `ARCHITECTURE.md` §6.1). Кеша нет намеренно: кеш вернул бы окно,
  которое закрываем.
- `AuthUser` (`common/types/auth-user.ts`) получает `mustChangePassword:
  boolean`.

### Р-6. Мягкое удаление

- Колонка `users.deleted_at`. `DELETE /admin/staff/:id` одной транзакцией
  (`SELECT ... FOR UPDATE`):
  - `deleted_at = now()`;
  - `email = 'deleted-' || id || '@deleted.invalid'` (почта свободна сразу,
    К-Е.3; уникальный индекс почты общий для всех и не мешает);
  - `phone = '+37400000000'` (код оператора 00 не существует, формат
    `+374XXXXXXXX` в колонке сохраняется; частичный индекс удалённых не
    видит, К-Е.3);
  - `address = 'deleted'`;
  - `password_hash` = bcrypt-хеш 32 случайных байт (формат валиден, значение
    не знает никто);
  - `must_change_password = false`, `temp_password_expires_at = NULL`,
    `temp_password_email_sent = NULL`;
  - `full_name` и `role` **остаются**: имя нужно журналам (К-Е.5, К-Е.6),
    роль объясняет, кем человек был;
  - все refresh-токены отозваны, неиспользованные ссылки восстановления и
    подтверждения погашены.
- Вход: `login` проверяет `deleted_at` явно (`401 INVALID_CREDENTIALS`, как
  неверный пароль, К-Е.4), хотя по прежней почте строку уже не найти.
  Refresh: `deleted_at` не пуст, `401 REFRESH_INVALID`. Восстановление: по
  прежней почте пользователя нет, `202` без письма (как сегодня для
  неизвестного адреса). Живой access-токен: `401` (Р-5).
- Ни одна строка `status_log`, `quotes`, `comments`, `rate_versions`,
  `requests`, `files`, `admin_actions`, `chat_sessions` не меняется:
  строка `users` остаётся, каскады и `SET NULL` не срабатывают (К-Е.7).
- `PublicUser.deleted`; журнал статусов сотруднику: `actorName` с именем и
  новое поле `actorDeleted: true`, сайт пишет «(удалён)» (К-Е.5). Клиенту
  `actorName` по-прежнему `null`, `actorDeleted` всегда `false`.
- `findUsersByPhone` (поиск дублей заявок) получает `deleted_at IS NULL`.
  `GET /admin/users` показывает удалённых обезличенными, с `deleted: true`
  (экрана у него нет, решение в бэклоге требований п.9).
- Восстановления нет (К-Е.11): повторный доступ это новое создание.

### Р-7. Журнал действий

Новые значения `AdminActionType`: `STAFF_CREATE`, `STAFF_UPDATE`,
`STAFF_PASSWORD_RESET`, `STAFF_ROLE_CHANGE`, `STAFF_DELETE`; `AdminActionTarget`:
`STAFF_USER`. Каждое действие одна строка: `target_type = STAFF_USER`,
`target_id` = id сотрудника, `target_number = NULL`, `operation_id` новый
UUID, `operation_size = 1`, `actor_role` снимок (`SUPER_ADMIN`). Запись после
коммита, `AuditService.record` не бросает (как у прошлых действий).

| Действие | `details` |
|---|---|
| `STAFF_CREATE` | `{ role: 'ADMIN', passwordEmailSent: boolean }` |
| `STAFF_UPDATE` | `{ fields: ['fullName' \| 'email' \| 'phone', ...] }`, только имена |
| `STAFF_PASSWORD_RESET` | `{ passwordEmailSent: boolean }` |
| `STAFF_ROLE_CHANGE` | `{ from: UserRole, to: UserRole }` |
| `STAFF_DELETE` | `{ role: UserRole }` |

Ни имени, ни почты, ни телефона, ни пароля, ни хеша (К-А.14, К-Г.7). Строки
пишутся только при реальном изменении: правка без изменений и роль «ADMIN
для ADMIN» строку не пишут.

Лог (уровень `log`, без контактов и паролей): `event=staff_created staff=<id>
by=<id> emailAccepted=<bool>`, `event=staff_updated staff=<id> by=<id>
fields=<имена>`, `event=staff_password_reset staff=<id> by=<id>
emailAccepted=<bool>`, `event=staff_role_changed staff=<id> by=<id> from=<r>
to=<r>`, `event=staff_deleted staff=<id> by=<id>`.

### Р-8. Защита от самоблокировки и порядок проверок

Порядок проверок в каждом действии раздела:

1. право (guard): `403 FORBIDDEN`;
2. тело (`ValidationPipe`): `422 VALIDATION_FAILED`;
3. цель: нет такой строки, клиент, удалённый: `404 NOT_FOUND`;
4. цель это сам актор, а действие запрещено над собой: `403
   SELF_ACTION_FORBIDDEN`;
5. цель `SUPER_ADMIN` (не сам актор): `403 SUPER_ADMIN_PROTECTED`;
6. роль не из `ASSIGNABLE_STAFF_ROLES`: `422 ROLE_NOT_ASSIGNABLE`;
7. почта или телефон заняты: `409`.

Над собой запрещено (К-Ж.1): удалить, сменить роль, выпустить новый пароль,
сменить почту (ключ `email` в теле правки своей записи). Разрешено: имя и
телефон. Свой пароль владелец меняет через `POST /auth/change-password` или
«Забыли пароль»; свою почту только SQL из `docs/OPERATIONS.md`.

Над чужим `SUPER_ADMIN` нельзя ничего (К-Ж.2). Поэтому ни один путь API не
уменьшает число супер-админов, и инвариант «хотя бы один» держится без
блокировок (поправка К-Ж.3 в разделе 0). Повысить кого-то до `SUPER_ADMIN`
через API нельзя: его нет в `ASSIGNABLE_STAFF_ROLES` (К-Д.4).

Смена роли (`PATCH /admin/staff/:id/role`) у не-`SUPER_ADMIN` сотрудника на
роль из списка: допустима, в том числе ESTIMATOR в ADMIN. Роль `CLIENT` в
списке нет: человек без прав удаляется (К-Д.3). Реальная смена: транзакция
`SELECT ... FOR UPDATE`, новая роль, refresh-токены отозваны; живой
access-токен при понижении рвётся сразу (Р-5), при повышении доживает со
старыми правами до входа.

**Сид** (`prisma/seed.ts`, К-Ж.5): логика владельца выносится в
`prisma/seed-owner.ts` (`ensureOwner(prisma, env)`), чтобы её можно было
проверить тестом:
- роль существующих учётных записей **никогда не меняется** (`update: {
  role }` удаляется);
- `SUPER_ADMIN` создаётся из `SEED_ADMIN_*` только если в базе нет ни одного
  неудалённого `SUPER_ADMIN` **и ни одного** неудалённого `ADMIN`. Именно
  так: при первой выкатке владелец ещё `ADMIN`, и проверка «нет
  супер-админа» создала бы второго пользователя с паролем из переменной, если
  почта владельца отличается от `SEED_ADMIN_EMAIL`;
- версия ставок, если её нет, создаётся с `created_by` найденного
  `SUPER_ADMIN`, иначе `ADMIN`, иначе `NULL`.

### Р-9. Назначение роли владельцу (кратко, полностью в разделе 6)

После того как новый код работает в бою: один `UPDATE` с защитными
условиями (ровно один `ADMIN`, ни одного `SUPER_ADMIN`, почта владельца),
выполняет devops через Railway по прямой команде заказчика в переписке
(изменение данных в бою), либо сам заказчик по инструкции в `OPERATIONS.md`.
Старому коду этот шаг не опасен, потому что старого кода в бою к этому
моменту нет; новому опасен быть не может: роль он знает, текущая сессия
владельца не рвётся (Р-5, повышение).

### Р-10. Сайт: маршруты по правам

- `apps/web/src/components/guards.tsx` получает
  `RequirePermission({ permission })`: внутри `RequireStaff`; нет права:
  экран «Нет доступа» (заголовок, одна строка, ссылка «В очередь заявок» на
  `/admin`), а не пустая страница и не редирект (К-А.1, К-З.4).
- `App.tsx`: `/admin/rates` под `RequirePermission('pricing.rates.read')`;
  `/admin/staff` (список) и `/admin/staff/:id` (карточка, грузится сама по
  `GET /admin/staff/:id`, поэтому переживает обновление страницы) под
  `RequirePermission('staff.read')`; `/admin/staff/new` под
  `RequirePermission('staff.create')` (маршруты дизайна §1.3, §3);
  `/change-password` под `RequireAuth`.
- `RequireAuth` и `RequireStaff`: если `user.mustChangePassword`, любой
  маршрут кроме `/change-password` ведёт на `/change-password`. Шапка при
  флаге показывает только логотип, язык и «Выйти» (К-Б.6).
- `LoginPage`: после входа с `mustChangePassword: true` переход на
  `/change-password`; `TEMP_PASSWORD_EXPIRED` показывается текстом из словаря
  ошибок.
- Ответ `403 PASSWORD_CHANGE_REQUIRED` на любом запросе (флаг выставили,
  пока экран открыт): сайт перечитывает `/auth/me` (`reload()`), guard уводит
  на смену пароля. Где ловить, решает frontend (обработчик в `http.ts`, как
  `setSessionLostHandler`, или `QueryClient`), один механизм на всё.
- Шапка (решения ведущего, дизайн §1.1): ссылка «Сотрудники» по
  `can(user, 'staff.read')`; у сотрудников (`isStaff(user)`) пункта
  «Кабинет» нет, адрес `/cabinet` работает, ссылка в подвале остаётся;
  короткие подписи меню `nav.*` по дизайну.
- Список сотрудников карточками до 1280 px, таблицей от 1280 px (решение
  ведущего, дизайн §2.2), а не до 768 px, как в очереди.
- Статус пароля в строке и карточке берётся из `passwordState` и
  `passwordEmailSent` ответа; сайт не сравнивает `tempPasswordExpiresAt` с
  часами браузера (решение ведущего).
- Страница `/change-password` открывается любому вошедшему по адресу, ссылок
  на неё нет, кроме обязательного перехода (кнопка в кабинете в бэклоге).
- Клиенту сообщения `SUPER_ADMIN` в обсуждении показываются как
  «Администратор» (К-З.8): сервер в ответах клиенту отдаёт `author.role =
  'ADMIN'` вместо `SUPER_ADMIN` (Р-11), сайту ничего не нужно.

### Р-11. Мелкие правки сервера вокруг

- `requests.service.ts`, лента обсуждения: если смотрит владелец заявки
  (клиент), `SUPER_ADMIN` в `author.role` заменяется на `ADMIN`; в базе
  остаётся фактическое значение. Сотрудникам роль как есть.
- `requests.service.ts`, журнал статусов: `actorDeleted` (Р-6).
- `notifyComment` (`byStaff = authorRole !== CLIENT`) правок не требует.
- `apps/api/test/harness.ts`: `createStaff` сейчас ставит всем сотрудникам
  один телефон `+37411000099`; частичный уникальный индекс уронит любой тест
  с двумя сотрудниками (матрица прав создаёт двоих). Телефон делается
  уникальным по счётчику (`+374110` и 5 цифр счётчика). Это **первый шаг**
  backend после миграции.

---

## 2. Миграция `apps/api/prisma/migrations/0008_staff_management/migration.sql`

Существующие: `0001_init` ... `0007_admin_archive_delete`, следующий номер
`0008`. Раннер (`apply-migrations.ts`) оборачивает файл в `BEGIN/COMMIT`.
Текст ниже прогнан на PostgreSQL 16 поверх `0001`-`0007` дважды подряд (второй
прогон только пишет «already exists, skipping»), индекс отказывает второму
сотруднику с тем же телефоном и пропускает клиентов с одинаковыми номерами.

```sql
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
```

**Обратная совместимость (старый код на новой схеме).** Между
`preDeployCommand` (миграция) и стартом нового контейнера работает старый код.

- Prisma перечисляет колонки явно: пять новых колонок старый код не видит,
  а при вставке получает умолчания (`FALSE`, `NULL`).
- `SUPER_ADMIN` и новые значения журнала до шага назначения не лежат ни в
  одной строке.
- Регистрация клиентов индексом не затронута (условие `role <> 'CLIENT'`).
  Старый код сотрудников не создаёт.
- `CHECK` нарушить нечем: старый код колонки не пишет.
- Откат кода не требует отката схемы; оговорки про данные, записанные новым
  кодом, в разделе 6.4.

Изменения `schema.prisma` (backend, затем `prisma:generate`):

```prisma
/// Роль учётной записи. Права роли: apps/api/src/common/auth/permissions.ts.
enum UserRole { CLIENT ESTIMATOR ADMIN SUPER_ADMIN }
enum AdminActionType { REQUEST_ARCHIVE REQUEST_RESTORE REQUEST_DELETE REQUEST_STATUS_MANUAL CHAT_LEAD_DELETE STAFF_CREATE STAFF_UPDATE STAFF_PASSWORD_RESET STAFF_ROLE_CHANGE STAFF_DELETE }
enum AdminActionTarget { REQUEST CHAT_SESSION STAFF_USER }

model User {
  // ... как было, плюс:
  mustChangePassword    Boolean   @default(false) @map("must_change_password")
  tempPasswordExpiresAt DateTime? @map("temp_password_expires_at") @db.Timestamptz(3)
  deletedAt             DateTime? @map("deleted_at") @db.Timestamptz(3)
  /// FK и частичный индекс телефона сотрудников задаёт миграция 0008.
  createdById           String?   @map("created_by_id") @db.Uuid
  /// Исход последнего письма с временным паролем; NULL: не было или пароль не временный.
  tempPasswordEmailSent Boolean?  @map("temp_password_email_sent")
}
```

Частичный индекс Prisma описать не умеет, в схеме его нет, в миграции есть
(как частичный индекс активной заявки в `0001`). Ошибка уникальности при
гонке приходит как `P2002`; backend различает индексы по имени
(`users_email_key`, `users_staff_phone_key`), а не по списку полей:
у драйверного адаптера состав `meta` бывает разным.

---

## 3. Контракт API

Один текст для `backend` и `frontend`. Префикс `/api/v1`. Ошибки в конверте
`{ error: { code, message, details?, requestId } }`. Сайт текст `message` не
показывает никогда.

### 3.1 Роли и права

```ts
type UserRole = 'CLIENT' | 'ESTIMATOR' | 'ADMIN' | 'SUPER_ADMIN';
type StaffRole = 'SUPER_ADMIN' | 'ADMIN' | 'ESTIMATOR';
type AssignableStaffRole = 'ADMIN';          // сейчас одно значение (7а.3)

type Permission =
  | /* 18 прежних прав без изменений */
  | 'staff.read'
  | 'staff.create'
  | 'staff.update'
  | 'staff.password.reset'
  | 'staff.role.change'
  | 'staff.delete';
```

Таблица ролей: Р-1.

### 3.2 Изменения существующих ответов

**`POST /auth/login`** (`200`): `user` получает `mustChangePassword: boolean`;
`role` может быть `SUPER_ADMIN`. Новый отказ: `403 TEMP_PASSWORD_EXPIRED`
(пароль верен, временный, срок истёк; токенов нет, cookie нет).
Удалённый: `401 INVALID_CREDENTIALS`, как неверный пароль.

```ts
interface LoginResponse {
  accessToken: string;
  user: {
    id: string; fullName: string; email: string; role: UserRole;
    locale: 'RU' | 'HY' | 'EN'; emailVerified: boolean;
    permissions: Permission[];
    mustChangePassword: boolean;          // НОВОЕ
  };
}
```

**`GET /auth/me`** (любой вошедший, доступен и при `mustChangePassword`):
прежний профиль плюс `mustChangePassword: boolean`,
`tempPasswordExpiresAt: string | null`.

**`POST /auth/refresh`**: форма прежняя. Удалённый или истёкший временный
пароль: `401 REFRESH_INVALID`. Новый токен несёт роль из базы.

**Любой непубличный эндпоинт с токеном сотрудника:** удалён или права роли
в базе не покрывают права роли токена: `401 INVALID_CREDENTIALS` (сайт
делает refresh, Р-5). Флаг смены пароля: `403 PASSWORD_CHANGE_REQUIRED`
(кроме `GET /auth/me`, `POST /auth/change-password`).

**Журнал статусов** (`statusLog` в `GET /admin/requests/:id` и
`GET /requests/:id`):

```ts
interface StatusLogEntry {
  // прежние поля: id, fromStatus, toStatus, actorId, actorName, manual, comment, createdAt
  actorDeleted: boolean;   // НОВОЕ. Автор удалён (мягко); клиенту всегда false
}
```

**Обсуждение заявки** (`comments[].author.role`): клиенту-владельцу
`SUPER_ADMIN` приходит как `ADMIN`; сотрудникам фактическая роль.

**`GET /admin/users`** (`users.read`, без экрана): элементы получают
`deleted: boolean`, `role` может быть `SUPER_ADMIN`.

### 3.3 Новые эндпоинты

| Метод и путь | Права | Ответ | Назначение |
|---|---|---|---|
| `GET /admin/staff` | `admin.access`, `staff.read` | `200 StaffListResponse` | Список сотрудников |
| `GET /admin/staff/:id` | `admin.access`, `staff.read` | `200 StaffDetailResponse` | Карточка по прямой ссылке; удалённый, клиент, нет такого: `404 NOT_FOUND` |
| `POST /admin/staff` | `admin.access`, `staff.create` | `201 { staff, passwordEmailSent }` | Создать, письмо с паролем |
| `PATCH /admin/staff/:id` | `admin.access`, `staff.update` | `200 { staff }` | Имя, почта, телефон |
| `PATCH /admin/staff/:id/role` | `admin.access`, `staff.role.change` | `200 { staff, changed }` | Сменить роль |
| `POST /admin/staff/:id/temporary-password` | `admin.access`, `staff.password.reset` | `200 { staff, passwordEmailSent }` | Новый временный пароль письмом |
| `DELETE /admin/staff/:id` | `admin.access`, `staff.delete` | `204` | Мягкое удаление |
| `POST /auth/change-password` | любой вошедший | `200 LoginResponse` + cookie refresh | Сменить свой пароль |

Лимиты: `POST /admin/staff` и `POST .../temporary-password` 10 в минуту
(`@Throttle`, по IP), `POST /auth/change-password` 5 в минуту. Остальные в
общем лимите.

```ts
interface StaffMember {
  id: string;
  fullName: string;
  email: string;
  phone: string;                         // +374XXXXXXXX
  role: StaffRole;
  mustChangePassword: boolean;           // пароль временный, ещё не сменён
  tempPasswordExpiresAt: string | null;  // ISO, для подписи «до <дата>»
  tempPasswordExpired: boolean;          // по часам сервера
  /**
   * Статус пароля по часам сервера (дизайн §12 п.1): совпадает с тем, что
   * ответит вход. ACTIVE: пароль задан самим человеком; PENDING: временный,
   * срок не вышел; EXPIRED: временный, срок вышел.
   */
  passwordState: 'ACTIVE' | 'PENDING' | 'EXPIRED';
  /**
   * Исход последнего письма с временным паролем (колонка
   * temp_password_email_sent): true принято, false не принято, null письма
   * не было или пароль уже не временный. false при PENDING или EXPIRED
   * сайт показывает статусом «Письмо не отправлено» (дизайн §12 п.4).
   */
  passwordEmailSent: boolean | null;
  createdAt: string;
  createdBy: { id: string; fullName: string } | null;  // null у заведённых до раздела
  isSelf: boolean;                       // строка самого владельца, «Это вы»
  /** Что можно сделать с записью. Решает сервер, сайт только показывает. */
  can: {
    edit: boolean;            // имя и телефон
    editEmail: boolean;
    resetPassword: boolean;
    changeRole: boolean;
    delete: boolean;
  };
}
interface StaffListResponse {
  items: StaffMember[];                  // не удалённые SUPER_ADMIN, ADMIN, ESTIMATOR; клиентов нет
  assignableRoles: AssignableStaffRole[];// для формы и смены роли (К-А.5, К-Д.2)
  tempPasswordTtlHours: number;          // 72, для подписи в интерфейсе
}
/**
 * Карточка. `staff` той же формы, что в списке (дополнение ведущего п.1);
 * роли и срок добавлены, чтобы карточка по прямой ссылке рисовала поле роли
 * без запроса списка.
 */
interface StaffDetailResponse {
  staff: StaffMember;
  assignableRoles: AssignableStaffRole[];
  tempPasswordTtlHours: number;
}
```

`passwordEmailSent` в **ответах** создания и перегенерации (`boolean`) это
исход только что сделанной попытки; то же значение сразу лежит и в
`staff.passwordEmailSent`.

Порядок `items`: `created_at` по убыванию, при равенстве `id` по убыванию.
Пагинации нет (сотрудников единицы). Хеша и пароля в ответе нет ни при
каких условиях.

`can` по строкам: своя запись `{ edit: true, editEmail: false,
resetPassword: false, changeRole: false, delete: false }`; чужой
`SUPER_ADMIN` всё `false`; `ADMIN` и `ESTIMATOR` всё `true`. Сервер
проверяет то же самое независимо от `can` (Р-8).

**`POST /admin/staff`**, тело:

```ts
interface CreateStaffBody {
  fullName: string;   // обрезка пробелов по краям, затем 2-200; буквы латиницы, кириллицы, армянского, пробел, дефис, апостроф ', точка; первая буква обязательна
  email: string;      // формат, до 320, сервер приводит к нижнему регистру
  phone: string;      // ровно +374XXXXXXXX (сайт нормализует ввод до отправки)
  role: string;       // обязателен; допустимы только ASSIGNABLE_STAFF_ROLES
}
```

Успех `201`: строка с ролью из тела, `email_verified_at = now()`,
`must_change_password = true`, срок 72 ч, `locale = 'RU'`, `address =
'Yerevan'`, `created_by_id` = актор; письмо `STAFF_INVITE`, его исход в
`temp_password_email_sent`; журнал `STAFF_CREATE`. Перегенерация шлёт
`STAFF_TEMP_PASSWORD`.

**`PATCH /admin/staff/:id`**, тело `{ fullName?, email?, phone? }`, правила
полей как при создании, минимум одно поле. Значение, равное текущему, не
конфликт и не изменение. Смена почты: в той же транзакции отозваны
refresh-токены, погашены неиспользованные ссылки восстановления и
подтверждения; пароль, флаг смены и `email_verified_at` не меняются; письма
не уходят (К-Г.3). Смена имени и телефона сессий не трогает.

**`PATCH /admin/staff/:id/role`**, тело `{ role: string }`. `changed: false`,
если роль та же (журнала нет).

**`POST /admin/staff/:id/temporary-password`**, тела нет. Р-3.

**`DELETE /admin/staff/:id`**: Р-6. Повтор: `404 NOT_FOUND`.

**`POST /auth/change-password`**, тело `{ currentPassword: string (1-200),
newPassword: string (PASSWORD_RULE, до 200) }`. Р-4.

### 3.4 Ошибки по эндпоинтам

| Код | HTTP | Где | `details` |
|---|---|---|---|
| `INVALID_CREDENTIALS` | 401 | все раздела без токена или с отвергнутым токеном сотрудника; вход удалённого | |
| `FORBIDDEN` | 403 | раздел без права (`ADMIN`, `ESTIMATOR`, `CLIENT`) | |
| `PASSWORD_CHANGE_REQUIRED` **(новый)** | 403 | любой непубличный, кроме `me` и `change-password`, при флаге | |
| `TEMP_PASSWORD_EXPIRED` **(новый)** | 403 | вход; `change-password` | |
| `SELF_ACTION_FORBIDDEN` **(новый)** | 403 | удалить себя, своя роль, свой новый пароль, своя почта | |
| `SUPER_ADMIN_PROTECTED` **(новый)** | 403 | любое действие над чужим `SUPER_ADMIN` | |
| `NOT_FOUND` | 404 | цель не найдена, клиент, удалённый | |
| `MALFORMED_REQUEST` | 400 | `:id` не UUID (`ParseUUIDPipe`, как везде) | |
| `EMAIL_ALREADY_REGISTERED` | 409 | создание, правка: почта занята кем угодно | `[{ field: 'email', code: 'TAKEN' }]`, плюс `{ field: 'phone', code: 'TAKEN' }`, если занят и телефон |
| `PHONE_ALREADY_USED` **(новый)** | 409 | создание, правка: телефон у другого действующего сотрудника (почта свободна) | `[{ field: 'phone', code: 'TAKEN' }]` |
| `VALIDATION_FAILED` | 422 | тело; лишние поля (`role`, `password`, `id` в правке); правка без полей | `[{ field, code }]`; пустая правка `[{ field: 'body', code: 'EMPTY' }]` |
| `ROLE_NOT_ASSIGNABLE` **(новый)** | 422 | создание, смена роли: роль не из списка | `[{ field: 'role', code: 'NOT_ASSIGNABLE' }]` |
| `CURRENT_PASSWORD_WRONG` **(новый)** | 422 | `change-password` | `[{ field: 'currentPassword', code: 'WRONG' }]` |
| `PASSWORD_SAME_AS_CURRENT` **(новый)** | 422 | `change-password` | `[{ field: 'newPassword', code: 'SAME' }]` |
| `RATE_LIMITED` | 429 | создание, новый пароль, смена пароля сверх лимита | |
| `REFRESH_INVALID` | 401 | refresh удалённого или с истёкшим временным паролем | |

Порядок проверок: Р-8. При конфликте почты и телефона сразу код
`EMAIL_ALREADY_REGISTERED`, в `details` оба поля: сайт подсвечивает оба.

### 3.5 Новые тексты на сайте

Коды конверта, новые: 8. Сервер: `ErrorCode` в `error-codes.ts`. Сайт:
`errors.<CODE>` в трёх локалях (читает `useCodeMessage`, сам файл не
меняется). Окончательные тексты интерфейса и ошибок берутся из дизайна
§10 (`2026-12-admin-users-design.md`); таблица ниже черновик плана, при
расхождении главнее дизайн. Без длинного и среднего тире, многоточия одним
знаком, точки посередине, стрелок и «лапок» (`CLAUDE.md` §3):

| Код | ru | en | hy |
|---|---|---|---|
| `PASSWORD_CHANGE_REQUIRED` | Сначала смените временный пароль. | Change your temporary password first. | Նախ փոխեք ժամանակավոր գաղտնաբառը: |
| `TEMP_PASSWORD_EXPIRED` | Срок временного пароля истёк. Попросите выдать новый или воспользуйтесь восстановлением пароля. | The temporary password has expired. Ask for a new one or use password recovery. | Ժամանակավոր գաղտնաբառի ժամկետն անցել է: Խնդրեք նորը կամ օգտվեք գաղտնաբառի վերականգնումից: |
| `SELF_ACTION_FORBIDDEN` | Это действие нельзя выполнить со своей учётной записью. | You cannot do this to your own account. | Այս գործողությունը հնարավոր չէ կատարել սեփական հաշվի հետ: |
| `SUPER_ADMIN_PROTECTED` | Учётную запись владельца нельзя изменить или удалить. | The owner account cannot be changed or deleted. | Սեփականատիրոջ հաշիվը հնարավոր չէ փոխել կամ ջնջել: |
| `PHONE_ALREADY_USED` | Этот телефон уже указан у другого сотрудника. | This phone number already belongs to another staff member. | Այս հեռախոսահամարն արդեն նշված է այլ աշխատակցի մոտ: |
| `ROLE_NOT_ASSIGNABLE` | Эту роль назначить нельзя. | This role cannot be assigned. | Այս դերը հնարավոր չէ նշանակել: |
| `CURRENT_PASSWORD_WRONG` | Текущий пароль указан неверно. | The current password is incorrect. | Ընթացիկ գաղտնաբառը սխալ է: |
| `PASSWORD_SAME_AS_CURRENT` | Новый пароль должен отличаться от текущего. | The new password must differ from the current one. | Նոր գաղտնաբառը պետք է տարբերվի ընթացիկից: |

Кроме кодов: названия роли `SUPER_ADMIN` в `discussion.roles` и в разделе;
тексты раздела `admin.staff.*` (designer); предупреждение «Письмо с паролем
не отправлено» (не код конверта, ключ раздела, по `passwordEmailSent:
false`); экран «Нет доступа»; экран смены пароля; пометка «(удалён)» в
журнале статусов.

---

## 4. Раздел работ

Ни один файл не правят двое. `designer` пишет только свой файл указаний,
`devops` только `docs/OPERATIONS.md`, `product-manager` только
`docs/STATUS.md` (и `docs/INCIDENTS.md`, если что-то сломается по дороге).

### 4.1 `designer` (до визуальной работы frontend)

Файл: `docs/requirements/2026-12-admin-users-design.md`. **Готов** (3
декабря), вопросы его раздела 12 закрыты контрактом (раздел 3) и решениями
ведущего (раздел 0, дополнение в начале плана). Дальше designer смотрит
скриншоты frontend по своему разделу 14 до передачи в `qa`.

### 4.2 `backend` (только `apps/api` и два документа)

Файлы:

- `apps/api/prisma/migrations/0008_staff_management/migration.sql` (новый, текст из раздела 2)
- `apps/api/prisma/schema.prisma`
- `apps/api/prisma/seed.ts`, `apps/api/prisma/seed-owner.ts` (новый)
- `apps/api/src/common/auth/permissions.ts`, `permissions.test.ts`
- `apps/api/src/common/guards/jwt-auth.guard.ts` (асинхронный, Р-5)
- `apps/api/src/common/guards/password-change.guard.ts` (новый)
- `apps/api/src/common/decorators/allow-pending-password-change.decorator.ts` (новый)
- `apps/api/src/common/types/auth-user.ts`
- `apps/api/src/common/errors/error-codes.ts` (8 кодов)
- `apps/api/src/app.module.ts` (порядок guard-ов: Throttler, Jwt, PasswordChange, Permissions)
- `apps/api/src/modules/auth/auth.controller.ts`, `auth.service.ts`, `auth.repository.ts`, `auth.module.ts`, `public/index.ts`, `dto/change-password.dto.ts` (новый)
- `apps/api/src/modules/auth/staff/` (новая папка: `staff.controller.ts`, `staff.service.ts`, `staff.repository.ts`, `staff-roles.ts`, `temp-password.ts`, `temp-password.test.ts`, `dto/create-staff.dto.ts`, `dto/update-staff.dto.ts`, `dto/change-role.dto.ts`)
- `apps/api/src/modules/notifications/public/index.ts`, `templates.ts`, `templates.test.ts`, `email-layout.ts` (`secret`, обвязка служебных писем), `channels/memory-email.channel.ts`, `channels/telegram.channel.test.ts`
- `apps/api/src/modules/requests/requests.service.ts`, `public/index.ts` (`actorDeleted`, роль автора для клиента)
- `apps/api/test/harness.ts` (уникальный телефон `createStaff`, хелпер `createSuperAdmin`, хелпер «последнее письмо с паролем»)
- тесты: `permissions.test.ts` (столбец `SUPER_ADMIN`, 8 эндпоинтов только владельца, 6 новых эндпоинтов), `admin.test.ts` и `requests.test.ts` (вызовы ставок переводятся на `SUPER_ADMIN`), новые `staff.test.ts`, `staff-session.test.ts`, `change-password.test.ts`, `seed-owner.test.ts`
- `docs/ARCHITECTURE.md`: §2.2-2.3 (раздел сотрудников в `auth`, `getSessionState`, `PublicUser.deleted`), §4.1 (новые колонки, частичный индекс, мягкое удаление), §4.12 (новые значения журнала), легенда доступа §5 (строка «admin только ADMIN» заменяется: **super** только `SUPER_ADMIN`, **admin** `ADMIN` и `SUPER_ADMIN`), §5.1 (`change-password`, `login`, `me`), §5.5 и §5.6 (эндпоинты раздела), §6.1 (проверка сотрудника в базе), §6.3 (роли и права, порядок guard-ов, `PasswordChangeGuard`), §6.5 (восстановление снимает флаг), §9 (коды), §11 вопрос 12 закрыт
- `docs/MVP.md` §3: владелец `SUPER_ADMIN`, созданные `ADMIN`, ссылка на план

Порядок внутри backend:

1. **До любых правок** прогнать матрицу прав (`test/permissions.test.ts`) и
   записать в отчёт, что зелёная: эталон «как было».
2. Миграция, схема, `prisma:generate`, `db:setup` на тестовой базе дважды;
   сразу `harness.ts` (уникальные телефоны), весь `pnpm --filter
   @renovateam/api test` зелёный **до** изменения таблицы прав.
3. Права (Р-1), матрица со столбцом `SUPER_ADMIN`; ставки в тестах на
   `SUPER_ADMIN`.
4. Проверка сотрудника в базе (Р-5), `PasswordChangeGuard` (Р-4), `me`,
   `login`, `refresh`, `change-password`, `reset-password`.
5. Сид (Р-8).
6. Раздел: список, создание, письмо, правка, новый пароль, роль, удаление.
7. Журнал статусов и обсуждение (Р-11).
8. Документы.

Обязательные тесты (каждый «сломай и увидь красный», в отчёте что ломали):

- К-З.1, К-З.3: точный список 16 прав `ADMIN`, 24 у `SUPER_ADMIN` по ссылке;
  добавить в перечень лишнее право: красный.
- Матрица: пять ролей (аноним, клиент, сметчик, админ, супер-админ) на
  каждом `/admin/*`; `ADMIN` равен владельцу везде, кроме 8 эндпоинтов
  (2 ставок и 6 раздела); снять `@RequirePermissions` с любого эндпоинта
  раздела: красный (К-А.2, К-З.5).
- Блок смены пароля: таблица маршрутов из роутера (Р-4); убрать guard
  или поставить декоратор на лишний обработчик: красный (К-Б.7).
- Сессия сотрудника (Р-5): удалённый `401` на первом же запросе; понижённый
  SQL-ом `ADMIN` в `ESTIMATOR` `401`; повышенный `ESTIMATOR` в `ADMIN`
  работает со старыми правами; запрос клиента не вызывает
  `getSessionState` (шпион, ноль вызовов); убрать проверку: красный
  (К-Е.12).
- Пароль нигде, кроме письма (К-Б.2): перехват вывода логгера Nest за весь
  сценарий «создание, перегенерация, смена пароля»; пароль берётся из письма
  в памяти; его нет в логе, в телах всех ответов, в `admin_actions`;
  Telegram событие не поддерживает; вернуть печать текста в
  `MemoryEmailChannel`: красный.
- Генератор: 1000 паролей проходят `PASSWORD_RULE`, без `0 O 1 l I`, в
  каждом все три класса, повторов нет (К-Б.1).
- Создание: каждое правило полей (К-А.6-К-А.9), все ошибки тела одним
  ответом (К-А.10), почта клиента `409`, телефон клиента допустим, телефон
  сотрудника `409`; два параллельных создания с одним телефоном дают один
  `201` и один `409` (убрать индекс: красный, К-А.8).
- Отказ почты: `201`/`200` (не `502`), `passwordEmailSent: false`, человек
  создан, журнал есть; `GET /admin/staff` и `GET /admin/staff/:id` после этого
  отдают `passwordEmailSent: false`; следующая принятая перегенерация даёт
  `true`; смена пароля сотрудником даёт `null`; не записывать исход: красный
  (К-А.13 в редакции раздела 0).
- `passwordState`: `PENDING` до срока, `EXPIRED` после (подмена часов или
  `UPDATE temp_password_expires_at`), `ACTIVE` после смены; совпадает с
  ответом входа в тот же момент.
- Карточка: `GET /admin/staff/:id` для своего, чужого `ADMIN`, клиента
  (`404`), удалённого (`404`), несуществующего (`404`), не UUID (`400`).
- Письма: в HTML и тексте `STAFF_INVITE` и `STAFF_TEMP_PASSWORD` есть
  пароль, срок по Еревану, ссылка на `/login`; нет строки про суммы; тест
  знаков (`templates.test.ts`) проходит.
- Временный пароль: вход с флагом, `me` с флагом, просроченный пароль
  (подмена часов или `UPDATE temp_password_expires_at`) `403
  TEMP_PASSWORD_EXPIRED` без cookie; `change-password` все четыре ошибки;
  успех снимает флаг, старые refresh отозваны, новая пара работает,
  временный пароль больше не входит; восстановление по почте снимает флаг
  (К-Б.5-К-Б.10).
- Перегенерация: старый пароль не входит и не годится как текущий, сессии
  отозваны, ссылки погашены, второе письмо с другим паролем (К-В.2-К-В.6).
- Правка: лишние поля `422`, своя почта `403`, чужой `SUPER_ADMIN` `403`,
  смена почты отзывает refresh, старая почта не входит (К-Г.1-К-Г.8).
- Роль: `ADMIN` для `ADMIN` `200 changed: false` без журнала; `SUPER_ADMIN`,
  `CLIENT`, `ESTIMATOR` `422`; подмена константы на `['ADMIN','ESTIMATOR']`
  доказывает смену в обе стороны (К-Д.1-К-Д.6).
- Удаление: обезличивание всех полей, имя на месте, `status_log`, `quotes`,
  `comments`, `admin_actions`, `files` по нему не изменились (сравнение
  снимков строк до и после), вход, refresh, восстановление (К-Е.2-К-Е.8);
  та же почта сразу свободна (К-Е.3).
- Самоблокировка: каждое запрещённое над собой действие прямым вызовом
  (К-Ж.1); снять проверку «себя»: красный. Два супер-админа удаляют друг
  друга параллельно: оба `403`, двое на месте (К-Ж.3 в редакции раздела 0).
- Сид (К-Ж.5): повторный сид не меняет роль; сид при владельце `ADMIN` с
  другой почтой никого не создаёт; при пустой базе создаёт `SUPER_ADMIN`;
  вернуть `update: { role }`: красный.
- Журнал (К-А.14, К-Г.7, К-Д.5, К-Е.6): по строке на каждое действие, без
  контактов.
- Лимиты (К-А.15, К-Б.8): юнит-тест метаданных `@Throttle` на трёх методах.
- Обсуждение: клиент видит `ADMIN` вместо `SUPER_ADMIN`, сотрудник
  фактическую роль (К-З.8).

Критерии backend: К-А.2, К-А.3, К-А.5 (сервер), К-А.6-К-А.9 (сервер),
К-А.10 (сервер), К-А.11, К-А.12 (сервер), К-А.13 (сервер), К-А.14, К-А.15,
К-Б.1, К-Б.2, К-Б.3, К-Б.5 (сервер), К-Б.6 (сервер), К-Б.7, К-Б.8, К-Б.9,
К-Б.10, К-Б.11, К-В.2 (сервер), К-В.3, К-В.4, К-В.5 (сервер), К-В.6, К-В.7,
К-Г.1, К-Г.2 (сервер), К-Г.3, К-Г.4, К-Г.5, К-Г.6, К-Г.7, К-Г.8, К-Д.1,
К-Д.3, К-Д.4, К-Д.5, К-Д.6, К-Д.7, К-Е.2, К-Е.3, К-Е.4, К-Е.5 (сервер),
К-Е.6, К-Е.7, К-Е.8, К-Е.10 (сервер), К-Е.11, К-Е.12, К-Ж.1, К-Ж.2, К-Ж.3,
К-Ж.4, К-Ж.5, К-Ж.6, К-З.1, К-З.2, К-З.3, К-З.4 (сервер), К-З.5, К-З.6,
К-З.7, К-З.8, К-З.9 (сервер), К-С.1, К-С.3, К-С.4 (письмо), К-С.5
(ARCHITECTURE, MVP).

### 4.3 `frontend` (только `apps/web`)

Файлы:

- `apps/web/src/lib/api-types.ts` (`UserRole`, `Permission`, `mustChangePassword`, `StaffMember`, `StaffListResponse`, `StatusLogEntry.actorDeleted`)
- `apps/web/src/lib/api.ts` (`authApi.changePassword`, `staffApi`: список, создание, правка, роль, новый пароль, удаление)
- `apps/web/src/lib/http.ts` (только если обработчик `PASSWORD_CHANGE_REQUIRED` ставится здесь)
- `apps/web/src/lib/validation.ts` (`staffSchema`, `changePasswordSchema`)
- `apps/web/src/features/auth/auth-context.tsx` (сессия из ответа `change-password`, реакция на `PASSWORD_CHANGE_REQUIRED`)
- `apps/web/src/components/guards.tsx` (`RequirePermission`, переход на смену пароля), `apps/web/src/components/Layout.tsx` (ссылка «Сотрудники», шапка при флаге)
- `apps/web/src/App.tsx` (маршруты `/admin/staff`, `/change-password`, `/admin/rates` по праву)
- `apps/web/src/pages/ChangePasswordPage.tsx` (новый), `apps/web/src/pages/LoginPage.tsx`
- `apps/web/src/pages/admin/AdminStaffPage.tsx`, `AdminStaffNewPage.tsx`, `AdminStaffCardPage.tsx` (новые; разбивку по файлам frontend уточняет по дизайну §11), `apps/web/src/features/staff/` (новая папка: список, карточки, форма, диалоги, статус пароля), `apps/web/src/pages/admin/AdminRequestPage.tsx` («(удалён)» у автора в журнале)
- `apps/web/src/i18n/locales/ru.json`, `hy.json`, `en.json` (8 кодов `errors.*`, `discussion.roles.SUPER_ADMIN`, `admin.staff.*`, `auth.changePassword.*`, «Нет доступа»)
- тесты: `apps/web/test/staff.test.tsx` (новый), `change-password.test.tsx` (новый), `routes.test.tsx`, `permissions.test.ts` (18 стало 24, `SUPER_ADMIN`), `render.tsx` (права ролей), `session.test.tsx`, `fixtures/admin-live.ts` (ответы раздела, снятые с живого API)

Правила, без которых работа не принимается:

- Работа по указаниям `docs/requirements/2026-12-admin-users-design.md`.
- Телефон в форме нормализуется `normalizeArmenianPhone`
  (`features/chat/contacts.ts`), на сервер уходит только `+374XXXXXXXX`.
- Видимость по `can()` и по `StaffMember.can`, ни одного сравнения с ролью.
- Пароль на сайте не появляется нигде: его нет в ответах; форма смены
  пароля не кладёт значения в кеш TanStack Query, адрес и `localStorage`.
- Двойной клик «Создать», «Отправить новый пароль», «Удалить»,
  «Сохранить», «Сменить пароль»: ровно один запрос.
- Мок не становится вторым контрактом (`INCIDENTS.md`, «Контакты лидов»):
  когда backend готов, ответы `GET /admin/staff`, создания (оба значения
  `passwordEmailSent`), правки, удаления, `login` и `me` с флагом и ошибок
  `409`, `403`, `422` **снимаются с локально запущенного API** (запуск
  разрешён, правка `apps/api` нет) и заменяют фикстуры тестов.
- До `qa` frontend смотрит готовое глазами: 360 и 1440 px, ru/hy/en,
  скриншоты в отчёте.

Обязательные тесты (каждый «сломай и увидь красный»):

- `ADMIN` и `ESTIMATOR`: нет ссылок «Сотрудники» и «Ставки», прямые
  адреса `/admin/staff` и `/admin/rates` показывают «Нет доступа» со ссылкой
  в очередь; снять `RequirePermission`: красный (К-А.1, К-З.4).
- Флаг смены пароля: после входа переход на `/change-password`, любой
  адрес админки и кабинета ведёт туда же, навигации нет, «Выйти» есть;
  `403 PASSWORD_CHANGE_REQUIRED` с открытого экрана уводит на смену (К-Б.6).
- Смена пароля: правила, ошибки по коду, после успеха переход в `/admin`
  без повторного входа (К-Б.9, К-Б.12).
- Список: загрузка, пусто, ошибка с «Повторить»; «Это вы» без кнопок
  удаления, роли и пароля (К-А.4).
- Форма: все ошибки сразу у полей, значения сохраняются, фокус на первом
  поле с ошибкой; `409` подсвечивает поле из `details` (К-А.10).
- Двойной клик «Создать» и «Удалить»: один запрос; снять блокировку:
  красный (К-А.12, К-Е.10).
- `passwordEmailSent: false`: предупреждение и кнопка повторной отправки
  сразу после действия и после перезагрузки (статус «Письмо не отправлено»
  в списке и карточке из ответа сервера) (К-А.13 в редакции раздела 0).
- Статус пароля рисуется из `passwordState`: подмена часов браузера на
  неделю вперёд статус не меняет; брать срок из часов браузера: красный.
- Карточка `/admin/staff/:id` открывается по прямой ссылке после
  перезагрузки.
- Шапка сотрудника без «Кабинет», клиента с «Кабинетом».
- Список: на 1279 px карточки, на 1280 px таблица.
- Экран смены пароля без текущего пароля не отправляется.
- Роль: при одном значении поле только для чтения с подписью; подмена
  `assignableRoles` на два значения показывает список без правки компонента
  (К-Д.2).
- Удаление: повтор после `404` обновляет список и пишет «Уже удалён»
  (К-Е.10).
- Журнал статусов: «(удалён)» у удалённого автора (К-Е.5).

Критерии frontend: К-А.1, К-А.4, К-А.5, К-А.6-К-А.8 (форма), К-А.10,
К-А.12 (UI), К-А.13 (UI), К-Б.4, К-Б.5 (текст), К-Б.6, К-Б.12, К-В.1,
К-В.2 (UI), К-В.5 (UI), К-Г.2 (UI), К-Г.5 (UI), К-Д.2, К-Е.1, К-Е.5 (UI),
К-Е.9, К-Е.10, К-З.4 (сайт), К-З.9 (сайт), К-С.4 (локали).

### 4.4 `devops`

Файл: `docs/OPERATIONS.md`.

- Раздел «Миграция 0008»: что делает, что старый код на ней работает, что
  роль владельца она **не** назначает.
- Проверки до выкатки (раздел 6.1 ниже) с готовыми запросами.
- Шаг назначения `SUPER_ADMIN` (раздел 6.2): кто, когда, точный SQL,
  ожидаемый результат, что делает владелец после.
- Раздел «Права» переписать: роли и права (24, 16, 9, 0); проверка
  сотрудника в базе закрывает окно 15 минут для сотрудников, у клиентов
  прежнее поведение; смена почты владельца SQL-ом; назначение второго
  `SUPER_ADMIN` SQL-ом (только по решению заказчика); `SEED_ADMIN_*` задаёт
  только первого владельца пустой базы и роль существующих не трогает.
- Логи: `staff_created`, `staff_updated`, `staff_password_reset`,
  `staff_role_changed`, `staff_deleted`, `staff_password_changed`,
  `staff_temp_password_email_failed`, `staff_session_rejected`,
  `temp_password_expired_login`: что значит каждая и что делать.
- Откат выкатки 0008 (раздел 6.4).
- Переменных окружения не добавляется.

Критерии devops: К-С.2 (шаг и проверка в бою), К-С.5 (OPERATIONS).

### 4.5 `qa`

Приёмка по каждому из 82 критериев отдельно, в редакции раздела 0; гейты
всего проекта. Повтор «сломай и увидь красный» минимум для К-С.6 (блок смены
пароля, запрет «себя», право ставок у `ADMIN`, `update: { role }` в сиде,
частичный индекс телефона, блокировка двойного клика) и дополнительно:
проверка сотрудника в базе (Р-5), печать письма в `MemoryEmailChannel`,
строка `SUPER_ADMIN` в таблице прав.

Отдельно (до выкатки, как в прошлой задаче): **старый код на новой схеме**.
Код `a3568ba` на базе после `0008`: весь его набор тестов; плюс ручная
проверка отката (раздел 6.4): владелец возвращён в `ADMIN`, в базе есть
комментарий с `author_role = 'SUPER_ADMIN'` и строки `admin_actions` с
`STAFF_*`; старый код открывает карточку этой заявки без ошибки. Если
падает, шаг отката в `OPERATIONS.md` дополняется правкой `author_role`, и
это в отчёте.

### 4.6 `product-manager`

`docs/STATUS.md` после приёмки и после проверки в бою; сам прогон
`pnpm lint`, `pnpm typecheck`, `pnpm test` с цифрами в докладе.

---

## 5. Указания для designer

**Выполнено.** Дизайнер выдал `2026-12-admin-users-design.md` по этому
перечню. Где дизайн подробнее или расходится с перечнем ниже (маршруты
`/admin/staff/new` и `/admin/staff/:id`, карточки до 1280 px, статусы пароля,
шапка без «Кабинет», два события письма), главнее дизайн и решения
ведущего. Перечень оставлен как исходное задание.

Файл `docs/requirements/2026-12-admin-users-design.md`, по образцу
`2026-12-admin-archive-delete-design.md`: 360 и 1440 px, ru/hy/en, самая
длинная армянская строка на 360 px показана явно, цели касания от 44 px,
без горизонтальной прокрутки страницы. Компоненты брать готовые (`Button`,
`Field`, `PasswordInput`, `Alert`, `ConfirmDialog` из `features/admin-bulk`,
тосты), новых без нужды не заводить. Тексты черновиком в конце файла, без
запрещённых знаков.

Экраны и состояния:

1. **Ссылка «Сотрудники» в шапке** (только у владельца): место среди
   «Очередь», «Чат», «Ставки» на 1440 и в мобильном меню.
2. **Список сотрудников** `/admin/staff`.
   - 1440: таблица: имя, почта, телефон, роль, состояние пароля, создан
     (дата и кем), действия. 360: карточки (как очередь заявок).
   - Состояние пароля: «Временный, до <дата и время>», «Временный, срок
     истёк» (тон предупреждения), «Задан» (или пусто).
   - Строка владельца: пометка «Это вы», только «Изменить».
   - Строка чужого `SUPER_ADMIN` (на будущее): без действий.
   - Действия строки: «Изменить», «Новый пароль», «Удалить» (последнее в
     тоне опасности и не рядом с первым на 360).
   - Состояния: загрузка, ошибка загрузки с «Повторить», пусто («Пока только
     вы»: список из одной строки владельца, с призывом «Добавить
     сотрудника»), обычное.
   - Кнопка «Добавить сотрудника».
3. **Форма создания** (диалог на 1440, отдельный экран или лист на 360,
   решает designer): имя, почта, телефон (подсказка формата, ввод с
   пробелами и `0` принимается), роль.
   - Роль при одном значении: поле только для чтения «Администратор» с
     подписью «Других ролей пока нет»; при нескольких: список.
   - Подпись под формой: «Временный пароль придёт сотруднику на почту.
     Действует 72 часа, при первом входе его нужно сменить».
   - Состояния: ошибки у полей (все сразу, фокус на первом), занятая почта и
     занятый телефон у своих полей, кнопка «Создать» заблокирована на время
     запроса.
   - Итог: успех «Сотрудник <имя> добавлен. Пароль отправлен на <почта>»;
     отказ почты: предупреждение «Письмо с паролем не отправлено» и кнопка
     «Отправить новый пароль» прямо в нём; предупреждение не исчезает само.
4. **Форма правки**: те же поля; «Сохранить» заблокирована, пока нет
   изменений и пока идёт запрос.
   - Своя запись: почта только для чтения с подписью «Свою почту меняют
     через поддержку» (точный текст за designer), роль только для чтения.
   - После смены почты у человека с временным паролем: подсказка
     «Пароль уходил на прежний адрес. Нажмите «Новый пароль», чтобы
     отправить его на новый».
5. **Смена роли**: где живёт (в форме правки или отдельным действием), вид
   при одном значении и при нескольких; подтверждение при реальной смене
   («Сессии сотрудника будут закрыты»).
6. **Подтверждение нового пароля**: имя, адрес, куда уйдёт письмо,
   последствия «Старый пароль и все открытые сессии перестанут работать»;
   фокус на «Отмена»; итог как в п.3 (успех или отказ почты).
7. **Подтверждение удаления**: имя и почта, текст «Доступ будет закрыт
   сразу. История его действий в заявках сохранится»; фокус на «Отмена»,
   Esc закрывает; итог тостом; «Уже удалён» при `404`.
8. **Экран обязательной смены пароля** `/change-password`: шапка без
   навигации (логотип, язык, «Выйти»); заголовок и пояснение «Задайте свой
   пароль вместо временного»; поля «Текущий (временный) пароль», «Новый
   пароль», «Повторите новый пароль» с показом и скрытием; подсказка правил
   (8 символов, буква и цифра); ошибки по коду у полей; кнопка
   заблокирована на время запроса; 360 px с экранной клавиатурой.
9. **Вход**: текст ошибки `TEMP_PASSWORD_EXPIRED` с ссылкой «Забыли
   пароль?» рядом.
10. **«Нет доступа»** для `/admin/staff` и `/admin/rates` у админа без
    права: заголовок, строка, ссылка в очередь.
11. **Журнал статусов в карточке заявки**: вид пометки «(удалён)» у имени
    автора.
12. **Название роли** «Супер-админ» в обсуждении (только у сотрудников) и в
    списке.

Критерии, где designer задаёт вид: К-А.1, К-А.4, К-А.5, К-А.10, К-А.13,
К-Б.4, К-Б.6, К-Б.12, К-В.1, К-Д.2, К-Е.1, К-Е.5, К-Е.10, К-З.4, К-С.4.

---

## 6. Порядок выкатки и проверка в бою

Главное требование: владелец ни на минуту не теряет вход в админку.

Почему порядок именно такой. Старый код не знает `SUPER_ADMIN`: роль без
строки таблицы даёт пустые права и выбивает из админки. Поэтому роль
назначается только тогда, когда старого кода в бою нет. Новый код до
назначения считает владельца `ADMIN`: очередь, заявки, архив, удаление, чат
работают; ставки и раздел «Сотрудники» недоступны несколько минут между
деплоем и шагом 6.2. Это не потеря доступа, а сужение на минуты; ставки в
эти минуты не правятся. После назначения текущая сессия владельца не рвётся
(повышение, Р-5), новые права приходят с повторным входом.

### 6.1 До пуша (devops, только чтение боевой базы)

Railway, сервис Postgres, вкладка Data, или `psql` в контейнере
(`OPERATIONS.md` §8):

```sql
-- 1. Версия: ADD VALUE в транзакции нужен PostgreSQL 12 и новее.
SELECT version();

-- 2. Сотрудники: ровно один ADMIN, это владелец; его почта.
SELECT id, email, role, created_at FROM users WHERE role <> 'CLIENT' ORDER BY created_at;

-- 3. Дубли телефонов среди сотрудников: должно быть пусто, иначе индекс 0008 не создастся.
SELECT phone, count(*) FROM users WHERE role <> 'CLIENT' GROUP BY phone HAVING count(*) > 1;
```

Если в п.2 больше одного `ADMIN` или в п.3 есть строки: выкатку не
начинать, доложить. Резервная копия: логический дамп (`OPERATIONS.md` §8),
решение за заказчиком, как в прошлый раз.

### 6.2 Выкатка (человек нажимает, devops сопровождает)

1. Пуш в `main` (человек). Railway: `preDeployCommand` применяет `0008`
   (в логе `применена миграция 0008_staff_management`) и новый сид (роль
   никому не меняет); затем стартует новый код. Netlify собирает сайт.
   Старый сайт с новым сервером работает (новые поля лишь добавлены); новый
   сайт со старым сервером тоже (нет `mustChangePassword` значит `false`,
   нет `staff.read` значит нет ссылки), поэтому порядок готовности двух
   деплоев не важен.
2. Оба деплоя зелёные. Проверка без входа: `GET /api/v1/admin/staff` без
   токена `401`; тестовым клиентом `GET /auth/me` содержит
   `mustChangePassword: false` и `permissions: []`.
3. **Назначение роли.** По прямой команде заказчика в переписке devops
   выполняет через Railway (Postgres, Data) один запрос; либо заказчик сам по
   инструкции в `OPERATIONS.md`:

   ```sql
   UPDATE "users" SET "role" = 'SUPER_ADMIN'
    WHERE "email" = lower('<почта владельца из 6.1 п.2>')
      AND "role" = 'ADMIN'
      AND "deleted_at" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "users" WHERE "role" = 'SUPER_ADMIN')
      AND (SELECT count(*) FROM "users" WHERE "role" = 'ADMIN' AND "deleted_at" IS NULL) = 1
   RETURNING "id", "email", "role";
   ```

   Ожидается ровно одна строка с `SUPER_ADMIN`. Ноль строк: ничего не
   изменено (условие не выполнено), разобраться, не повторять вслепую.
   Повторный запуск безопасен: вернёт ноль строк. Запрос проверен на
   PostgreSQL 16.
4. Заказчик выходит и входит. `GET /auth/me`: `role: SUPER_ADMIN`, 24 права;
   в шапке «Ставки» и «Сотрудники».

### 6.3 Проверка в бою

Без владельца (можем сами):

1. Лог деплоя: миграция 0008 применена, сид не написал «создан» ни про
   одного пользователя.
2. Тестовым клиентом `mehvig+renovateam-test@gmail.com`: кабинет и заявка
   как раньше; `GET /admin/staff` `403`; `POST /auth/change-password` с
   неверным текущим `422 CURRENT_PASSWORD_WRONG` (пароль не меняется).

С владельцем (после 6.2 п.4; см. открытый вопрос 2):

3. Владелец создаёт тестового сотрудника: почта
   `mehvig+renovateam-staff@gmail.com` (тот же ящик, что у тестового
   клиента, читается через Gmail), телефон, не совпадающий с его
   собственным. Письмо с паролем пришло, пароль в нём, в ответе API пароля
   нет.
4. Вход тестовым сотрудником: экран смены пароля; любой адрес админки
   ведёт туда же; смена пароля; дальше очередь открывается, «Ставки» и
   «Сотрудники» нет, `/admin/rates` «Нет доступа».
5. Владелец жмёт «Новый пароль»: открытая вкладка сотрудника при следующем
   действии уходит на смену пароля, старый пароль не входит, пришло второе
   письмо с другим паролем.
6. Владелец удаляет тестового сотрудника: открытая вкладка сотрудника при
   следующем действии выходит на страницу входа; вход новым паролем `401`.
7. `admin_actions`: строки `STAFF_CREATE`, `STAFF_PASSWORD_RESET`,
   `STAFF_DELETE` с `actor_role = SUPER_ADMIN`, без контактов; в логе Railway
   нет ни одного из выданных паролей (поиск по строке пароля из письма).
8. Тестовые письма с паролями удаляются из ящика после проверки.

### 6.4 Откат

- **До шага 6.2 п.3**: как в прошлый раз, Railway и Netlify Rollback;
  схему не трогать.
- **После назначения роли** порядок обязателен, иначе владелец потеряет
  админку на старом коде:
  1. SQL: `UPDATE "users" SET "role" = 'ADMIN' WHERE "role" = 'SUPER_ADMIN'
     RETURNING "id", "email";`
  2. Решение заказчика о созданных сотрудниках: на старом коде `ADMIN` это
     все права, включая ставки, а флаг смены пароля старый код не знает.
     Либо оставить так на время отката, либо временно закрыть им вход
     (`UPDATE "users" SET "role" = 'CLIENT' WHERE "created_by_id" IS NOT
     NULL AND "deleted_at" IS NULL RETURNING "id";` и вернуть `ADMIN` после
     новой выкатки). SQL обоих вариантов в `OPERATIONS.md`.
  3. Rollback в Railway и Netlify.
  4. Если qa (п.4.5) покажет, что старый код падает на `author_role =
     'SUPER_ADMIN'` в обсуждении, сюда добавляется правка этих строк.
- Старый сид при откате ставит `ADMIN` пользователю с `SEED_ADMIN_EMAIL`:
  после п.1 это ничего не меняет.

---

## 7. Решения PM и открытые вопросы

### Решения PM (работа идёт по ним, если заказчик не скажет иначе)

- Миграция одним файлом (поправка К-С.1, раздел 0), проверена.
- Проверка сотрудника в базе по правилу «права токена входят в права роли
  в базе» (Р-5): понижение рвёт сессию сразу, повышение нет. Отсюда шаг
  назначения владельца без выхода из сессии.
- Признак «нужно сменить пароль» читается из базы, а не пишется в токен
  (Р-4): иначе перегенерация действовала бы через 15 минут.
- Отказ почты не откатывает создание и перегенерацию; владелец видит
  предупреждение и выпускает новый пароль (Р-3).
- Письмо с паролем уходит на русском: у нового сотрудника язык `RU`
  (К-А.11), поля языка в форме нет (бэклог требований п.8). Шаблон готов на
  трёх языках, и если язык появится в форме, письмо пойдёт на нём без правок.
- Раздел живёт в модуле `auth` под адресом `/admin/staff` (Р-2), как лиды
  чата живут в `chat`.
- Список отдаёт по каждой строке, что с ней можно (`can`): правила «себя» и
  «владельца» сайт не дублирует.
- Сметчики (если есть в бою) видны в списке; их можно править, удалить,
  выпустить пароль и повысить до администратора (`ADMIN` в списке ролей).
- Удалённые в `GET /admin/users` остаются обезличенными с `deleted: true`.

### Ответы заказчика (3 декабря 2026), обязательны

1. Армянское название роли владельца: «Գլխավոր ադմինիստրատոր»; русское
   «Супер-админ», английское «Super admin».
2. Проверка в бою: тестовая учётная запись `mehvig+renovateam-test@gmail.com`
   временно повышается до `SUPER_ADMIN` (SQL выполняет заказчик), ведущий
   создаёт тестового сотрудника на почту заказчика с пометкой, входит по
   письму, меняет пароль, проверяет и удаляет; роль возвращается `CLIENT`.
3. **Правило пароля: только латиница.** Сайт приводится к серверу: «буква»
   в пароле это латинская буква A-Z или a-z, везде, где проверяется пароль
   (регистрация, восстановление, смена пароля). Подсказка правил прямо
   говорит «латинская буква» на трёх языках. Сервер не меняется (он уже
   так считает); тесты сайта закрепляют, что «Пароль123» отклоняется с
   понятным текстом до отправки, а «Parol123» проходит. Это работа
   frontend в этой задаче.

### Открытые вопросы

1. **Армянское название роли владельца.** Требования оставили его
   заказчику. Предложение: «Գլխավոր ադմինիստրատոր» (дословно «главный
   администратор»). Русское «Супер-админ» и английское «Super admin»
   приняты (7а.4). До ответа в `hy.json` идёт предложение.
2. **Проверка в бою требует владельца.** Создать, перегенерировать и
   удалить сотрудника может только он. Рекомендация: заказчик сам делает
   шаги 6.3 п.3, 5, 6 (около 5 минут, по списку), команда делает остальное и
   читает письма в тестовом ящике. Альтернатива: временно сделать тестовую
   учётную запись вторым `SUPER_ADMIN` SQL-ом и вернуть после (как с `ADMIN`
   в прошлый раз); минус: на время проверки в системе два владельца.
3. **Расхождение правила пароля сайта и сервера (найдено по дороге, вне
   задачи).** Сайт считает буквой и кириллицу, и армянские буквы
   (`PASSWORD_LETTER` в `apps/web/src/lib/validation.ts`), сервер только
   латиницу (`PASSWORD_RULE` в `register.dto.ts`). Пароль «Пароль123» сайт
   пропускает, сервер отвечает ошибкой. Это уже сейчас касается
   регистрации и восстановления, а новый экран смены пароля унаследует то
   же. Рекомендация: отдельной правкой привести сайт к правилу сервера и
   написать в подсказке «латинская буква и цифра». Делать ли сейчас, в этой
   задаче? Без ответа не делаем, экран смены пароля берёт правила сайта как
   у восстановления.

---

## 8. Находки вне задачи (не делаем без отдельного решения)

1. Правило пароля сайта шире серверного (вопрос 3 выше).
2. `GET /admin/users` у `ADMIN` по-прежнему отдаёт почты, телефоны и
   адреса всех пользователей, теперь и владельца (бэклог требований п.9).
3. (Закрыто в задаче по дизайну §9.1.) Письма сотрудникам идут без
   оговорки о ценах и со своей строкой вместо «если вы не запрашивали»;
   тест общего макета правится под это.
4. Сессии, открытые до смены собственного пароля в другой вкладке, живут
   до 15 минут (принято требованиями, §5). Закрыть можно версией сессии в
   токене; в задачу не входит.

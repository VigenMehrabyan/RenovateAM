# RenovateAM — архитектура backend

Версия 0.1 · 23.08.2026 · статус: черновик под реализацию MVP

Документ описывает серверную часть: топологию, границы модулей, модель данных, контракты API, аутентификацию, работу с файлами и статусную машину заявки. Источники истины по продукту — [`README.md`](../README.md) и [`docs/MVP.md`](MVP.md); всё, чего в них нет, вынесено в раздел «Открытые вопросы», а не додумано.

---

## 1. Топология развёртывания

Два развёрнутых артефакта и три управляемых сервиса. Между фронтом и API — единственная граница: HTTPS REST.

```
                         ┌──────────────────────────────┐
   браузер клиента ─────►│  Netlify CDN                 │
   (ru / hy / en)        │  React SPA (статика)         │
                         │  pricing-core в бандле       │
                         └───────────────┬──────────────┘
                                         │ HTTPS, JSON, Bearer access-token
                                         ▼
                         ┌──────────────────────────────┐
                         │  Railway: NestJS API         │
                         │  модули: auth · pricing ·    │
                         │  requests · files ·          │
                         │  notifications · admin       │
                         └───┬──────────┬───────────┬───┘
                             │          │           │
              TLS, приватный │          │ S3 API    │ HTTPS
              connection str │          │ (ключи)   │ (API key)
                             ▼          ▼           ▼
                   ┌──────────────┐ ┌─────────┐ ┌──────────┐
                   │ PostgreSQL   │ │ CF R2   │ │ Resend   │
                   │ (Neon)       │ │ bucket  │ │ (email)  │
                   └──────────────┘ └────┬────┘ └──────────┘
                                         │ подписанный PUT/GET, TTL 15 мин
                     браузер клиента ◄───┘  (в обход API, напрямую)
```

**Границы доверия**

| Зона | Что внутри | Кому доверяем |
|---|---|---|
| Публичная (untrusted) | Браузер, SPA, содержимое форм, результат расчёта на клиенте | Ничему. Любой расчёт, пришедший с клиента, пересчитывается на сервере |
| API (trusted) | NestJS, все секреты, ключи S3, JWT-секреты, ключ Resend | Единственное место, где живут секреты |
| Данные | Neon, R2 | Доступны только API. Bucket приватный, публичного чтения нет |

Ключевые следствия:

- Клиент считает вилку локально ради мгновенного отклика (критерий приёмки US-1: «без обращения к серверу за ценой»), но при создании заявки сервер **пересчитывает** оценку заново по своей активной версии ставок и сохраняет свой результат. Присланные клиентом суммы игнорируются.
- Файлы никогда не проходят через API — только подписанные ссылки. API — плоскость управления, R2 — плоскость данных.
- CORS на API ограничен origin фронта (`APP_URL`). Rate limit — на уровне API (`@nestjs/throttler`), отдельно жёсткий для `/auth/*` и `/pricing/estimate`.

---

## 2. Границы модулей

### 2.1 Правило изоляции (механическое, не «по договорённости»)

Изоляция держится на трёх правилах, каждое из которых ломает сборку при нарушении:

1. **Структура каталогов.** Каждый модуль — `src/modules/<name>/` со строгим составом:

```
src/modules/requests/
├── requests.module.ts        # NestJS-модуль: exports: [RequestsService] и больше ничего
├── requests.service.ts       # публичный сервис = единственный вход для чужих модулей
├── requests.controller.ts    # HTTP, private
├── requests.repository.ts    # Prisma, private — НЕ экспортируется из модуля
├── dto/                      # DTO контроллера, private
└── public/                   # публичный контракт: index.ts, типы, порты
    └── index.ts              # единственный разрешённый импорт извне
```

2. **NestJS-провайдеры.** В `@Module({ exports: [...] })` попадает только публичный сервис. Репозиторий и `PrismaService` конкретного модуля не экспортируются — чужой модуль физически не может их заинжектить, DI бросит ошибку на старте.

```ts
@Module({
  imports: [PricingModule, NotificationsModule],
  controllers: [RequestsController],
  providers: [RequestsService, RequestsRepository], // репозиторий приватен
  exports: [RequestsService],                       // единственный публичный выход
})
export class RequestsModule {}
```

3. **ESLint-правило на импорты вглубь.** `@typescript-eslint/no-restricted-imports` запрещает любой путь внутрь чужого модуля, кроме `public` и самого класса NestJS-модуля `@modules/<name>/<name>.module` (он нужен для сборки графа зависимостей и доступа к внутренностям не даёт). Реальная конфигурация — в `eslint.config.mjs`:

```js
// eslint.config.mjs
'@typescript-eslint/no-restricted-imports': ['error', {
  // Рантайм Prisma-клиента — только в *.repository.ts; типы (import type) разрешены.
  paths: [{ name: '@db', allowTypeImports: true, message: '…' }],
  patterns: [
    { group: ['@modules/*/!(public|*.module)', '@modules/*/!(public)/**'], message: '…' },
    { group: ['@modules/*/*.repository', '@modules/*/*.service'], message: '…' },
    { group: ['../../**', '../*/*'], message: '…' }, // кросс-модульные относительные пути
  ],
}],
```

Третье правило — сильнее, чем задумывалось изначально: рантайм Prisma-клиента
недоступен ничему, кроме `*.repository.ts`, поэтому «сходить в чужую таблицу»
нельзя даже внутри своего модуля мимо репозитория. Перечисления `@db/enums` —
общий словарь домена и разрешены везде.

Дополнительно: **одна таблица — один владелец**. Записывать и читать таблицу через Prisma имеет право только модуль-владелец. Чужие данные берутся вызовом публичного сервиса. Для проверки в CI — линт-скрипт, который сопоставляет `prisma.<model>` в коде модуля со списком владельцев из `@owner` в `schema.prisma`.

Транзакции, пересекающие модули, не разрешены. Там, где нужна согласованность (создание заявки + фиксация оценки), владелец агрегата — `requests`, а `pricing` отдаёт ему уже посчитанное значение как данные.

### 2.2 Карта модулей

| Модуль | Ответственность | Владеет таблицами | Зависит от |
|---|---|---|---|
| `auth` | Регистрация, вход, JWT, верификация e-mail, восстановление и смена пароля, роли, раздел «Сотрудники» (`/admin/staff`, подпапка `staff/`) | `users`, `verification_tokens`, `refresh_tokens`, `password_reset_tokens` | `notifications`, `pricing`, `audit` |
| `pricing` | Ставки, версионирование, движок расчёта, быстрые расчёты | `rate_versions`, `pricing_rates`, `quick_estimates` | — |
| `requests` | Заявки, статусная машина, журнал, решения клиента, сметы, обсуждение, архив и удаление заявок | `requests`, `status_log`, `decisions`, `quotes`, `comments`, `comment_files` | `pricing`, `files`, `notifications`, `auth`, `audit` |
| `files` | Подписанные ссылки, метаданные файлов, валидация | `files` | `auth` (только гейт верификации) |
| `notifications` | Отправка писем через Resend, шаблоны, локализация | — (в MVP без своей таблицы) | — |
| `admin` | Очередь сметчика, загрузка смет, редактор ставок, разбор выбора массовых операций | нет (собственных таблиц нет) | `requests`, `pricing`, `files`, `auth` |
| `chat` | Чат-бот, лиды, удаление лидов (docs/CHAT.md) | `chat_sessions`, `chat_messages`, `chat_deleted_model_calls` | `pricing`, `notifications`, `audit` |
| `audit` | Журнал действий администратора: архив, возврат, удаление, ручной статус, удаление лидов | `admin_actions` | нет |

Раздел «Сотрудники» живёт в `auth`, а не в `admin`, хотя адрес начинается на `/admin/staff`: таблицей `users` владеет `auth` (прецедент: лиды чата в `chat` под `/admin/chat`). Журнал действий над сотрудниками он пишет через `AUDIT_PUBLIC_SERVICE`; `audit` таблицу `users` не читает. План: `docs/requirements/2026-12-admin-users-plan.md`.

`audit` листовой и отдельный от `admin` намеренно: писать в журнал должны `requests`, `chat` и `auth`, а `admin` сам зависит от `requests`, журнал в нём дал бы цикл. Запись идёт **после** коммита действия (транзакций через модули нет); `record()` не бросает, сбой пишется в лог строкой `event=admin_audit_write_failed` со всеми полями записи.

Права (`common/auth/permissions.ts`) модулем не являются: это таблица «роль, права», нужная guard-у и всем модулям, своих таблиц у неё нет (§6.3).

`notifications` и `pricing` — листья графа зависимостей: они ни к кому не обращаются, поэтому выносятся в отдельный сервис первыми и без изменений вызывающего кода.

### 2.3 Публичные интерфейсы

```ts
// modules/auth/public/index.ts
export interface AuthPublicService {
  /** Профиль пользователя без пароля и служебных полей. */
  getUserById(userId: string): Promise<PublicUser | null>;
  /**
   * Роль, удалённость и признак временного пароля одним чтением по ключу.
   * Вызывает JwtAuthGuard на каждом запросе сотрудника (§6.1), клиента нет.
   */
  getSessionState(userId: string): Promise<{ role: UserRole; deleted: boolean;
    mustChangePassword: boolean } | null>;
  /** Верифицирован ли e-mail — гейт на отправку заявки. */
  isEmailVerified(userId: string): Promise<boolean>;
  /** Поиск клиентов с тем же телефоном для дедупликации в админке. Удалённых не находит. */
  findUserIdsByPhone(phone: string): Promise<string[]>;
}
export interface PublicUser {
  id: string; fullName: string; email: string; phone: string;
  address: string; role: UserRole; locale: Locale; emailVerified: boolean;
  /** Сотрудник удалён мягко: журнал статусов пишет «(удалён)» у его имени. */
  deleted: boolean;
}
```

```ts
// modules/pricing/public/index.ts
export interface PricingPublicService {
  /** Активный набор ставок с идентификатором версии. */
  getActiveRateSet(): Promise<RateSet>;
  /** Расчёт + сохранение quick_estimate. Фиксирует rate_version_id. */
  createQuickEstimate(input: EstimateInput, userId: string | null, locale: Locale): Promise<QuickEstimateView>;
  /** Чтение сохранённого расчёта — requests кладёт его снапшот в заявку. */
  getQuickEstimate(id: string): Promise<QuickEstimateView | null>;
  /** Привязка анонимных расчётов к пользователю после регистрации. */
  attachEstimatesToUser(estimateIds: string[], userId: string): Promise<void>;
}
export interface QuickEstimateView {
  id: string; needsManual: boolean; rateVersionId: string;
  amountBase: number | null; amountMin: number | null; amountMax: number | null;
  input: EstimateInput; expiresAt: string; createdAt: string;
}
```

```ts
// modules/files/public/index.ts
export interface FilesPublicService {
  /** Метаданные подтверждённых файлов заявки — для карточки в кабинете и админке. */
  listByRequest(requestId: string): Promise<FileMeta[]>;
  countByRequest(requestId: string): Promise<number>;
  /** Привязка загруженных черновиков к созданной заявке. Чужие файлы игнорируются. */
  attachToRequest(fileIds: string[], requestId: string, userId: string): Promise<FileMeta[]>;
  /** Загрузка серверного объекта (PDF-сметы) — используется admin. */
  putObject(key: string, body: Buffer, mime: string): Promise<void>;
  /** Подписанная ссылка на чтение произвольного ключа, TTL 15 минут. */
  createDownloadUrlForKey(key: string): Promise<{ url: string; expiresAt: string }>;
  /** Ключи всех файлов заявки (подтверждённых и нет, включая вложения переписки): для удаления заявки. */
  listStorageKeysByRequest(requestId: string): Promise<string[]>;
  /** Удаление объектов по одному ключу, 8 потоков. Не бросает: ключи, которые не стёрлись, с текстом ошибки поставщика. */
  deleteObjects(keys: string[]): Promise<{ failed: Array<{ key: string; error: string }> }>;
}
export interface FileMeta {
  id: string; requestId: string | null; kind: 'BTI' | 'DESIGN';
  originalName: string; mime: string; size: number; uploadedAt: string | null;
}
```

Авторизацию по файлам модуль `files` делает **сам, по `files.user_id`**, и потому не
зависит от `requests`. Это осознанное изменение относительно первого черновика:
файл загружается ДО создания заявки (US-3 допускает отправку заявки со ссылками на
уже загруженные файлы), поэтому `request_id` обязан быть nullable, а владельца надо
знать с самого начала. Побочный выигрыш — отсутствие цикла `files ↔ requests`.

```ts
// modules/requests/public/index.ts
export interface RequestsPublicService {
  /** Заявка для сотрудника; null, если нет или архивная без права requests.archive.view. */
  getForStaff(requestId: string, actor: Actor): Promise<StaffRequestView | null>;
  /** Карточка с журналом и лентой; те же правила видимости. */
  getDetailForStaff(requestId: string, actor: Actor): Promise<StaffRequestDetailView | null>;
  /** Смена статуса из admin. Единственная точка перехода статусов. */
  transitionStatus(cmd: TransitionCommand): Promise<RequestView>;
  /** Очередь: вкладка (archived), статус, пользователи (по телефону), страница. */
  listForStaff(params: { filter: RequestsFilter; page: number; pageSize: number;
    sortDirection: 'asc' | 'desc' }): Promise<{ items: StaffRequestView[]; total: number }>;
  countTabs(): Promise<{ active: number; archived: number }>;
  /** Архив, возврат, удаление: каждая заявка в своей транзакции, отчёт по каждой. */
  bulk(action: 'ARCHIVE' | 'RESTORE' | 'DELETE', selection: RequestsSelection, actor: Actor): Promise<BulkReport>;
  /** Состав выбора для диалога подтверждения. */
  preview(selection: { ids: string[] } | { filter: RequestsFilter }): Promise<RequestsPreview>;
  /** Проверка владения — files и admin спрашивают «этот файл чей?». */
  isOwnedBy(requestId: string, userId: string): Promise<boolean>;
  /** Регистрация загруженной сметчиком сметы: файл кладёт admin, строку — requests. */
  registerQuote(params: {
    requestId: string; authorId: string; fileKey: string; totalAmount: number;
  }): Promise<RequestQuoteView>;
  /** Актуальная смета вместе с ключом файла — для подписанной ссылки. */
  getCurrentQuote(requestId: string): Promise<RequestQuoteWithKey | null>;
}
export interface TransitionCommand {
  requestId: string;
  to: RequestStatus;
  actor: Actor; // { id, role, permissions }: режим перехода решают права (§8)
  comment?: string;
}
```

```ts
// modules/audit/public/index.ts
export interface AuditPublicService {
  /** После коммита действия. Не бросает: сбой уходит в лог event=admin_audit_write_failed. */
  record(entry: AuditEntry): Promise<void>;
}
export interface AuditEntry {
  actorId: string | null; actorRole: UserRole; action: AdminActionType;
  targetType: 'REQUEST' | 'CHAT_SESSION'; targetId: string; targetNumber?: number | null;
  operationId: string; operationSize: number; details?: Record<string, unknown>; // без контактов
}
```

```ts
// modules/notifications/public/index.ts
export type NotificationEvent =
  | { type: 'EMAIL_VERIFICATION'; to: string; locale: Locale; link: string }
  | { type: 'PASSWORD_RESET'; to: string; locale: Locale; link: string }
  | { type: 'REQUEST_SUBMITTED'; to: string; locale: Locale; requestNumber: number }
  | { type: 'REQUEST_NEEDS_INFO'; to: string; locale: Locale; requestNumber: number; comment: string }
  | { type: 'QUOTE_READY'; to: string; locale: Locale; requestNumber: number }
  | { type: 'DECISION_MADE'; to: string; locale: Locale; requestNumber: number; result: DecisionResult }
  | { type: 'REQUEST_COMMENT'; to: string; locale: Locale; requestNumber: number;
      byStaff: boolean; comment: string };

export interface NotificationsPublicService {
  /** Fire-and-forget: ошибка доставки не роняет бизнес-операцию, пишется в лог. */
  send(event: NotificationEvent): Promise<void>;
}
```

`admin` публичного интерфейса не экспортирует — к нему никто не обращается изнутри API.

---

## 3. Движок расчёта (`packages/pricing-core`)

### 3.1 Почему отдельный пакет

Одна реализация исполняется в двух средах: в браузере (US-1: результат «мгновенно, без обращения к серверу за ценой») и в API (источник истины, результат которого попадает в БД). Расхождение клиентской и серверной цены — прямой репутационный риск, поэтому реализация ровно одна, а не две «синхронизированные».

Пакет не зависит от NestJS, Prisma, DOM и переменных окружения. Функция чистая: нет `Date.now()`, нет случайности, нет ввода-вывода. Отсюда — тривиальные unit-тесты и возможность прогонять один и тот же набор кейсов на обеих сторонах.

### 3.2 Типы

```ts
export interface EstimateInput {
  readonly areaSqm: number;                 // 10…1000
  readonly objectType: 'APARTMENT' | 'HOUSE';
  readonly workScope: 'TURNKEY' | 'FINISHING' | 'ROUGH';
  readonly finishPackage: 'STANDARD' | 'DESIGNER';
  readonly condition: 'NEW_BUILDING' | 'SECONDARY_WITH_DEMOLITION';
  readonly ceilingHeight: 'UP_TO_3M' | 'FROM_3M';
}

export interface RateSet {
  readonly versionId: string;               // rate_versions.id
  readonly baseRateAmd: number;             // целое число драмов, по умолчанию 60 000
  readonly workScope: Readonly<Record<WorkScope, number>>;
  readonly objectType: Readonly<Record<ObjectType, number>>;
  readonly condition: Readonly<Record<PropertyCondition, number>>;
  readonly ceilingHeight: Readonly<Record<CeilingHeight, number>>;
  readonly rangeMin: number;                // 0.85
  readonly rangeMax: number;                // 1.15
}

export interface AutomaticEstimateResult {
  readonly needsManualReview: false;
  readonly rateVersionId: string;
  readonly amountBase: number;              // целые драмы
  readonly amountMin: number;
  readonly amountMax: number;
  readonly applied: AppliedCoefficients;    // все четыре применённых множителя
  readonly currency: 'AMD';
}

export interface ManualReviewResult {
  readonly needsManualReview: true;
  readonly rateVersionId: string;
  readonly reason: 'DESIGNER_PACKAGE';      // сумм нет — намеренно
}

export type EstimateResult = AutomaticEstimateResult | ManualReviewResult;

export function calculateEstimate(input: EstimateInput, rates: RateSet): EstimateResult;
export function buildRateSet(versionId: string, values: Record<string, number>): RateSet;
export function assertValidArea(areaSqm: number): void; // бросает EstimateValidationError
```

Дискриминированное объединение по `needsManualReview` — не стилистика: при дизайнерском пакете суммы отсутствуют на уровне типа, и код, который попытается их показать, не скомпилируется. Требование «цена не показывается» (US-1) обеспечено компилятором, а не дисциплиной.

### 3.3 Формула

```
base = areaSqm × baseRateAmd × К_объём × К_объект × К_состояние × К_потолки
min  = round(base × rangeMin)     // rangeMin = 0.85
max  = round(base × rangeMax)     // rangeMax = 1.15
```

Пример из README: `80 × 60 000 × 1.0 × 1.0 × 1.0 × 1.0 = 4 800 000` → `4 080 000 … 5 520 000 AMD`.

Округление — единственное, в одной функции `toAmd = Math.round`, применяется к финальным суммам, не к промежуточным множителям. Клиент и сервер обязаны получить бит-в-бит одинаковый результат; расхождение — баг, ловится тестом с общим набором кейсов.

### 3.4 Версионирование ставок и фиксация `rate_version_id`

- Набор ставок хранится в `pricing_rates`, сгруппированный в `rate_versions`. Редактирование в админке **не изменяет строки**, а создаёт новую версию и переключает `is_active`. Старые версии не удаляются никогда (US-7).
- Каждый расчёт (`quick_estimates.rate_version_id`) хранит версию, по которой он сделан. Это даёт три вещи, каждая из которых требуется явно:
  1. **Воспроизводимость.** Оценку, выданную клиенту месяц назад, можно пересчитать и объяснить.
  2. **Отсутствие ретроактивного пересчёта.** «Новые расчёты используют актуальную версию; ранее выданные оценки не пересчитываются» (US-7).
  3. **Устойчивость к гонке.** «Админ поменял ставки во время расчёта → расчёт завершается по версии, зафиксированной на старте» (Edge cases). Реализация: `getActiveRateSet()` вызывается один раз в начале обработки запроса, дальше по коду ходит уже конкретный `RateSet` с `versionId`.
- `GET /pricing/rates` отдаёт активную версию вместе с `versionId`; клиент считает по ней и присылает `rateVersionId` вместе с параметрами. Если присланная версия больше не активна, сервер пересчитывает по актуальной и возвращает свой результат — клиентское значение никогда не принимается на веру.
- Срок жизни расчёта — 30 дней (`quick_estimates.expires_at`). Просроченный расчёт нельзя приложить к заявке: требуется пересчёт по актуальной версии (Edge cases).

---

## 4. Модель данных

PostgreSQL, Prisma. Полная схема — [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma).

**Миграции и клиент.** `prisma migrate` не используется: schema-engine Prisma требует
загрузки бинарников с `binaries.prisma.sh`, недоступной в среде разработки. Миграции —
обычные `.sql`-файлы в `prisma/migrations/*/migration.sql`, применяются идемпотентным
скриптом `pnpm db:setup` с отметкой в таблице `_migrations`. Побочная выгода: частичные
уникальные индексы и CHECK-constraint'ы, которые Prisma не выражает декларативно,
живут там же, где остальная схема. Клиент генерируется генератором `prisma-client`
с `engineType = "client"` и работает через driver adapter `@prisma/adapter-pg` —
бинарные движки не нужны ни в разработке, ни в проде.

Общие соглашения:

- Первичные ключи — `uuid` (`@db.Uuid`), кроме человекочитаемого `requests.number` (`serial`).
- Все временные метки — `timestamptz(3)`, UTC.
- **Деньги — `Int` в драмах.** Никакого `float`/`double`. Минимальная единица AMD — 1 драм, дробей не бывает; `Int` покрывает суммы до ~2.1 млрд AMD, что заведомо выше любой сметы на квартиру.
- Множители — `Decimal(14,4)`: точность важнее скорости, значений мало и читаются они редко.
- Площадь — `Decimal(7,2)` (до 99 999.99 м²), не `Float`.

| Таблица | Владелец | Назначение |
|---|---|---|
| `users` | auth | Учётные записи всех ролей |
| `verification_tokens` | auth | Одноразовые ссылки верификации e-mail |
| `refresh_tokens` | auth | Ротация и отзыв refresh-токенов |
| `password_reset_tokens` | auth | Одноразовые ссылки восстановления пароля |
| `rate_versions` | pricing | Версии набора ставок |
| `pricing_rates` | pricing | Ставки и коэффициенты внутри версии |
| `quick_estimates` | pricing | Сохранённые быстрые расчёты, в т.ч. анонимные |
| `requests` | requests | Заявки |
| `status_log` | requests | Журнал смены статусов |
| `decisions` | requests | Решение клиента по смете |
| `files` | files | Файлы клиента (БТИ, дизайн) |
| `quotes` | requests | PDF-сметы сметчика |
| `comments` | requests | Сообщения обсуждения внутри заявки |
| `comment_files` | requests | Вложения сообщений (ссылки на `files`) |

### 4.1 `users` (auth)

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | uuid | PK |
| `full_name` | varchar(200) | not null |
| `email` | varchar(320) | not null, **unique** |
| `email_verified_at` | timestamptz | null = не верифицирован |
| `phone` | varchar(20) | not null, E.164 `+374XXXXXXXX`, **не уникален** |
| `address` | varchar(500) | not null — адрес объекта |
| `password_hash` | varchar(72) | bcrypt, cost ≥ 10 |
| `role` | enum UserRole | default `CLIENT` |
| `locale` | enum Locale | default `RU` |
| `created_at`, `updated_at` | timestamptz | |
| `must_change_password` | boolean | not null, default false. TRUE: пароль временный, до смены открыты только `GET /auth/me` и `POST /auth/change-password` (§6.3) |
| `temp_password_expires_at` | timestamptz | null у пароля, выбранного самим человеком; срок временного пароля 72 часа. CHECK: только при `must_change_password` |
| `temp_password_email_sent` | boolean | исход последнего письма с временным паролем; null письма не было или пароль уже не временный. CHECK: только при `must_change_password` |
| `deleted_at` | timestamptz | мягкое удаление сотрудника |
| `created_by_id` | uuid | FK на `users`, set null: кто завёл сотрудника через раздел; null у прежних |

Роли `UserRole`: `CLIENT`, `ESTIMATOR`, `ADMIN`, `SUPER_ADMIN` (владелец, миграция 0008; назначается SQL после выкатки, `docs/OPERATIONS.md`).

Индексы: `(phone)` — дедупликация заявок в админке; `(role)` — список сотрудников; частичный уникальный `users_staff_phone_key (phone) WHERE role <> 'CLIENT' AND deleted_at IS NULL` (миграция 0008): телефон уникален среди действующих сотрудников, гонку двух созданий держит база. Prisma частичный индекс описать не умеет, его нет в `schema.prisma`.

**Мягкое удаление сотрудника** (`DELETE /admin/staff/:id`, одной транзакцией под `FOR UPDATE`): `deleted_at = now()`, почта `deleted-<id>@deleted.invalid` (прежний адрес свободен сразу), телефон `+37400000000`, адрес `deleted`, хеш пароля от 32 случайных байт, признаки временного пароля сброшены, refresh-токены отозваны, неиспользованные ссылки погашены. `full_name` и `role` остаются: имя нужно журналам. Строка остаётся, поэтому ни один каскад и `SET NULL` не срабатывает: `status_log`, `quotes`, `comments`, `files`, `admin_actions`, `rate_versions`, `requests` не меняются. Вход удалённого `401 INVALID_CREDENTIALS`, refresh `401 REFRESH_INVALID`, восстановление `202` без письма, живой access-токен `401` (§6.1). Восстановления нет: повторный доступ это новое создание.

Телефон клиента намеренно **не уникален**: верификации телефона нет, уникальность превратилась бы в вектор блокировки чужой регистрации. Дубли решаются склейкой карточек в админке, а не ограничением БД (Edge cases).

`password_hash` — 72 символа: bcrypt-хеш ровно 60 символов, запас на смену алгоритма.

### 4.2 `verification_tokens` (auth)

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | uuid | PK |
| `user_id` | uuid | FK → users, **on delete cascade** |
| `token_hash` | char(64) | **unique**, SHA-256 от токена из письма |
| `expires_at` | timestamptz | not null, +24 ч |
| `used_at` | timestamptz | null = не использован |
| `created_at` | timestamptz | |

Индексы: `(user_id, created_at)` — поиск последнего выпущенного токена для антиспама «отправить повторно»; `(expires_at)` — чистка.

В БД лежит хеш, а не сам токен: дамп БД не даёт возможности верифицировать чужие адреса.

### 4.3 `refresh_tokens` (auth)

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | uuid | PK |
| `user_id` | uuid | FK → users, cascade |
| `token_hash` | char(64) | unique, SHA-256 |
| `family_id` | uuid | цепочка ротации |
| `expires_at` | timestamptz | +30 дней |
| `revoked_at` | timestamptz | null = активен |
| `user_agent`, `ip` | varchar | для журнала сессий |

Индексы: `(user_id, revoked_at)`, `(family_id)`, `(expires_at)`.

Таблицы нет в списке MVP §5 — добавлена как следствие требования «JWT + refresh» из README: без хранения отозвать refresh невозможно.

### 4.3a `password_reset_tokens` (auth)

| Поле | Тип | Ограничения |
|---|---|---|
| `id` | uuid | PK |
| `user_id` | uuid | FK → users, **on delete cascade** |
| `token_hash` | char(64) | **unique**, SHA-256 от токена из письма |
| `expires_at` | timestamptz | not null, **+60 минут** |
| `used_at` | timestamptz | null = не использован |
| `created_at` | timestamptz | |

Индексы: `(user_id, created_at)` — гашение прочих ссылок пользователя и
диагностика; `(expires_at)` — чистка просроченных.

Таблица отдельная, а не колонка-признак в `verification_tokens`: у ссылок разные
полномочия. Верификация подтверждает адрес, восстановление **меняет пароль и
гасит все сессии**. Общая таблица означала бы, что ошибка в одном запросе (забытый
фильтр по типу) превращает ссылку верификации в ссылку смены пароля. Разные
таблицы делают такую ошибку невозможной, а не маловероятной.

**TTL — 60 минут.** Ссылка восстановления сильнее ссылки верификации: кто её
открыл, тот владеет аккаунтом. Письмо живёт в ящике долго, пересылается, попадает
в общие ящики и в резервные копии почтового клиента — 24 часа верификации здесь
были бы слишком широким окном. 15 минут, наоборот, не хватает реальному человеку:
письмо читают на другом устройстве, провайдер задерживает доставку, человек
отвлекается. 60 минут закрывают обычную задержку доставки и при этом оставляют
окно злоупотребления в пределах одного сеанса работы с почтой. Значение —
константа `PASSWORD_RESET_TTL_MS` в `auth.service.ts`; смена TTL не требует
миграции, потому что срок хранится в строке, а не вычисляется при чтении.

Как и у верификации, в БД лежит **только SHA-256** от токена: дамп базы не даёт
возможности сменить пароль чужому аккаунту. Сам токен не пишется ни в логи, ни в
тексты ошибок — ни одного `logger` с токеном в `auth.service.ts` нет.

### 4.4 `rate_versions` и `pricing_rates` (pricing)

`rate_versions`: `id`, `created_by` (FK → users, on delete **set null** — увольнение админа не должно удалять историю цен), `note`, `is_active`, `created_at`. Индексы `(is_active, created_at)`, `(created_at)`.

Активная версия ровно одна — частичным уникальным индексом в миграции (Prisma такое не выражает декларативно):

```sql
CREATE UNIQUE INDEX rate_versions_single_active
  ON rate_versions (is_active) WHERE is_active = true;
```

`pricing_rates`: `id`, `version_id` (FK → rate_versions, **cascade**), `key` varchar(64), `value` `Decimal(14,4)`. Уникальность `(version_id, key)`.

Ключи: `base_rate_amd`, `scope_turnkey`, `scope_finishing`, `scope_rough`, `object_apartment`, `object_house`, `condition_new`, `condition_secondary`, `ceiling_up_to_3m`, `ceiling_from_3m`, `range_min`, `range_max`.

Схема «ключ-значение» вместо колонок выбрана сознательно: добавление нового коэффициента (например, надбавки за санузел — открытый вопрос №2 MVP) не требует миграции, только новую версию с новым ключом. Плата — отсутствие проверки полноты на уровне БД; её берёт на себя `buildRateSet()`, подставляя значения по умолчанию для отсутствующих ключей, и валидация в админке при создании версии.

### 4.5 `quick_estimates` (pricing)

| Поле | Тип | Комментарий |
|---|---|---|
| `id` | uuid | PK |
| `user_id` | uuid? | FK → users, **set null**. null = анонимный расчёт |
| `area_sqm` | decimal(7,2) | |
| `object_type`, `work_scope`, `finish_package`, `condition`, `ceiling_height` | enum | входные параметры |
| `amount_min`, `amount_max`, `amount_base` | int? | **null при `DESIGNER`** |
| `needs_manual` | bool | true при `DESIGNER` |
| `rate_version_id` | uuid | FK → rate_versions, **on delete restrict** |
| `expires_at` | timestamptz | +30 дней |
| `locale` | enum | язык, на котором сделан расчёт (аналитика) |
| `created_at` | timestamptz | |

Индексы: `(user_id, created_at)`, `(created_at)` — воронка по датам, `(rate_version_id)`.

`on delete restrict` на версию ставок: версию, по которой выдавались оценки, удалить нельзя. `on delete set null` на пользователя: удаление аккаунта не должно ломать анонимизированную аналитику.

Суммы `nullable` — прямое отражение требования «при дизайнерском пакете цена не показывается»: несуществующей цены нет и в базе, показать её неоткуда.

### 4.6 `requests` (requests)

| Поле | Тип | Комментарий |
|---|---|---|
| `id` | uuid | PK |
| `number` | serial | **unique**, номер заявки для писем и админки |
| `user_id` | uuid | FK → users, cascade |
| `quick_estimate_id` | uuid? | FK → quick_estimates, **unique**, set null |
| `status` | enum RequestStatus | default `NEW` |
| `address` | varchar(500) | not null — **адрес объекта**, принадлежит заявке |
| `needs_manual` | bool | снапшот маршрутизации |
| `comment` | varchar(2000) | комментарий клиента к заявке; смена статуса его не трогает, комментарий перехода в `status_log.comment` |
| `created_at`, `updated_at` | timestamptz | |
| `archived_at` | timestamptz? | признак архива; null = «активная» (миграция 0007) |
| `archived_by_id` | uuid? | кто заархивировал, FK на users, set null; CHECK: не задан без `archived_at` |

Индексы: `(status, created_at)` для **основного запроса очереди сметчика** (US-5: фильтр по статусу + сортировка по дате); `(user_id, created_at)` для окна антидубля; `(user_id, updated_at)` для списка кабинета, отсортированный по дате последнего изменения; `(archived_at, created_at)` для вкладок очереди «Активные» и «Архив».

**Архив не статус.** Заявка в любом статусе может лежать в архиве; статус, смета, файлы, переписка, решение и журнал при этом не меняются. Клиент архив не видит: в его ответах полей архива нет, кабинет не меняется. Архивация и возврат пишутся сырым SQL, а не `prisma.request.update`: у модели `@updatedAt`, а сдвиг `updated_at` переставил бы строки в кабинете клиента. В `status_log` архив не пишется (его читает клиент), только в `admin_actions` (§4.12). Сотрудник без права `requests.archive.view` архивной заявки не видит совсем: 404 на карточке, статусе, смете и комментарии. Сообщение или решение **владельца** в архивной заявке возвращает её в «Активные» в той же транзакции; сообщение сотрудника архив не снимает.

**Удаление навсегда** (`requests.bulk('DELETE')`): ключи файлов берутся у `files` по `files.storage_key` (не по префиксу: черновик до привязки лежит под `requests/<userId>/...`), затем транзакция `requests`: `SELECT ... FOR UPDATE`, ключи всех смет из `quotes.file_key`, снимок для журнала, `DELETE FROM requests`, каскад убирает `status_log`, `decisions`, `quotes`, `comments`, `comment_files`, `files`. Объекты хранилища стираются **после** коммита всех заявок: сбой хранилища не возвращает заявку, а даёт `filesNotDeleted` в отчёте и строку `event=request_storage_cleanup_failed request=<id> number=<n> failed=<k> keys=<...> error=<текст поставщика>`. Учётная запись, расчёты `quick_estimates`, черновики и другие заявки не затрагиваются; номер не переиспользуется (sequence). Окно гонки «файл привязан между чтением ключей и транзакцией» оставляет объект-сироту без строки лога; чистильщик сирот в бэклоге.

`address` — адрес **объекта**. В первой версии заявка у клиента была одна, и адрес жил в профиле; с несколькими заявками он принадлежит объекту. `users.address` остаётся контактным адресом и из формы заявки больше не берётся — форма лишь подставляет его как значение по умолчанию.

`quick_estimate_id` уникален: один расчёт нельзя приложить к двум заявкам. Nullable — заявка при дизайнерском пакете может не иметь автооценки.

Требование «активная заявка у клиента одна» снято: заказчик разрешил вести несколько
заявок одновременно, и частичный уникальный индекс `requests_one_active_per_user`
удалён миграцией `0002_multiple_requests_and_address`.

Индекс, помимо инварианта, защищал от двойного нажатия, поэтому вместо него введено
окно антидубля: **не более трёх созданных заявок в час на пользователя**. Гонка
по-прежнему исключена — счётчик и вставка идут одной транзакцией под
`pg_advisory_xact_lock` по `user_id`, то есть параллельные отправки проверяют
счётчик по очереди, а не одновременно:

```sql
SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0));
-- SELECT count(*) FROM requests WHERE user_id = $1 AND created_at >= now() - interval '1 hour'
-- >= 3 → 429 REQUEST_LIMIT_REACHED, иначе INSERT
```

### 4.7 `status_log` (requests)

`id`, `request_id` (FK, cascade), `from_status` (nullable: создание заявки), `to_status`, `actor_id` (FK на users, set null), `comment` varchar(2000), `is_manual` bool default false (миграция 0007), `created_at`. Индексы `(request_id, created_at)`, `(actor_id, created_at)`.

Пишется в той же транзакции, что и смена `requests.status`. Запись только вставкой; update и delete запрещены на уровне кода (журнал append-only); уходит только каскадом вместе с заявкой.

`is_manual = true`: переход сделан администратором вне графа (§8.3), то есть обычному сотруднику не разрешён. В ответе API это поле `manual`, рядом `actorName` (ФИО автора, только сотруднику; клиенту `null`).

### 4.8 `decisions` (requests)

`id`, `request_id` (FK, cascade, **unique**: решение единственно), `result` enum, `reason` enum?, `comment` varchar(2000)?, `created_at`. Индекс `(result, created_at)` для отчёта по причинам отказов.

Ограничения `reason` обязателен при `result = REJECTED` и `comment` обязателен при `reason = OTHER` проверяются в сервисе и дублируются CHECK-constraint в миграции:

Решение снимается в одном случае: администратор выводит заявку из `ACCEPTED`/`REJECTED` (§8.3). Строка удаляется в той же транзакции, что смена статуса, её содержимое уходит в `admin_actions.details.decision`, клиент может решить заново. Ручное `ACCEPTED`/`REJECTED` администратора строку не создаёт: решение клиента не подделывается.

```sql
ALTER TABLE decisions ADD CONSTRAINT decisions_reason_required
  CHECK (result <> 'REJECTED' OR reason IS NOT NULL);
ALTER TABLE decisions ADD CONSTRAINT decisions_other_comment_required
  CHECK (reason <> 'OTHER' OR (comment IS NOT NULL AND length(btrim(comment)) > 0));
```

### 4.9 `files` (files)

| Поле | Тип | Комментарий |
|---|---|---|
| `id` | uuid | PK |
| `user_id` | uuid | FK → users, cascade. **Владелец файла**, заполняется всегда |
| `request_id` | uuid? | FK → requests, cascade. null = черновик до создания заявки |
| `kind` | enum FileKind | `BTI` / `DESIGN` |
| `original_name` | varchar(300) | как назвал файл клиент |
| `storage_key` | varchar(500) | **unique**, ключ объекта в R2 |
| `mime` | varchar(150) | |
| `size` | int | байты, подтверждены HEAD-запросом к R2 |
| `uploaded_at` | timestamptz? | null = ссылка выдана, загрузка не подтверждена |
| `created_at` | timestamptz | |

Индексы: `(request_id, kind)` — карточка заявки с разбивкой на два раздела; `(user_id, request_id)` — черновики клиента и проверка владения; `(uploaded_at)` — фоновая чистка неподтверждённых записей старше 24 ч.

`user_id` отсутствует в модели данных MVP §5 и добавлен намеренно: без него нельзя ни авторизовать доступ к файлу, загруженному до создания заявки, ни отличить чужой черновик от своего.

Двухфазность (`created_at` → `uploaded_at`) обязательна: клиент может получить ссылку и не загрузить файл. Пока `uploaded_at IS NULL`, файла для системы не существует.

### 4.10 `quotes` (requests)

`id`, `request_id` (FK, cascade), `author_id` (FK → users, set null), `file_key` varchar(500) **unique**, `total_amount` **int** (драмы), `is_current` bool, `created_at`. Индексы `(request_id, created_at)`, `(author_id)`.

Несколько смет на заявку допускаются намеренно: «Сметчик загрузил смету не в ту заявку → замена файла с записью в журнал» (Edge cases). Старая запись не удаляется, у неё снимается `is_current`; клиенту показывается только текущая.

Владелец таблицы — `requests`, а не `admin`: смета часть агрегата «заявка» (без неё
запрещён переход в `QUOTE_READY`), и клиент обязан видеть её в своём кабинете. Пока
таблицей владел `admin`, смету отдавал только админский `getRequestCard`, а кабинет
клиента при статусе «Смета готова» показывал «Смета ещё не загружена». `admin`
остаётся тем, кто **загружает** смету: кладёт PDF в хранилище и вызывает
`registerQuote`.

### 4.11 `comments` и `comment_files` (requests)

`comments`: `id`, `request_id` (FK → requests, cascade), `author_id` (FK → users, **set null**), `author_role` enum UserRole, `text` varchar(4000), `created_at`. Индексы `(request_id, created_at)` — лента заявки, `(author_id, created_at)`.

`comment_files`: `comment_id` (FK → comments, cascade), `file_id` (FK → files, cascade), PK `(comment_id, file_id)`, индекс `(file_id)`.

Обсуждение принадлежит `requests`, а не отдельному модулю: это часть агрегата «заявка», у неё тот же владелец и те же права доступа. Связи с моделью `RequestFile` в `schema.prisma` намеренно нет — внешний ключ задаётся миграцией, а метаданные вложения `requests` получает вызовом `FilesPublicService.listByRequest()`. Иначе чтение чужой таблицы пролезло бы через Prisma-relation мимо правила «одна таблица — один владелец».

`author_role` дублирует `users.role` намеренно. Роль учётной записи меняется (сметчика перевели, сотрудник уволился и учётку отключили), а лента обязана и через год показывать, кто говорил как клиент, а кто как сметчик. При удалении учётной записи `author_id` обнуляется — остаются роль, текст и дата.

**Лента append-only.** Ни `UPDATE`, ни `DELETE` по `comments` в коде нет, эндпоинтов правки и удаления не существует (проверяется тестом). Переписка о деньгах это документ: если клиент и компания разошлись в понимании, лента должна показывать, кто что сказал. Опечатка исправляется следующим сообщением. Оговорка: каскадное удаление заявки целиком (§4.6) не есть правка ленты, отдельного сообщения удалить по-прежнему нельзя.

Вложения не заводят второго пути загрузки: файл проходит ту же двухфазную схему модуля `files` (§7.1), привязывается к заявке и попадает в общий список её файлов с пометкой `source = DISCUSSION` — искать вложение по ленте клиент не должен.

### 4.12 `admin_actions` (audit)

Журнал действий администратора (миграция 0007): `id`, `actor_id` (FK на users, set null), `actor_role` (снимок), `action` enum `REQUEST_ARCHIVE` / `REQUEST_RESTORE` / `REQUEST_DELETE` / `REQUEST_STATUS_MANUAL` / `CHAT_LEAD_DELETE` и с миграцией 0008 `STAFF_CREATE` / `STAFF_UPDATE` / `STAFF_PASSWORD_RESET` / `STAFF_ROLE_CHANGE` / `STAFF_DELETE`, `target_type` enum `REQUEST` / `CHAT_SESSION` / `STAFF_USER`, `target_id` uuid **без FK** (строка переживает удаление объекта, ради этого журнал и заведён), `target_number`, `operation_id` (одна массовая операция), `operation_size` (размер выбора), `details` jsonb, `created_at`. Индексы `(created_at)`, `(target_type, target_id)`, `(actor_id, created_at)`, `(operation_id)`.

Одна строка на каждую выполненную запись; пропущенные не пишутся. **Контактов клиента здесь нет:** в `details` только статусы, числа, коды и снятое решение клиента (`REQUEST_STATUS_MANUAL.details.decision`). Возврат из архива действием клиента пишется как `REQUEST_RESTORE` с `details.reason = CLIENT_MESSAGE | CLIENT_DECISION` и актором-клиентом. Действия раздела «Сотрудники»: одна строка на действие, `target_type = STAFF_USER`, `target_id` = id сотрудника, `operation_size = 1`; `details` без имени, почты, телефона и пароля: `STAFF_CREATE { role, passwordEmailSent }`, `STAFF_UPDATE { fields }` (только имена полей), `STAFF_PASSWORD_RESET { passwordEmailSent }`, `STAFF_ROLE_CHANGE { from, to }`, `STAFF_DELETE { role }`. Правка без изменений и роль «та же» строку не пишут. Просмотра в интерфейсе нет, чтение SQL-запросом (docs/OPERATIONS.md).

---

## 5. Контракты API

Базовый префикс — `/api/v1`. Все ответы — JSON. Даты — ISO 8601 UTC. Суммы — целые числа драмов; форматирование (`4 800 000 ֏`) — задача фронта.

Легенда доступа: **public** — без токена; **client** — любой вошедший; **verified** — плюс подтверждённый e-mail; **staff** — `ESTIMATOR`, `ADMIN` или `SUPER_ADMIN`; **admin** — `ADMIN` и `SUPER_ADMIN`; **super** — только `SUPER_ADMIN` (ставки и раздел «Сотрудники»). Точнее доступ задают права (§6.3, таблица §5.6). Пока пароль временный, любой непубличный эндпоинт, кроме `GET /auth/me` и `POST /auth/change-password`, отвечает `403 PASSWORD_CHANGE_REQUIRED`.

### 5.1 auth

```ts
// POST /auth/register — public
interface RegisterDto {
  fullName: string;      // 2..200
  email: string;
  phone: string;         // +374XXXXXXXX
  address: string;       // 5..500
  password: string;      // ≥8, минимум одна буква и одна цифра
  locale: 'RU' | 'HY' | 'EN';
  quickEstimateIds?: string[]; // анонимные расчёты, привязываются к аккаунту
}
// emailVerificationSent=false — аккаунт создан, но почтовый канал письмо не принял:
// регистрация успешна, ответ об этом не врёт, фронт показывает честный текст.
interface RegisterResponse { userId: string; emailVerificationSent: boolean }
// 201 · 409 EMAIL_ALREADY_REGISTERED · 422 VALIDATION_FAILED · 429 RATE_LIMITED
```

```ts
// POST /auth/verify — public
interface VerifyDto { token: string }
interface VerifyResponse { verified: true }
// 200 · 400 TOKEN_INVALID · 409 TOKEN_ALREADY_USED · 410 TOKEN_EXPIRED
```

```ts
// POST /auth/resend-verification — client
interface ResendResponse { sent: true; nextAllowedAt: string }
// 202 · 409 ALREADY_VERIFIED · 429 RESEND_TOO_SOON (Retry-After в секундах)
// · 502 EMAIL_DELIVERY_FAILED — канал отказался принять письмо (успехом не прикрываемся)
```

```ts
// POST /auth/forgot-password — public
interface ForgotPasswordDto { email: string }
interface ForgotPasswordResponse { accepted: true }
// 202 всегда — и для существующего адреса, и для любого другого:
// статус, тело и время ответа не зависят от наличия аккаунта (см. §6.5).
// 422 VALIDATION_FAILED (адрес не похож на e-mail) · 429 RATE_LIMITED
```

```ts
// POST /auth/reset-password — public
interface ResetPasswordDto {
  token: string;
  password: string;      // те же правила, что при регистрации
}
interface ResetPasswordResponse { reset: true }
// 200 · 400 TOKEN_INVALID · 409 TOKEN_ALREADY_USED · 410 TOKEN_EXPIRED
// · 422 VALIDATION_FAILED · 429 RATE_LIMITED
```

```ts
// POST /auth/login — public
interface LoginDto { email: string; password: string }
interface LoginResponse {
  accessToken: string;   // 15 минут
  user: { id: string; fullName: string; email: string; role: UserRole;
          locale: Locale; emailVerified: boolean; permissions: Permission[];
          mustChangePassword: boolean };  // true: пароль временный, сайт ведёт на смену
}                        // refresh — в httpOnly cookie, не в теле
// 200 · 401 INVALID_CREDENTIALS (и для удалённого) · 429 RATE_LIMITED
// · 403 TEMP_PASSWORD_EXPIRED: пароль верен, временный, срок вышел; токенов и cookie нет.
//   Срок проверяется после сверки пароля: до неё ответ выдавал бы существование аккаунта.
```

```ts
// POST /auth/change-password — client (любой вошедший, в том числе с временным паролем)
interface ChangePasswordDto {
  currentPassword: string;  // 1..200, обязателен и при обязательной смене
  newPassword: string;      // правила регистрации, до 200
}
// 200 LoginResponse + новая cookie refresh в НОВОЙ цепочке: человек остаётся внутри.
// Хеш, must_change_password = false, срок и исход письма сброшены, все refresh-токены
// отозваны, неиспользованные ссылки восстановления погашены, всё одной транзакцией.
// 403 TEMP_PASSWORD_EXPIRED · 422 VALIDATION_FAILED · 422 CURRENT_PASSWORD_WRONG
// · 422 PASSWORD_SAME_AS_CURRENT · 429 RATE_LIMITED (5 в минуту)
```

```ts
// POST /auth/refresh — cookie
interface RefreshResponse { accessToken: string }
// 200 · 401 REFRESH_INVALID (при повторном использовании отзывается вся цепочка;
// удалённый сотрудник и истёкший временный пароль). Новый токен несёт роль из базы.

// POST /auth/logout — client · 204

// GET /auth/me — client, доступен и при временном пароле
interface MeResponse { id: string; fullName: string; email: string; phone: string;
  address: string; role: UserRole; locale: Locale; emailVerified: boolean;
  permissions: Permission[];          // по роли из токена
  mustChangePassword: boolean; tempPasswordExpiresAt: string | null }
```

### 5.2 pricing

```ts
// GET /pricing/rates — public, кэш 60 с
interface RatesResponse {
  versionId: string;
  baseRateAmd: number;                          // 60000
  workScope: Record<WorkScope, number>;
  objectType: Record<ObjectType, number>;
  condition: Record<PropertyCondition, number>;
  ceilingHeight: Record<CeilingHeight, number>;
  rangeMin: number; rangeMax: number;
  validityDays: 30;
}
// 200
```

```ts
// POST /pricing/estimate — public. Сохраняет расчёт для аналитики (US-1).
interface EstimateDto {
  areaSqm: number; objectType: ObjectType; workScope: WorkScope;
  finishPackage: FinishPackage; condition: PropertyCondition;
  ceilingHeight: CeilingHeight; locale: Locale;
}
type EstimateResponse =
  | { id: string; needsManualReview: false; rateVersionId: string;
      amountBase: number; amountMin: number; amountMax: number;
      currency: 'AMD'; expiresAt: string }
  | { id: string; needsManualReview: true; rateVersionId: string;
      reason: 'DESIGNER_PACKAGE'; expiresAt: string };
// 201 · 422 AREA_OUT_OF_RANGE · 429 RATE_LIMITED
```

Эндпоинт не является источником цены для UI — цену UI считает локально. Он нужен, чтобы расчёт попал в БД для воронки и чтобы его можно было приложить к заявке.

### 5.3 requests

```ts
// POST /requests — verified
interface CreateRequestDto {
  address: string;            // адрес ОБЪЕКТА, 5..500, обязателен
  quickEstimateId?: string;   // если расчёт был
  comment?: string;           // ≤2000
  fileIds?: string[];         // подтверждённые файлы, ≤10
}
interface RequestResponse {
  id: string; number: number; status: RequestStatus; address: string;
  needsManual: boolean;
  comment: string | null; createdAt: string; updatedAt: string;
  estimate: QuickEstimateView | null;
  files: FileMeta[];
  quote: { id: string; totalAmount: number; createdAt: string } | null;
  decision: { result: DecisionResult; reason: RejectionReason | null;
              comment: string | null; createdAt: string } | null;
}
/**
 * Параметры расчёта лежат ПЛОСКО, признак ручного рассмотрения —
 * `needsManualReview`, как в pricing-core и в ответе POST /pricing/estimate.
 */
interface QuickEstimateView {
  id: string; rateVersionId: string; needsManualReview: boolean;
  areaSqm: number; objectType: ObjectType; workScope: WorkScope;
  finishPackage: FinishPackage; condition: PropertyCondition;
  ceilingHeight: CeilingHeight;
  amountBase: number | null;    // null при DESIGNER — сумм не существует
  amountMin: number | null; amountMax: number | null;
  createdAt: string; expiresAt: string;
}
// 201 · 403 EMAIL_NOT_VERIFIED · 410 ESTIMATE_EXPIRED
// 422 VALIDATION_FAILED · 429 REQUEST_LIMIT_REACHED (>3 заявок в час)
```

```ts
// GET /requests/me — client → RequestResponse[]  (200)
//   Порядок: сначала требующие внимания клиента (QUOTE_READY, NEEDS_INFO),
//   дальше по updatedAt по убыванию. Строка списка несёт номер, адрес,
//   статус, даты и estimate (площадь, объём работ, пакет).
// GET /requests/:id — client (только своя) / staff
//   → RequestResponse + statusLog[]  (смета и журнал видны владельцу заявки)
//   200 · 403 FORBIDDEN · 404 NOT_FOUND
// GET /requests/:id/quote/download-url — client (владелец) / staff
//   → { url, expiresAt }, TTL 15 минут
//   200 · 403 FORBIDDEN · 404 NOT_FOUND
```

```ts
// POST /requests/:id/comments — verified; клиент-владелец / staff
interface CreateCommentDto {
  text: string;          // ≤4000; может быть пустым, если есть fileIds
  fileIds?: string[];    // подтверждённые файлы автора, ≤10
}
interface CommentView {
  id: string;
  author: { id: string | null; name: string | null; role: UserRole }; // роль — снимок
  text: string;
  createdAt: string;
  files: FileMeta[];
}
// 201 · 403 FORBIDDEN (чужая заявка) · 409 DISCUSSION_CLOSED (заявка отклонена)
// 422 VALIDATION_FAILED (пусто либо длиннее 4000)
//
// Правки и удаления нет: PATCH и DELETE по сообщению не существуют.
// Лента приходит в карточке заявки: GET /requests/:id → comments[],
// туда же попадают файлы сообщений — в files[] с source = 'DISCUSSION'.
```

```ts
// POST /requests/:id/decision — verified, только владелец
interface DecisionDto {
  result: 'ACCEPTED' | 'REJECTED';
  reason?: RejectionReason;   // обязателен при REJECTED
  comment?: string;           // обязателен при reason = OTHER
}
// 201 → RequestResponse
// 403 FORBIDDEN · 409 DECISION_ALREADY_MADE
// 409 INVALID_STATUS_TRANSITION (статус ≠ QUOTE_READY) · 422 VALIDATION_FAILED
```

### 5.4 files

```ts
// POST /files/upload-url — verified
interface UploadUrlDto {
  requestId?: string;    // если заявка ещё не создана — черновик текущего пользователя
  kind: 'BTI' | 'DESIGN';
  originalName: string;
  mime: string;          // application/pdf | image/jpeg | image/png | image/vnd.dwg
  size: number;          // ≤ 26_214_400 (25 МБ)
}
interface UploadUrlResponse {
  fileId: string; uploadUrl: string; expiresAt: string;
  requiredHeaders: Record<string, string>;  // Content-Type, Content-Length
}
// 201 · 403 FORBIDDEN · 409 FILE_LIMIT_REACHED (>10)
// 415 UNSUPPORTED_MEDIA_TYPE · 413 FILE_TOO_LARGE
```

```ts
// POST /files/:id/confirm — verified, только владелец
interface ConfirmResponse { id: string; uploadedAt: string; size: number }
// 200 · 404 NOT_FOUND · 409 UPLOAD_NOT_FOUND (объекта нет в R2)
// 413 FILE_TOO_LARGE (фактический размер больше заявленного)

// DELETE /files/:id — verified, владелец, только до отправки заявки · 204

// GET /files/:id/download-url — client (владелец) | staff
interface DownloadUrlResponse { url: string; expiresAt: string }  // TTL 15 минут
// 200 · 403 FORBIDDEN · 404 NOT_FOUND
```

### 5.5 admin

Права каждого эндпоинта и полный контракт архива, удаления и предпросмотра:
`docs/requirements/2026-12-admin-archive-delete-plan.md` §3. Ниже основное.

```ts
// GET /admin/requests: admin.access + requests.read_all
interface AdminRequestsQuery {
  status?: RequestStatus; phone?: string;   // поиск дублей
  archived?: 'true' | 'false';              // вкладка; нет параметра = 'false'. 'true' без requests.archive.view: 403
  page?: number; pageSize?: number;         // default 1 / 20
  sort?: 'createdAt:asc' | 'createdAt:desc'; // при равной дате вторичный ключ number в ту же сторону
}
interface AdminRequestsResponse {
  items: Array<{
    id: string; number: number; status: RequestStatus; needsManual: boolean;
    createdAt: string;
    client: { id: string; fullName: string; email: string; phone: string; address: string };
    estimateSummary: { amountMin: number; amountMax: number } | null;
    filesCount: number;
    duplicatePhoneCount: number;            // >1 → склейка карточек
    archivedAt: string | null;
    archivedBy: { id: string; fullName: string } | null;
  }>;
  total: number; page: number; pageSize: number;
  counts: { active: number; archive: number | null }; // вкладки целиком; archive = null без права видеть архив
}
// 200 · 403 FORBIDDEN
```

```ts
// GET /admin/requests/:id: RequestResponse + client + statusLog[] (actorName, manual) + archivedAt + archivedBy
// 404: заявки нет или она архивная, а у пользователя нет requests.archive.view

// PATCH /admin/requests/:id/status: requests.status.change; «любой статус» при requests.status.change_any (§8.3)
interface ChangeStatusDto { to: RequestStatus; comment?: string }
// 200 → RequestResponse
// 404 NOT_FOUND; 403 FORBIDDEN (сметчик ставит ACCEPTED/REJECTED)
// 409 INVALID_STATUS_TRANSITION (вне графа у сметчика; to = текущий; статус сменился параллельно)
// 409 QUOTE_REQUIRED (QUOTE_READY без сметы, и у админа)
// 422 COMMENT_REQUIRED (NEEDS_INFO; у админа ещё ACCEPTED/REJECTED и выход из них)

// POST /admin/requests/:id/quote — staff, multipart/form-data
// поля: file (PDF, ≤25 МБ), totalAmount (int, драмы)
interface QuoteResponse { id: string; totalAmount: number; createdAt: string; isCurrent: boolean }
// 201 · 409 INVALID_STATUS_TRANSITION · 415 UNSUPPORTED_MEDIA_TYPE
```

```ts
// GET /admin/pricing/rates/versions — super
interface RateVersionsResponse {
  items: Array<{ id: string; isActive: boolean; note: string | null;
                 createdAt: string; createdBy: { id: string; fullName: string } | null;
                 rates: Record<string, number> }>;
}

// PUT /admin/pricing/rates — super → создаёт НОВУЮ версию, старую не трогает
interface UpdateRatesDto { rates: Record<string, number>; note?: string }
interface UpdateRatesResponse { versionId: string; createdAt: string }
// 201 · 403 FORBIDDEN · 422 VALIDATION_FAILED (неизвестный ключ или value ≤ 0)

// GET /admin/users — admin → список пользователей с ролями (пагинация); удалённые
// сотрудники обезличены и помечены deleted: true, role может быть SUPER_ADMIN
```

```ts
// POST /admin/requests/bulk/{archive|restore|delete}: requests.archive / .restore / .delete
// POST /admin/requests/bulk/preview: requests.archive.view, ничего не меняет
type RequestsBulkBody =
  | { ids: string[] }                                   // 1-100 UUID без повторов
  | { filter: { archived: boolean; status?: RequestStatus; phone?: string };
      expectedTotal: number };                          // у preview без expectedTotal
// 200: BulkReport { action, done, skipped, failed, items: [{ id, number, result, code, filesNotDeleted }] }
// 422 VALIDATION_FAILED (details: selection/ids/filter.*/expectedTotal с кодами)
// 422 SELECTION_TOO_LARGE (больше 500 по фильтру; details с value); 409 SELECTION_CHANGED (число не равно expectedTotal)
// Каждая заявка в своей транзакции; повтор безопасен: сделанное даёт SKIPPED.
// Права проверяет guard до разбора тела: без права 403 при любом теле.
```

**Раздел «Сотрудники»** (super; контроллер в `auth/staff/`, полный контракт:
`docs/requirements/2026-12-admin-users-plan.md` §3.3):

```ts
// GET    /admin/staff                         staff.read        200 { items, assignableRoles, tempPasswordTtlHours }
// GET    /admin/staff/:id                     staff.read        200 { staff, assignableRoles, tempPasswordTtlHours }
// POST   /admin/staff                         staff.create      201 { staff, passwordEmailSent }   10 в минуту
// PATCH  /admin/staff/:id                     staff.update      200 { staff }          имя, почта, телефон
// PATCH  /admin/staff/:id/role                staff.role.change 200 { staff, changed }
// POST   /admin/staff/:id/temporary-password  staff.password.reset 200 { staff, passwordEmailSent }  10 в минуту
// DELETE /admin/staff/:id                     staff.delete      204                    мягкое удаление (§4.1)
interface StaffMember {
  id: string; fullName: string; email: string; phone: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'ESTIMATOR';
  mustChangePassword: boolean; tempPasswordExpiresAt: string | null;
  tempPasswordExpired: boolean;                 // по часам сервера
  passwordState: 'ACTIVE' | 'PENDING' | 'EXPIRED';
  passwordEmailSent: boolean | null;            // колонка temp_password_email_sent
  createdAt: string; createdBy: { id: string; fullName: string } | null;
  isSelf: boolean;
  can: { edit; editEmail; resetPassword; changeRole; delete: boolean };
}
```

Временный пароль генерирует сервер (14 знаков без `0 O 1 l I`, `crypto.randomInt`),
хранит только bcrypt-хеш и отправляет **одним письмом самому сотруднику**
(`STAFF_INVITE`, `STAFF_TEMP_PASSWORD`). Ни один ответ API, лог, строка журнала
и Telegram пароля не содержат; тело этих писем не логирует ни один канал. Отказ
почты не откатывает действие: `201`/`200` с `passwordEmailSent: false`, исход
хранится в колонке до следующего письма. Порядок проверок: право (403), тело
(422), цель (404: нет, клиент, удалён), над собой (403 `SELF_ACTION_FORBIDDEN`:
удалить, роль, новый пароль, почта), чужой владелец (403 `SUPER_ADMIN_PROTECTED`),
роль не из `ASSIGNABLE_STAFF_ROLES` (422 `ROLE_NOT_ASSIGNABLE`), занятость (409
`EMAIL_ALREADY_REGISTERED`, `PHONE_ALREADY_USED`). Через API нельзя уменьшить
число `SUPER_ADMIN` и нельзя назначить `SUPER_ADMIN`.

### 5.6 Полный список реализованных эндпоинтов

Базовый префикс — `/api/v1`. Таблица отражает фактическую реализацию: фронту
следует ориентироваться на неё.

| Метод и путь | Доступ | Назначение |
|---|---|---|
| `POST /auth/register` | public | Регистрация + письмо верификации |
| `POST /auth/verify` | public | Подтверждение e-mail по токену |
| `POST /auth/resend-verification` | client | Повторное письмо, не чаще 1/60 с |
| `POST /auth/forgot-password` | public | Письмо со ссылкой восстановления; ответ не зависит от наличия аккаунта |
| `POST /auth/reset-password` | public | Новый пароль по токену, отзыв всех сессий |
| `POST /auth/login` | public | access в теле, refresh в cookie |
| `POST /auth/refresh` | cookie | Ротация пары токенов |
| `POST /auth/logout` | public | Отзыв цепочки refresh, очистка cookie |
| `GET /auth/me` | client | Профиль текущего пользователя, `permissions` по роли из токена, `mustChangePassword` |
| `POST /auth/change-password` | client | Смена своего пароля, новая пара токенов; доступен при временном пароле |
| `GET /pricing/rates` | public | Активная версия ставок |
| `POST /pricing/estimate` | public | Расчёт + сохранение для аналитики |
| `POST /requests` | verified | Создать заявку |
| `GET /requests/me` | client | Свои заявки |
| `GET /requests/:id` | client (своя) / staff | Заявка целиком: смета и журнал статусов |
| `GET /requests/:id/quote/download-url` | client (владелец) / staff | Ссылка на свою смету, 15 мин |
| `POST /requests/:id/comments` | verified (владелец) / staff | Сообщение в обсуждении заявки |
| `POST /requests/:id/decision` | verified (владелец) | Принять / отклонить смету |
| `POST /files/upload-url` | verified | Подписанная ссылка на загрузку |
| `POST /files/:id/confirm` | verified (владелец) | Подтверждение загрузки (HEAD в R2) |
| `GET /files/drafts` | client | Свои черновики до создания заявки |
| `GET /files/:id/download-url` | client (свой) / staff | Ссылка на скачивание, 15 мин |
| `DELETE /files/:id` | verified (владелец) | Удалить черновик до отправки |
| `GET /admin/requests` | `requests.read_all` | Очередь: вкладка, статус, телефон, страницы, сортировка |
| `GET /admin/requests/:id` | `requests.read_all` | Карточка: заявка, клиент, файлы, смета, журнал, архив |
| `PATCH /admin/requests/:id/status` | `requests.status.change` | Смена статуса (любой при `requests.status.change_any`) |
| `POST /admin/requests/:id/quote` | `quotes.upload` | Загрузка PDF-сметы (multipart) |
| `GET /admin/requests/:id/quote/download-url` | `quotes.download` | Ссылка на смету |
| `POST /admin/requests/bulk/archive` | `requests.archive` | В архив |
| `POST /admin/requests/bulk/restore` | `requests.restore` | Вернуть из архива |
| `POST /admin/requests/bulk/delete` | `requests.delete` | Удалить навсегда |
| `POST /admin/requests/bulk/preview` | `requests.archive.view` | Состав выбора для диалога |
| `GET /admin/pricing/rates/versions` | `pricing.rates.read` | История версий ставок |
| `PUT /admin/pricing/rates` | `pricing.rates.write` | Новая версия ставок |
| `GET /admin/users` | `users.read` | Список пользователей |
| `GET /admin/staff`, `GET /admin/staff/:id` | `staff.read` | Сотрудники: список и карточка |
| `POST /admin/staff` | `staff.create` | Создать сотрудника, письмо с временным паролем |
| `PATCH /admin/staff/:id` | `staff.update` | Имя, почта, телефон |
| `PATCH /admin/staff/:id/role` | `staff.role.change` | Смена роли |
| `POST /admin/staff/:id/temporary-password` | `staff.password.reset` | Новый временный пароль письмом |
| `DELETE /admin/staff/:id` | `staff.delete` | Мягкое удаление |
| `GET /admin/chat/sessions`, `GET /admin/chat/sessions/:id` | `chat.leads.read` | Лиды чата (docs/CHAT.md §5.2) |
| `POST /admin/chat/sessions/:id/handled` | `chat.leads.handle` | Отметка «обработан» |
| `POST /admin/chat/sessions/bulk/delete`, `.../bulk/preview` | `chat.leads.delete` | Удаление лидов и его предпросмотр |

Все `/admin/*` дополнительно требуют `admin.access`. Какой роли какие права: §6.3.

---

## 6. Аутентификация и авторизация

### 6.1 Токены

| Токен | Формат | TTL | Где хранится |
|---|---|---|---|
| access | JWT HS256, payload `{ sub, role, emailVerified, jti, iat, exp }` | **15 минут** | Память SPA (переменная в TanStack Query / React-контексте). **не** в `localStorage` |
| refresh | Непрозрачная случайная строка 32 байта (base64url) | **30 дней** | httpOnly + Secure + SameSite=Strict cookie, path `/api/v1/auth` |

Access — в памяти: XSS не вытащит его из `localStorage`, при перезагрузке страницы SPA молча делает `/auth/refresh`. Refresh — непрозрачный, а не JWT: его нужно уметь отзывать, а отзывать JWT без хранилища нельзя. В БД лежит SHA-256 хеш.

**Сотрудник сверяется с базой на каждом запросе** (план админов Р-5). Если у роли токена есть права, `JwtAuthGuard` одним чтением по ключу (`AuthPublicService.getSessionState`: роль, `deleted_at`, `must_change_password`) проверяет: строки нет или удалён: `401 INVALID_CREDENTIALS`; права роли токена не входят в права роли из базы (понижение): `401`; лог `warn event=staff_session_rejected user=<id> reason=deleted|role_changed`. Повышение сессию не рвёт: старый токен доживает со старыми правами, так владелец не теряет сессию при назначении `SUPER_ADMIN`. Клиент (пустой набор прав) в базу не ходит, для него всё как раньше. Кеша нет намеренно: он вернул бы окно в 15 минут, которое проверка закрывает. Признак временного пароля тоже берётся отсюда, а не из токена: перегенерация и смена пароля действуют сразу. На публичном эндпоинте отвергнутый токен ведёт себя как невалидный: запрос идёт анонимно.

`emailVerified` в payload — справочное поле для UI. **`EmailVerifiedGuard` читает статус из БД** через `AuthPublicService.isEmailVerified()`: иначе после подтверждения адреса клиенту пришлось бы ждать до 15 минут, пока протухнет старый access-токен. Цена — один запрос к `users` на защищённый эндпоинт; корректность здесь важнее.

### 6.2 Ротация refresh

При каждом `/auth/refresh` старый токен помечается `revoked_at`, выдаётся новый в том же `family_id`. Если приходит уже отозванный токен — это признак кражи: **отзывается вся цепочка** (`UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = ?`), пользователь разлогинивается везде, событие пишется в лог с уровнем `warn`.

### 6.3 Guard-ы

```ts
// глобально, по порядку: AppThrottlerGuard, JwtAuthGuard, PasswordChangeGuard, PermissionsGuard
@Public()                                      // без токена
@RequirePermissions('admin.access')            // на классе: вход в админку
@RequirePermissions('requests.delete')         // на методе: конкретное действие; класс и метод объединяются
@UseGuards(EmailVerifiedGuard)                 // 403 EMAIL_NOT_VERIFIED
```

`JwtAuthGuard` включён глобально; публичные эндпоинты помечаются декоратором `@Public()`. Дефолт — «закрыто»: забытый декоратор делает эндпоинт недоступным, а не открытым.

`PasswordChangeGuard` (`common/guards/password-change.guard.ts`): у пользователя `mustChangePassword` (читается из базы, §6.1), эндпоинт не публичный и на обработчике нет `@AllowWithPendingPasswordChange()`: `403 PASSWORD_CHANGE_REQUIRED`. Декоратор стоит ровно на `GET /auth/me` и `POST /auth/change-password` (тест `staff-session.test.ts` строит список маршрутов из приложения и проверяет оба утверждения). На публичных эндпоинтах пользователь с флагом снимается с запроса: расчёт, виджет чата, вход работают как у посетителя. Механизм отдельный от прав: пустой набор прав не закрыл бы эндпоинты без `@RequirePermissions`.

`RequestOwnerGuard` спрашивает `RequestsPublicService.isOwnedBy()` — единственный способ проверить владение, границы модулей не нарушаются.

**Права, а не роли.** Код спрашивает «есть ли у актора право X», а не «он ADMIN?». Перечень прав и таблица «роль, права» живут в одном файле `apps/api/src/common/auth/permissions.ts` (`PERMISSIONS`, `DEFAULT_ROLE_PERMISSIONS`, DI-токен `ROLE_PERMISSIONS` в глобальном `PermissionsModule`). Прав 24. `SUPER_ADMIN` (владелец) получает ссылку на весь перечень: новое право у владельца появляется само. `ADMIN` (созданные владельцем администраторы) получает весь перечень минус `SUPER_ADMIN_ONLY` (ставки `pricing.rates.read`, `pricing.rates.write` и шесть прав раздела «Сотрудники» `staff.read`, `staff.create`, `staff.update`, `staff.password.reset`, `staff.role.change`, `staff.delete`), итого 16; тест закрепляет точный список, поэтому новое право делает его красным, пока не решено, у кого оно. `CLIENT` прав не имеет, доступ к своему держится на владении заявкой. `ESTIMATOR` (9): `admin.access`, `requests.read_all`, `requests.status.change`, `requests.comment`, `quotes.upload`, `quotes.download`, `chat.leads.read`, `chat.leads.handle`, `files.download_any`; архив, удаление, «любой статус» и пользователи у `ADMIN` и `SUPER_ADMIN`, ставки и сотрудники только у `SUPER_ADMIN`. Роли, которые владелец назначает в разделе, задаёт `ASSIGNABLE_STAFF_ROLES` (`auth/staff/staff-roles.ts`, сейчас `['ADMIN']`); `SUPER_ADMIN` назначается только SQL (`docs/OPERATIONS.md`).

`JwtAuthGuard` вычисляет права по роли из access-токена на каждый запрос и кладёт их в `request.user.permissions`; в токен они не пишутся, поэтому правка таблицы не требует перевыпуска токенов, а смена роли пользователя вступает со следующим обновлением токена. Неизвестная роль получает пустой набор. `PermissionsGuard` проверяет `@RequirePermissions` (нет права: `403 FORBIDDEN`), сервисы проверяют права актора (`Actor = { id, role, permissions }`): чтение чужой заявки `requests.read_all`, комментарий в чужой `requests.comment`, смета `quotes.download`, файл `files.download_any`, режим смены статуса (§8.3), видимость архива `requests.archive.view`. `GET /auth/me` и `POST /auth/login` отдают `permissions`, сайт прячет кнопки по праву; скрытая кнопка не защита, сервер проверяет всегда.

Новая роль (оценщик, account manager) добавляется строкой таблицы и значением `UserRole`, без правок контроллеров и сервисов (это проверяет тест с фиктивной ролью `TEST_ROLE`, `apps/api/test/permissions.test.ts`). Там же матрица «аноним, CLIENT, ESTIMATOR, ADMIN, SUPER_ADMIN против каждого эндпоинта `/admin/*`», снятая до перехода на права; она же проверяет, что ADMIN равен владельцу везде, кроме девяти эндпоинтов ставок и сотрудников, и что каждый маршрут `/admin` есть в матрице и закрыт `admin.access`.

### 6.4 Поток верификации e-mail

1. `POST /auth/register` → создаётся `users` с `email_verified_at = null`, генерируется токен `randomBytes(32).toString('base64url')`, в БД сохраняется его SHA-256 с `expires_at = now() + 24h`.
2. `notifications.send({ type: 'EMAIL_VERIFICATION', link: `${APP_URL}/verify?token=…` })` через Resend.
3. `POST /auth/verify` → хеширует токен, ищет запись. Проверки по порядку: не найдено → `400 TOKEN_INVALID`; `used_at != null` → `409 TOKEN_ALREADY_USED`; `expires_at < now()` → `410 TOKEN_EXPIRED`. Успех: в одной транзакции `used_at = now()`, `users.email_verified_at = now()`, **все остальные активные токены пользователя гасятся**.
4. До верификации пользователь входит в кабинет, но `EmailVerifiedGuard` блокирует `POST /requests` и загрузку файлов (US-2).

**Антиспам повторной отправки.** `POST /auth/resend-verification`: если `max(created_at)` токенов пользователя моложе 60 секунд → `429 RESEND_TOO_SOON` с `Retry-After` и `nextAllowedAt` в теле. Окно считается по БД, а не по памяти процесса, — на Railway может работать несколько инстансов. Дополнительно суточный лимит 10 писем на адрес (защита от использования как почтового ретранслятора). Ответ на `resend` не зависит от того, существует ли адрес, — чтобы эндпоинт не работал как перечислитель пользователей.

Пароли — bcrypt, cost 12 (требование MVP: ≥10). Ответ `/auth/login` одинаков для «нет такого e-mail» и «неверный пароль»: `401 INVALID_CREDENTIALS`.

### 6.5 Поток восстановления пароля

1. `POST /auth/forgot-password` → адрес приводится к нижнему регистру, ищется в
   `users`. Если пользователь найден и не удалён — генерируется токен
   `randomBytes(32).toString('base64url')`, в `password_reset_tokens` пишется его
   SHA-256 с `expires_at = now() + 60 мин`. Ответ — **всегда** `202 { accepted: true }`.
2. `notifications.send({ type: 'PASSWORD_RESET', link: `${APP_URL}/reset?token=…` })`.
3. `POST /auth/reset-password` → хеширует токен, ищет запись. Проверки в том же
   порядке, что у верификации: не найдено → `400 TOKEN_INVALID`; `used_at != null`
   → `409 TOKEN_ALREADY_USED`; `expires_at < now()` → `410 TOKEN_EXPIRED`. Успех: в
   одной транзакции `users.password_hash` = новый bcrypt-хеш, признак временного
   пароля, его срок и исход письма снимаются (пароль выбрал сам человек), `used_at = now()`,
   **все прочие неиспользованные ссылки восстановления этого пользователя гасятся**,
   **все активные refresh-токены пользователя отзываются**.
4. Клиент отправляет человека на вход: входит он уже новым паролем, а сессии,
   открытые старым, мертвы.

**Почему сессии гасятся.** Смену пароля запрашивает либо хозяин аккаунта, либо
тот, кто аккаунт уже увёл. В обоих случаях правильный исход один: живым остаётся
только тот, кто знает новый пароль. Оставить чужую сессию в живых — значит
сделать восстановление пароля бесполезным именно в том случае, для которого оно
и нужно. Реализация — `revokeAllUserRefreshTokens` в той же транзакции, что и
смена хеша: пароль не может оказаться новым при живых старых сессиях.

**Отсутствие перечисления аккаунтов.** Статус (`202`) и тело (`{ accepted: true }`)
одинаковы для любого адреса. Отдельно закрыта утечка по времени: дорогая
асимметричная часть — обращение к почтовому провайдеру — **вынесена за пределы
ответа**. Сервис выпускает токен, запускает отправку без `await` и отвечает сразу;
исход доставки уходит в лог, а не в ответ. Поэтому ответ для существующего и
несуществующего адреса отличается одной вставкой в БД (единицы миллисекунд,
ниже сетевого шума), а не секундами ожидания SMTP. Сообщить «письмо не ушло», как
это делает `resend-verification`, здесь нельзя: такой ответ сам был бы признаком
существования аккаунта.

**Частота.** `forgot-password` — 5 запросов в минуту на источник (строже, чем
`login`: каждый запрос отправляет письмо), `reset-password` — 10. Отдельного
бизнес-троттлинга по пользователю, как у `resend-verification`, здесь нет
намеренно: он требовал бы ветвления по существованию аккаунта, то есть вернул бы
ровно ту утечку, которую закрывает `202` на любой адрес.

---

## 7. Работа с файлами

### 7.1 Поток загрузки

```
Клиент                        API                          R2
  │  POST /files/upload-url    │                             │
  │  {kind, name, mime, size}  │                             │
  ├───────────────────────────►│ валидация mime/size/лимита  │
  │                            │ INSERT files (uploaded_at=∅)│
  │                            │ presign PUT, TTL 15 мин ────►│
  │◄───────────────────────────┤ {fileId, uploadUrl}         │
  │                            │                             │
  │  PUT uploadUrl (тело файла, минуя API) ──────────────────►│
  │◄─────────────────────────────────────────────── 200 ─────┤
  │  POST /files/:id/confirm   │                             │
  ├───────────────────────────►│ HEAD объекта ──────────────►│
  │                            │◄─ size, content-type ───────┤
  │                            │ сверка, UPDATE uploaded_at  │
  │◄───────────────────────────┤ 200                         │
```

Почему так: файлы до 25 МБ × 10 штук не должны занимать память и трафик API-инстанса на Railway. API остаётся плоскостью управления.

Ключ объекта строится сервером, клиент на него не влияет:

```
requests/{requestId}/{kind}/{fileId}.{ext}     // файлы клиента
quotes/{requestId}/{quoteId}.pdf               // сметы
```

`fileId` — uuid, имя клиента хранится отдельно в `original_name` и никогда не попадает в ключ: путь обхода каталога и коллизии имён исключены конструктивно.

### 7.2 Валидация

| Проверка | Где | Ошибка |
|---|---|---|
| MIME в белом списке (`application/pdf`, `image/jpeg`, `image/png`, `image/vnd.dwg`, `application/acad`) | до выдачи ссылки | `415 UNSUPPORTED_MEDIA_TYPE` |
| Расширение соответствует MIME | до выдачи ссылки | `415` |
| `size ≤ 25 МБ` | до выдачи ссылки | `413 FILE_TOO_LARGE` |
| Не больше 10 подтверждённых файлов на заявку | до выдачи ссылки | `409 FILE_LIMIT_REACHED` |
| Фактический размер и Content-Type объекта в R2 | на `confirm` (HEAD) | `413` / `415`, объект удаляется |

Подписанная ссылка выпускается с зафиксированными `Content-Type` и `Content-Length` — подменить тип или залить 500 МБ по ссылке на 25 МБ нельзя. Проверка на `confirm` — потому что presign не даёт полной гарантии по всем S3-совместимым реализациям.

Тексты ошибок для UI — по MVP US-3 («Формат не поддерживается…», «Файл больше 25 МБ…»), не «upload failed».

### 7.3 Изоляция чтения

Bucket приватный: публичного URL у объекта нет вообще, только подписанный, TTL 15 минут (US-3).

`GET /files/:id/download-url` перед подписью выполняет: файл существует → `request_id` файла → `RequestsPublicService.isOwnedBy(requestId, userId)`; если ложь и роль не `ESTIMATOR`/`ADMIN` → `403`. Прямой доступ к файлу чужой заявки даёт 403 (критерий приёмки US-3).

Знание `fileId` (uuid) само по себе доступа не даёт — проверка владения выполняется всегда. Утёкшая подписанная ссылка живёт 15 минут; это принятый компромисс, зафиксированный требованием.

Осиротевшие записи (`uploaded_at IS NULL` старше 24 ч) и объекты в R2 без записи в БД чистятся плановым заданием раз в сутки.

---

## 8. Статусная машина заявки

Единственная точка перехода — `RequestsPublicService.transitionStatus()`. Контроллеры статус напрямую не пишут. Переход, `status_log` и отправка уведомления выполняются так: смена статуса и запись в журнал — в одной транзакции; уведомление — после её коммита (иначе откат транзакции оставит клиента с письмом о несуществующем событии).

### 8.1 Таблица переходов

| Из | В | Кто | Что происходит |
|---|---|---|---|
| — | `NEW` | Клиент (verified) | Создание заявки. Журнал `null → NEW`. Письмо клиенту с номером заявки. Заявка видна в очереди сразу (US-4: ≤5 с) |
| `NEW` | `IN_PROGRESS` | Сметчик, админ | Взятие в работу. Журнал. Писем нет |
| `NEW` | `NEEDS_INFO` | Сметчик, админ | Журнал + письмо клиенту с комментарием (комментарий обязателен) |
| `IN_PROGRESS` | `NEEDS_INFO` | Сметчик, админ | То же |
| `NEEDS_INFO` | `IN_PROGRESS` | Сметчик, админ | Клиент дослал данные. Журнал |
| `IN_PROGRESS` | `QUOTE_READY` | Сметчик, админ | Разрешён только при наличии `quotes.is_current`; без сметы — `409 QUOTE_REQUIRED` (невыполненное условие, а не запрещённый переход). Журнал + письмо «смета готова» |
| `NEEDS_INFO` | `QUOTE_READY` | Сметчик, админ | То же |
| `QUOTE_READY` | `ACCEPTED` | **Клиент-владелец** | Создаётся `decisions`. Журнал + уведомление менеджеру (US-6: ≤1 мин) |
| `QUOTE_READY` | `REJECTED` | **Клиент-владелец** | Создаётся `decisions` с обязательной причиной. Журнал + уведомление менеджеру |
| `QUOTE_READY` | `NEEDS_INFO` | Сметчик, админ | Возврат при ошибке в смете. Журнал + письмо |
| `ACCEPTED` / `REJECTED` | — | никто | **Терминальные.** Любой переход → `409 INVALID_STATUS_TRANSITION` |

Любая пара, не перечисленная выше, запрещена. Матрица переходов задаётся одной константой и покрывается тестом «для каждого статуса разрешено ровно N переходов»:

```ts
const TRANSITIONS: Readonly<Record<RequestStatus, readonly RequestStatus[]>> = {
  NEW:         ['IN_PROGRESS', 'NEEDS_INFO'],
  IN_PROGRESS: ['NEEDS_INFO', 'QUOTE_READY'],
  NEEDS_INFO:  ['IN_PROGRESS', 'QUOTE_READY'],
  QUOTE_READY: ['ACCEPTED', 'REJECTED', 'NEEDS_INFO'],
  ACCEPTED:    [],
  REJECTED:    [],
};
```

Отдельно правило актора: переходы в `ACCEPTED`/`REJECTED` доступны **только клиенту-владельцу** (это его решение, не сметчика), все остальные только сотруднику с правом `requests.status.change`. Клиент не может «взять заявку в работу», сметчик не может принять смету за клиента. Администратор с правом `requests.status.change_any` ходит вне графа (§8.3).

**Защита от гонки.** Статус пишется `UPDATE ... WHERE id = $1 AND status = <прочитанный>`; ноль строк значит, что статус успел смениться (второй админ, решение клиента): `409 INVALID_STATUS_TRANSITION` (у решения клиента `409 DECISION_ALREADY_MADE`, если статус уже терминальный), ничего не записано, `from_status` в журнале всегда правдив.

Обсуждение статусной машины не касается: сообщение можно написать в заявке любого статуса, кроме `REJECTED` (там лента только для чтения — `409 DISCUSSION_CLOSED`). Письмо уходит на **каждое** сообщение — требование заказчика; исключение одно: автору его собственного сообщения письма нет. Написал сотрудник — письмо клиенту, написал клиент — на общий ящик `MANAGER_EMAIL` (роли «менеджер» в системе нет, см. §11, вопрос 7).

### 8.2 Диаграмма

```mermaid
stateDiagram-v2
    direction LR
    [*] --> NEW: клиент отправил заявку<br/>письмо с номером

    NEW --> IN_PROGRESS: сметчик взял в работу
    NEW --> NEEDS_INFO: сметчик запросил данные<br/>письмо с комментарием

    IN_PROGRESS --> NEEDS_INFO: сметчик запросил данные<br/>письмо с комментарием
    NEEDS_INFO --> IN_PROGRESS: данные дошли

    IN_PROGRESS --> QUOTE_READY: смета загружена<br/>письмо клиенту
    NEEDS_INFO --> QUOTE_READY: смета загружена<br/>письмо клиенту

    QUOTE_READY --> NEEDS_INFO: смета отозвана сметчиком
    QUOTE_READY --> ACCEPTED: клиент принял<br/>уведомление менеджеру
    QUOTE_READY --> REJECTED: клиент отклонил + причина<br/>уведомление менеджеру

    ACCEPTED --> [*]
    REJECTED --> [*]

    note right of QUOTE_READY
        Переходы в ACCEPTED / REJECTED
        доступны только клиенту-владельцу
    end note

    note right of REJECTED
        Терминальные статусы.
        Решение необратимо.
    end note
```

### 8.3 Ручная смена статуса администратором

Режим `ADMIN_ANY` (`checkTransition`, актор с `requests.status.change_any`; решения заказчика 7а.4-7а.6):

- любой статус из любого, кроме текущего (тот же статус: `409 INVALID_STATUS_TRANSITION`), всего 30 пар;
- комментарий обязателен (`422 COMMENT_REQUIRED`) для `NEEDS_INFO`, `ACCEPTED`, `REJECTED` и для любого выхода из `ACCEPTED`/`REJECTED`: он виден клиенту в истории кабинета;
- условия данных остаются: `QUOTE_READY` только с текущей сметой (`409 QUOTE_REQUIRED`);
- ручное `ACCEPTED`/`REJECTED` не создаёт `decisions`; выход из них удаляет `decisions` в той же транзакции, текст решения уходит в `admin_actions.details.decision` (§4.12), клиент может решить заново;
- письма как при обычном переходе: `NEEDS_INFO` и `QUOTE_READY` клиенту; ручные `ACCEPTED`/`REJECTED` писем не шлют, `DECISION_MADE` только из решения клиента;
- переход, не разрешённый обычному сотруднику (`isManualTransition`: вне графа или в `ACCEPTED`/`REJECTED`), пишется в `status_log` с `is_manual = true` и строкой `REQUEST_STATUS_MANUAL` в `admin_actions`;
- `REJECTED` закрывает обсуждение для всех, включая админа, выход из него открывает; признак архива смена статуса не трогает.

Режимы `STAFF` и `CLIENT_OWNER` не изменились, `status-machine.test.ts` проходит без правок.

---

## 9. Обработка ошибок

Единый формат ответа для всех ошибок 4xx/5xx — глобальный `ExceptionFilter`:

```ts
interface ApiError {
  error: {
    code: string;        // машинный код, стабильный, SCREAMING_SNAKE_CASE
    message: string;     // человекочитаемо, английский, для логов и разработчика
    details?: Array<{ field: string; code: string; value?: number }>; // по полям; value только у SELECTION_CHANGED и SELECTION_TOO_LARGE
    requestId: string;   // сквозной идентификатор запроса
  };
}
```

```json
{
  "error": {
    "code": "AREA_OUT_OF_RANGE",
    "message": "Area must be between 10 and 1000 sqm",
    "details": [{ "field": "areaSqm", "code": "OUT_OF_RANGE" }],
    "requestId": "01J8X2K9QN7P4T"
  }
}
```

Локализованный текст для пользователя выбирает фронт по `code` — тексты на трёх языках живут в i18n-словарях (US-8: переведены в том числе тексты ошибок). Сервер не занимается локализацией ответов API; локализуются только письма — по `users.locale`.

| HTTP | Коды |
|---|---|
| 400 | `TOKEN_INVALID`, `MALFORMED_REQUEST` |
| 401 | `INVALID_CREDENTIALS`, `ACCESS_TOKEN_EXPIRED`, `REFRESH_INVALID` |
| 403 | `FORBIDDEN`, `EMAIL_NOT_VERIFIED`, `PASSWORD_CHANGE_REQUIRED`, `TEMP_PASSWORD_EXPIRED`, `SELF_ACTION_FORBIDDEN`, `SUPER_ADMIN_PROTECTED` |
| 404 | `NOT_FOUND` |
| 409 | `EMAIL_ALREADY_REGISTERED`, `DECISION_ALREADY_MADE`, `INVALID_STATUS_TRANSITION`, `QUOTE_REQUIRED`, `TOKEN_ALREADY_USED`, `FILE_LIMIT_REACHED`, `UPLOAD_NOT_FOUND`, `DISCUSSION_CLOSED`, `SELECTION_CHANGED`, `PHONE_ALREADY_USED` |
| 410 | `TOKEN_EXPIRED`, `ESTIMATE_EXPIRED` |
| 413 | `FILE_TOO_LARGE` |
| 415 | `UNSUPPORTED_MEDIA_TYPE` |
| 422 | `VALIDATION_FAILED`, `AREA_OUT_OF_RANGE`, `COMMENT_REQUIRED`, `SELECTION_TOO_LARGE`, `ROLE_NOT_ASSIGNABLE`, `CURRENT_PASSWORD_WRONG`, `PASSWORD_SAME_AS_CURRENT` |
| 429 | `RATE_LIMITED`, `RESEND_TOO_SOON` (+ `Retry-After`), `REQUEST_LIMIT_REACHED` |
| 500 | `INTERNAL_ERROR` — деталей наружу не отдаём, в лог пишем стек |

`TOKEN_INVALID`, `TOKEN_ALREADY_USED` и `TOKEN_EXPIRED` общие для обоих потоков по
ссылке из письма — верификации e-mail и восстановления пароля. Код отвечает на
вопрос «что со ссылкой», а не «какая это была ссылка»: страница, пославшая запрос,
и так знает, какую ссылку проверяла, и подбирает свой текст сама
(`/verify` и `/reset` — разные экраны с разными формулировками).
| 502 | `EMAIL_DELIVERY_FAILED` — письмо не принял ни один канал доставки |

Что логируется: `requestId`, метод, путь, статус, длительность, `userId` (если есть), `code`. Что **не** логируется никогда: пароли, токены (access, refresh, верификационные), тела запросов `/auth/*`, подписанные URL целиком (только ключ объекта). Логгер — pino с явным списком редактируемых полей.

---

## 10. Наблюдаемость

**Технические логи** (structured JSON, stdout → Railway):

- HTTP-доступ: `requestId`, метод, путь, статус, длительность, `userId`, `role`.
- Медленные SQL-запросы (>200 мс) — через Prisma-мидлварь.
- Внешние вызовы: R2 (операция, ключ, длительность, результат), Resend (тип письма, результат, id письма). Тела писем не логируются.
- `warn`: неудачные входы, `RESEND_TOO_SOON`, отклонённые загрузки, повторное использование refresh-токена.
- `error`: 5xx со стеком, неуспешная отправка письма (не роняет бизнес-операцию).
- `/health` — liveness, `/health/ready` — проверка БД (для Railway).

**Бизнес-события** — отдельный поток `event`, по одному на шаг воронки MVP §8. Схема события: `{ event, ts, requestId, userId | anonymousId, props }`.

| Событие | Ключевые props | Метрика, которую питает |
|---|---|---|
| `estimate_calculated` | `finishPackage`, `needsManual`, `areaSqm`, `amountBase`, `rateVersionId` | лендинг → расчёт; доля дизайнерских пакетов |
| `user_registered` | `hasLinkedEstimate`, `locale` | расчёт → регистрация |
| `email_verification_sent` / `email_verified` | `attempt` | регистрация → верификация |
| `email_verification_failed` | `userId` | письма не было: воронка верификации не должна считать такую регистрацию успешной |
| `request_submitted` | `filesCount`, `needsManual`, `hasEstimate` | доля заявок с файлами |
| `request_status_changed` | `from`, `to`, `actorRole` | время от заявки до сметы |
| `quote_uploaded` | `totalAmount`, `estimateAmountBase`, `deviationPct` | **отклонение автооценки от финальной сметы** |
| `decision_made` | `result`, `reason` | смета → принятие; распределение причин отказа |

`deviationPct` считается на сервере при загрузке сметы: `(totalAmount − amountBase) / amountBase`. Это прямая проверка качества коэффициентов, которые README помечает как предварительные и требующие калибровки.

Главную метрику MVP — часы выезда и работы сметчика на закрытую сделку — платформа **не измеряет**: учёта времени сметчика в системе нет. Данные придётся сводить вручную с внутренним учётом компании (см. открытые вопросы).

---

## 11. Открытые вопросы

Наследуются из MVP §9 (не решены, повторены здесь как влияющие на backend):

| # | Вопрос | Влияние на backend |
|---|---|---|
| 1 | Реальные значения коэффициентов (калибровка на 20–30 проектах) | Влияния на схему нет — значения в БД, меняются через админку. Блокирует только осмысленность цифр |
| 2 | Надбавка за санузел сверх первого | Потребует нового ключа в `pricing_rates` и **нового поля в `EstimateInput`** — это меняет публичный тип pricing-core и форму. Не миграция, но релиз |
| 3 | Зона обслуживания: Ереван или вся Армения | MVP US-1 требует «проверку региона на первом шаге калькулятора», но справочника регионов в требованиях нет. **Блокирует** проектирование этого шага: нужен список зон и поведение при попадании вне зоны |
| 4 | Юридическая формулировка оговорки | Текст в i18n, схемы не касается |
| 5 | Обязателен ли WhatsApp в MVP | Сейчас `notifications` спроектирован под каналы, но реализуется только e-mail. WhatsApp потребует хранения статуса доставки и, вероятно, таблицы `notification_log` |
| 6 | Причины отказов последних 15–20 клиентов | Проверка списка `RejectionReason`. Изменение состава — миграция enum |

Найденные при проектировании и требующие решения заказчика:

| # | Вопрос | Почему важно |
|---|---|---|
| 7 | **Кто такой «менеджер»**, получающий уведомление при принятии сметы (US-6)? В ролях MVP (§3) такой роли нет | Не определён адресат письма. Временное решение: уведомление уходит на общий ящик из `MANAGER_EMAIL` |
| 8 | **Главная метрика не измерима платформой** — учёта часов сметчика в системе нет | Без внешнего источника гипотезу MVP нельзя ни подтвердить, ни опровергнуть. Нужно решить: ручной учёт или таймтрекинг в админке (расширение объёма) |
| 9 | Может ли клиент **дозагрузить файлы после отправки заявки** (статус `NEEDS_INFO` прямо это предполагает) | Реализовано частично: файлы грузятся черновиками до создания заявки и привязываются при отправке. Дозагрузка в уже поданную заявку **не реализована** — нужен ответ, обязательна ли она в MVP |
| 10 | Что происходит с заявкой после `REJECTED` — может ли клиент создать новую | Сейчас: да, терминальный статус освобождает частичный уникальный индекс. Требует подтверждения |
| 11 | Хранится ли **снапшот контактов и адреса** в момент подачи заявки, или адрес всегда читается из профиля | Сейчас читается из `users` (MVP §5 не содержит адреса в `requests`). Изменение адреса в профиле задним числом изменит адрес поданной заявки |
| 12 | ~~Как заводятся учётные записи **сметчиков**~~ | **Закрыт** (декабрь 2026): раздел «Сотрудники» (`/admin/staff`, §5.5). Владелец создаёт сотрудника с ролью из `ASSIGNABLE_STAFF_ROLES` (сейчас только `ADMIN`; сметчик добавляется строкой константы), временный пароль уходит письмом. Сид создаёт владельца только на пустой базе и роли не меняет |
| 13 | Регистрация телефона **не уникальна** (телефон не верифицируется). Подтвердить, что дубли решаются склейкой в админке, а не запретом | Влияет на индекс и на UX регистрации |
| 14 | Срок хранения файлов и персональных данных, требования по удалению аккаунта | Не задано. Влияет на политики жизненного цикла в R2 и каскады удаления |

import type { JwtSignOptions } from '@nestjs/jwt';

/** Формат времени жизни токена, принимаемый @nestjs/jwt. */
export type TokenTtl = NonNullable<JwtSignOptions['expiresIn']>;

/**
 * Конфигурация приложения. Читается один раз на старте; отсутствие
 * обязательной переменной роняет процесс сразу, а не на первом запросе.
 */
export interface AppConfig {
  nodeEnv: string;
  port: number;
  appUrl: string;
  databaseUrl: string;
  jwt: {
    accessSecret: string;
    refreshSecret: string;
    accessTtl: TokenTtl;
    refreshTtlDays: number;
  };
  storage: {
    driver: 's3' | 'memory';
    endpoint: string;
    bucket: string;
    accessKey: string;
    secretKey: string;
    region: string;
  };
  mail: {
    driver: 'resend' | 'memory';
    apiKey: string;
    from: string;
    managerEmail: string;
  };
  /**
   * Telegram для уведомлений о лидах из чата (docs/CHAT.md §6).
   *
   * Пустые значения — нормальный режим: канал просто не регистрируется,
   * и локальная разработка работает без бота. В production отсутствие
   * токена один раз пишется в лог: молча терять уведомления нельзя.
   */
  telegram: {
    botToken: string;
    chatId: string;
  };
  /**
   * Ответы чат-бота языковой моделью по нашей же базе знаний (docs/CHAT.md §8).
   *
   * `enabled: false` или пустой `apiKey` — нормальный режим: бот отвечает
   * детерминированным поиском по ключевым словам, как и раньше. Так идут
   * тесты и локальная разработка, и так же работает бой, если ключ отозвали.
   */
  chatLlm: {
    enabled: boolean;
    /** Ключ Anthropic. В логи не попадает ни целиком, ни частями. */
    apiKey: string;
    model: string;
    /** Сколько обращений к модели разрешено за сутки. */
    dailyLimit: number;
  };
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Обязательная переменная окружения ${name} не задана`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

/**
 * Переключатель из окружения. Строго «true» — включено, всё остальное —
 * выключено: опечатка в переменной не должна включать обращения к платной
 * модели, поэтому «1», «yes» и «TRUE» здесь намеренно не считаются за «да».
 */
function flag(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return value === 'true';
}

/** Целое больше нуля или отказ на старте: «0» и «abc» — это не лимит. */
function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} должен быть целым числом больше нуля, получено "${raw}"`);
  }
  return value;
}

/** Проверенное приведение: «15m», «900s», «1h» и т. п. */
function parseTtl(value: string): TokenTtl {
  if (!/^\d+[smhd]$/.test(value)) {
    throw new Error(`ACCESS_TOKEN_TTL должен быть вида 15m/900s/1h, получено "${value}"`);
  }
  return value as TokenTtl;
}

/**
 * Заглушки в бою недопустимы.
 *
 * STORAGE_DRIVER=memory выдаёт браузеру ссылку `memory://…`, по которой PUT
 * невозможен: файл не доезжает до хранилища, `confirm` не вызывается, и заявка
 * уходит без вложений. Такая конфигурация должна ронять процесс на старте, а не
 * тихо терять файлы клиентов. То же и с MAIL_DRIVER=memory: письма остаются
 * в оперативной памяти и до адресата не доходят.
 */
function assertProductionDrivers(config: AppConfig): void {
  if (config.nodeEnv !== 'production') return;

  if (config.storage.driver === 'memory') {
    throw new Error(
      'STORAGE_DRIVER=memory недопустим при NODE_ENV=production: хранилище в памяти ' +
        'выдаёт браузеру ссылку memory://, загрузить по ней файл нельзя, и вложения ' +
        'заявок молча теряются. Задайте STORAGE_DRIVER=s3 и параметры S3_*',
    );
  }
  if (config.mail.driver === 'memory') {
    throw new Error(
      'MAIL_DRIVER=memory недопустим при NODE_ENV=production: письма остаются ' +
        'в памяти процесса и до адресата не доходят. Задайте MAIL_DRIVER=resend ' +
        'и RESEND_API_KEY',
    );
  }
}

export function loadConfiguration(): AppConfig {
  const storageDriver = optional('STORAGE_DRIVER', 's3');
  const mailDriver = optional('MAIL_DRIVER', 'resend');

  if (storageDriver !== 's3' && storageDriver !== 'memory') {
    throw new Error(`STORAGE_DRIVER должен быть "s3" или "memory", получено "${storageDriver}"`);
  }
  if (mailDriver !== 'resend' && mailDriver !== 'memory') {
    throw new Error(`MAIL_DRIVER должен быть "resend" или "memory", получено "${mailDriver}"`);
  }

  const config: AppConfig = {
    nodeEnv: optional('NODE_ENV', 'development'),
    port: Number(optional('PORT', '3000')),
    appUrl: optional('APP_URL', 'http://localhost:5173'),
    databaseUrl: required('DATABASE_URL'),
    jwt: {
      accessSecret: required('JWT_SECRET'),
      refreshSecret: required('JWT_REFRESH_SECRET'),
      accessTtl: parseTtl(optional('ACCESS_TOKEN_TTL', '15m')),
      refreshTtlDays: Number(optional('REFRESH_TOKEN_TTL_DAYS', '30')),
    },
    storage: {
      driver: storageDriver,
      endpoint: optional('S3_ENDPOINT', ''),
      bucket: optional('S3_BUCKET', ''),
      accessKey: optional('S3_ACCESS_KEY', ''),
      secretKey: optional('S3_SECRET_KEY', ''),
      region: optional('S3_REGION', 'auto'),
    },
    mail: {
      driver: mailDriver,
      apiKey: optional('RESEND_API_KEY', ''),
      from: optional('MAIL_FROM', 'RenovateAM <noreply@renovateam.am>'),
      managerEmail: optional('MANAGER_EMAIL', ''),
    },
    telegram: {
      botToken: optional('TELEGRAM_BOT_TOKEN', ''),
      chatId: optional('TELEGRAM_CHAT_ID', ''),
    },
    chatLlm: {
      // По умолчанию выключено: включение стоит денег и требует ключа,
      // поэтому это сознательное действие в окружении, а не дефолт кода.
      enabled: flag('CHAT_LLM_ENABLED', false),
      apiKey: optional('ANTHROPIC_API_KEY', ''),
      model: optional('CHAT_LLM_MODEL', 'claude-haiku-5-5'),
      dailyLimit: positiveInt('CHAT_LLM_DAILY_LIMIT', 300),
    },
  };

  if (config.storage.driver === 's3') {
    for (const key of ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY']) required(key);
  }
  if (config.mail.driver === 'resend') required('RESEND_API_KEY');

  assertProductionDrivers(config);

  return config;
}

export const CONFIG = 'APP_CONFIG';

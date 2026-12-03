import { Logger, Module } from '@nestjs/common';
import { CONFIG, type AppConfig } from '@config';
import { AuditModule } from '@modules/audit/audit.module';
import { PricingModule } from '@modules/pricing/pricing.module';
import { ChatAdminController } from './chat-admin.controller';
import { ChatController } from './chat.controller';
import { ChatRepository } from './chat.repository';
import { ChatService } from './chat.service';
import { AnthropicProvider } from './llm/anthropic.provider';
import { ChatLlmService } from './llm/chat-llm.service';
import { CHAT_LLM_PROVIDER, type LlmProvider } from './llm/provider';
import { CHAT_PUBLIC_SERVICE } from './public';

/**
 * Чат-бот на сайте (docs/CHAT.md).
 *
 * Владеет таблицами chat_sessions, chat_messages и chat_deleted_model_calls. Наружу торчит только
 * публичный сервис под токеном CHAT_PUBLIC_SERVICE; репозиторий, движок
 * поиска, база знаний и всё, что связано с языковой моделью, приватны.
 *
 * NotificationsModule не импортируется: он объявлен @Global, и токен
 * NOTIFICATIONS_PUBLIC_SERVICE доступен без явного импорта — так же, как
 * в остальных модулях.
 */
@Module({
  // Ставки калькулятора — через публичный сервис модуля pricing (§8.6);
  // журнал удаления лидов — через публичный сервис модуля audit.
  imports: [PricingModule, AuditModule],
  controllers: [ChatController, ChatAdminController],
  providers: [
    ChatService,
    ChatRepository,
    ChatLlmService,
    {
      // Токен объявлен всегда, даже когда ИИ выключен: со значением `null`.
      // Иначе выключенный режим и включённый собирали бы разный граф, и
      // подмена провайдера заглушкой в тестах зависела бы от окружения.
      provide: CHAT_LLM_PROVIDER,
      inject: [CONFIG],
      useFactory: buildLlmProvider,
    },
    { provide: CHAT_PUBLIC_SERVICE, useExisting: ChatService },
  ],
  exports: [CHAT_PUBLIC_SERVICE],
})
export class ChatModule {}

/**
 * Провайдер языковой модели, если он настроен (docs/CHAT.md §8).
 *
 * `CHAT_LLM_ENABLED=false` или пустой `ANTHROPIC_API_KEY` — нормальный режим:
 * провайдера нет, бот отвечает детерминированным поиском по ключевым словам,
 * как и до появления ИИ. Так идут тесты и локальная разработка.
 *
 * Включённый ИИ без ключа процесс не роняет: чат обязан отвечать посетителям
 * и без модели, а падение на старте из-за необязательной функции означало бы
 * недоступный сайт. Но в лог это пишется один раз при старте — тихо работать
 * «не тем режимом, который просили» тоже нельзя.
 */
export function buildLlmProvider(config: AppConfig): LlmProvider | null {
  const { enabled, apiKey, model } = config.chatLlm;
  if (!enabled) return null;

  if (apiKey === '') {
    new Logger('ChatModule').warn(
      'CHAT_LLM_ENABLED=true, но ANTHROPIC_API_KEY не задан: ответы чата идут ' +
        'детерминированным поиском по базе знаний, обращений к модели не будет',
    );
    return null;
  }

  // Ключ передаётся провайдеру и больше нигде не появляется: ни в логе этой
  // строки, ни в сообщениях об ошибках.
  return new AnthropicProvider(apiKey, model);
}

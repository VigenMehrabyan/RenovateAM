import type { FileKind } from '@db/enums';

/** DI-токен публичного сервиса модуля files. */
export const FILES_PUBLIC_SERVICE = 'FILES_PUBLIC_SERVICE';

/** Метаданные подтверждённого файла. */
export interface FileMeta {
  id: string;
  requestId: string | null;
  kind: FileKind;
  originalName: string;
  mime: string;
  size: number;
  uploadedAt: string | null;
}

export interface FilesPublicService {
  /** Файлы заявки — для карточки в кабинете и в админке. */
  listByRequest(requestId: string): Promise<FileMeta[]>;

  /** Количество подтверждённых файлов заявки. */
  countByRequest(requestId: string): Promise<number>;

  /**
   * Привязывает загруженные черновики к созданной заявке.
   * Возвращает привязанные файлы; чужие и неподтверждённые игнорируются.
   */
  attachToRequest(fileIds: string[], requestId: string, userId: string): Promise<FileMeta[]>;

  /** Загрузка серверного объекта (PDF-смета) в хранилище. */
  putObject(key: string, body: Buffer, mime: string): Promise<void>;

  /** Подписанная ссылка на чтение произвольного ключа, TTL 15 минут. */
  createDownloadUrlForKey(key: string): Promise<{ url: string; expiresAt: string }>;

  /**
   * Ключи хранилища всех файлов заявки: подтверждённых и нет, приложенных
   * при отправке и досланных в переписке. Нужны удалению заявки: строки
   * уйдут каскадом БД, а объекты в хранилище надо стереть по ключам.
   * Удалять «по префиксу заявки» нельзя: черновик до привязки лежит под
   * префиксом пользователя.
   */
  listStorageKeysByRequest(requestId: string): Promise<string[]>;

  /**
   * Удаляет объекты хранилища по одному ключу (не пакетом: пакетный вызов
   * требует контрольной суммы тела, а R2 их уже отвергал, INCIDENTS.md).
   * Не бросает: возвращает ключи, которые не удалось стереть, с текстом
   * ошибки поставщика для лога.
   */
  deleteObjects(keys: string[]): Promise<{ failed: Array<{ key: string; error: string }> }>;
}

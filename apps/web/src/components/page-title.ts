import { createContext, useContext, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Заголовок вкладки по маршруту (п. 5 дизайн-ревью).
 *
 * У каждой страницы свой заголовок: его читает программа чтения экрана при
 * переходе, его видно в истории браузера и во вкладках. Раньше у всех
 * страниц был один «RenovateAM».
 */
const TITLES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/$/, 'home'],
  [/^\/estimate$/, 'estimate'],
  [/^\/login$/, 'login'],
  [/^\/register$/, 'register'],
  [/^\/verify$/, 'verify'],
  [/^\/forgot$/, 'forgot'],
  [/^\/reset$/, 'reset'],
  [/^\/change-password$/, 'changePassword'],
  [/^\/cabinet$/, 'cabinet'],
  [/^\/cabinet\/requests\/[^/]+$/, 'request'],
  [/^\/requests\/new$/, 'newRequest'],
  [/^\/admin\/rates$/, 'adminRates'],
  [/^\/admin\/chat(\/[^/]+)?$/, 'adminChat'],
  [/^\/admin\/staff$/, 'adminStaff'],
  [/^\/admin\/staff\/new$/, 'adminStaffNew'],
  [/^\/admin\/staff\/[^/]+$/, 'adminStaffEdit'],
  [/^\/admin(\/requests\/[^/]+)?$/, 'admin'],
];

/** Ключ заголовка в `meta.titles` для пути; `notFound` — для всех прочих. */
export function pageTitleKey(pathname: string): string {
  return TITLES.find(([pattern]) => pattern.test(pathname))?.[1] ?? 'notFound';
}

/**
 * Заголовок поверх заголовка по пути. Нужен экрану, который рисуется на чужом
 * адресе: «Нет доступа» на `/admin/staff` (дизайн §7.3). Ставит его раскладка
 * (`Layout`), а не сам экран: эффект потомка выполняется раньше эффекта
 * раскладки, и заголовок по пути перекрыл бы его.
 */
export const PageTitleOverrideContext = createContext<((key: string | null) => void) | null>(null);

/** Пока экран смонтирован, вкладка называется по `key` из `meta.titles`. */
export function usePageTitleOverride(key: string): void {
  const set = useContext(PageTitleOverrideContext);
  useEffect(() => {
    set?.(key);
    return () => set?.(null);
  }, [set, key]);
}

export function usePageTitle(pathname: string, override: string | null = null): void {
  const { t, i18n } = useTranslation();
  const key = override ?? pageTitleKey(pathname);
  useEffect(() => {
    document.title =
      key === 'home' ? t('meta.homeTitle') : `${t(`meta.titles.${key}`)} | ${t('common.appName')}`;
  }, [key, t, i18n.language]);
}

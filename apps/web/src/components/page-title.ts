import { useEffect } from 'react';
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
  [/^\/cabinet$/, 'cabinet'],
  [/^\/cabinet\/requests\/[^/]+$/, 'request'],
  [/^\/requests\/new$/, 'newRequest'],
  [/^\/admin\/rates$/, 'adminRates'],
  [/^\/admin\/chat(\/[^/]+)?$/, 'adminChat'],
  [/^\/admin(\/requests\/[^/]+)?$/, 'admin'],
];

/** Ключ заголовка в `meta.titles` для пути; `notFound` — для всех прочих. */
export function pageTitleKey(pathname: string): string {
  return TITLES.find(([pattern]) => pattern.test(pathname))?.[1] ?? 'notFound';
}

export function usePageTitle(pathname: string): void {
  const { t, i18n } = useTranslation();
  const key = pageTitleKey(pathname);
  useEffect(() => {
    document.title =
      key === 'home' ? t('meta.homeTitle') : `${t(`meta.titles.${key}`)} | ${t('common.appName')}`;
  }, [key, t, i18n.language]);
}

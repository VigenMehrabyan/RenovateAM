import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { can, isStaff, mustChangePassword, useAuth } from '@/features/auth/auth-context';
import { ChatWidget } from '@/features/chat/ChatWidget';
import { isPublicChatPath } from '@/features/chat/public-pages';
import { ErrorBoundary } from './ErrorBoundary';
import { LanguageSwitcher } from './LanguageSwitcher';
import { ToastProvider } from './toast';
import { FooterLogo, HeaderLogo } from './brand';
import { Button, buttonClass } from './ui';
import { PageTitleOverrideContext, usePageTitle } from './page-title';

const NAV_LINK =
  'touch-target inline-flex items-center whitespace-nowrap px-2 text-sm text-ink-600 ' +
  'hover:text-accent-500 aria-[current=page]:text-accent-500 aria-[current=page]:font-medium';

// Высота 44 px: ссылки подвала были 28 px и мимо них промахивались пальцем
// (п. 2 дизайн-ревью).
const FOOTER_LINK =
  'touch-target inline-flex min-w-[44px] items-center text-sm text-ink-200/85 hover:text-white';

export function Layout(): JSX.Element {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  usePageTitle(location.pathname, titleOverride);
  /**
   * Временный пароль (дизайн §6.6): в шапке только логотип, язык и «Выйти».
   * Ни ссылок меню, ни кнопки «Меню», ни призыва к расчёту: до смены пароля
   * открыт один экран.
   */
  const changeMode = mustChangePassword(user);

  useEffect(() => {
    setMenuOpen(false);
    const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
    if (target) target.scrollIntoView({ block: 'start' });
    else window.scrollTo({ top: 0, behavior: 'instant' });
  }, [location.pathname, location.hash]);

  /**
   * Escape закрывает раскрытое меню и возвращает фокус на кнопку: иначе
   * клавиатурный пользователь остаётся внутри свёрнутой разметки без фокуса.
   */
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  const onLogout = async (): Promise<void> => {
    await logout();
    setMenuOpen(false);
    navigate('/');
  };

  /**
   * Ссылки шапки (дизайн §1.1). «Кабинет» только у клиента: у сотрудника
   * своих заявок нет, а без этой ссылки армянская шапка владельца помещается
   * на 1024 px; адрес `/cabinet` и ссылка в подвале остаются. Подписи меню
   * короткие (`nav.*`), заголовки страниц полные. Всё по правам, не по роли.
   */
  const links = changeMode ? null : (
    <>
      {user && !isStaff(user) ? (
        <NavLink to="/cabinet" className={NAV_LINK} onClick={() => setMenuOpen(false)}>
          {t('nav.cabinet')}
        </NavLink>
      ) : null}
      {isStaff(user) ? (
        <>
          <NavLink to="/admin" className={NAV_LINK} end onClick={() => setMenuOpen(false)}>
            {t('nav.admin')}
          </NavLink>
          <NavLink to="/admin/chat" className={NAV_LINK} onClick={() => setMenuOpen(false)}>
            {t('nav.leads')}
          </NavLink>
        </>
      ) : null}
      {can(user, 'pricing.rates.read') ? (
        <NavLink to="/admin/rates" className={NAV_LINK} onClick={() => setMenuOpen(false)}>
          {t('nav.rates')}
        </NavLink>
      ) : null}
      {can(user, 'staff.read') ? (
        <NavLink to="/admin/staff" className={NAV_LINK} onClick={() => setMenuOpen(false)}>
          {t('nav.staff')}
        </NavLink>
      ) : null}
    </>
  );

  return (
    // Уведомления вне `.route-enter`: они переживают смену маршрута
    // («Заявка удалена» после перехода из карточки в очередь).
    <ToastProvider>
      <PageTitleOverrideContext.Provider value={setTitleOverride}>
        <div className="flex min-h-screen flex-col">
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-white focus:px-3 focus:py-2"
          >
            {t('common.skipToContent')}
          </a>

          <header className="site-header">
            <div className="mx-auto flex w-full max-w-6xl items-center gap-3 px-4 py-3">
              {/* `shrink-0`: пропорции логотипа менять нельзя (brand/README.md).
              Без этого во flex-строке на 768–960 px он ужимался по ширине при
              неизменной высоте — на 768 px надпись сплющивало до 92 px
              (вместо 223 px) и она переставала читаться. */}
              <Link
                to="/"
                className="touch-target flex min-h-[48px] min-w-[44px] shrink-0 items-center py-1"
              >
                <HeaderLogo />
              </Link>

              {/* Разворот меню перенесён с `md` (768) на `lg` (1024): на 768–1023 px
              четырёх пунктов сотрудника, переключателя языка и кнопки выхода
              в строку не помещалось — шапка либо росла в две строки, либо
              выдавливала логотип. */}
              {links ? (
                <nav
                  className="ml-auto hidden items-center gap-1 lg:flex"
                  aria-label={t('nav.menu')}
                >
                  {links}
                </nav>
              ) : null}

              <div className={`ml-auto flex shrink-0 items-center gap-2 ${links ? 'lg:ml-2' : ''}`}>
                <LanguageSwitcher className="hidden sm:flex" />
                {/* Главное действие сайта видно всегда, на любой странице (п. 13).
                Якорь на калькулятор героя — обычная ссылка: с другой страницы
                она ведёт на главную и прокручивает к расчёту. */}
                {isStaff(user) || changeMode ? null : (
                  <Link
                    to="/#calculator"
                    className={buttonClass('primary', 'whitespace-nowrap px-4')}
                    onClick={() => {
                      // Уже на главной с тем же якорем: адрес не меняется, и
                      // прокрутку по смене адреса ждать бесполезно.
                      if (location.pathname === '/') {
                        document.getElementById('calculator')?.scrollIntoView({ block: 'start' });
                      }
                    }}
                  >
                    {t('nav.calculate')}
                  </Link>
                )}
                {user ? (
                  <Button
                    variant="secondary"
                    className={
                      changeMode ? 'whitespace-nowrap' : 'hidden whitespace-nowrap lg:inline-flex'
                    }
                    onClick={onLogout}
                  >
                    {t('nav.logout')}
                  </Button>
                ) : (
                  <Link to="/login" className={`${NAV_LINK} hidden min-h-[48px] lg:inline-flex`}>
                    {t('nav.login')}
                  </Link>
                )}
                {changeMode ? null : (
                  <button
                    ref={menuButtonRef}
                    type="button"
                    className="touch-target min-h-[48px] min-w-[44px] shrink-0 whitespace-nowrap rounded-xl border border-ink-300 px-3 text-sm lg:hidden"
                    aria-expanded={menuOpen}
                    aria-controls="mobile-menu"
                    onClick={() => setMenuOpen((open) => !open)}
                  >
                    {t('nav.menu')}
                  </button>
                )}
              </div>
            </div>

            {menuOpen && !changeMode ? (
              <div
                className="mobile-menu border-t border-ink-200 px-4 py-3 lg:hidden"
                id="mobile-menu"
              >
                <nav className="flex flex-col gap-1" aria-label={t('nav.menu')}>
                  {links}
                  {user ? (
                    <Button variant="secondary" className="mt-2 self-start" onClick={onLogout}>
                      {t('nav.logout')}
                    </Button>
                  ) : (
                    <NavLink to="/login" className={NAV_LINK} onClick={() => setMenuOpen(false)}>
                      {t('nav.login')}
                    </NavLink>
                  )}
                </nav>
                <LanguageSwitcher className="mt-3 sm:hidden" />
              </div>
            ) : null}
          </header>

          {/* Ширину и поля задаёт сам экран: лендинг раскладывает плоскости
          на всю ширину, прикладные экраны — через <Page>. */}
          <main id="main" tabIndex={-1} className="flex-1">
            <ErrorBoundary resetKey={location.pathname}>
              <div className="route-enter" key={location.pathname}>
                <Outlet />
              </div>
            </ErrorBoundary>
          </main>

          <Footer />

          {/* Виджет живёт в раскладке, а не на отдельных страницах: он обязан
          пережить переход между публичными маршрутами, не теряя разговора
          (§7.3). В кабинете и админке его нет — проверка по пути, а не по
          роли: незалогиненный посетитель на `/cabinet` тоже не должен
          видеть чат поверх страницы входа. */}
          {isPublicChatPath(location.pathname) ? <ChatWidget /> : null}
        </div>
      </PageTitleOverrideContext.Provider>
    </ToastProvider>
  );
}

function Footer(): JSX.Element {
  const { t } = useTranslation();
  const { user } = useAuth();

  return (
    <footer className="on-dark bg-ink-900 text-ink-100">
      <div className="site-footer-inner mx-auto w-full max-w-6xl px-4 py-12">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <div>
            <FooterLogo />
            <p className="mt-4 max-w-xs text-sm text-ink-200/85">{t('common.tagline')}</p>
          </div>

          <nav aria-labelledby="footer-nav">
            <h2 className="eyebrow-light" id="footer-nav">
              {t('footer.navTitle')}
            </h2>
            <ul className="mt-3">
              <li>
                <Link to="/" className={FOOTER_LINK}>
                  {t('nav.calculator')}
                </Link>
              </li>
              {user ? (
                <li>
                  <Link to="/cabinet" className={FOOTER_LINK}>
                    {t('nav.cabinet')}
                  </Link>
                </li>
              ) : (
                <>
                  <li>
                    <Link to="/login" className={FOOTER_LINK}>
                      {t('nav.login')}
                    </Link>
                  </li>
                  <li>
                    <Link to="/register" className={FOOTER_LINK}>
                      {t('nav.register')}
                    </Link>
                  </li>
                </>
              )}
            </ul>
          </nav>

          <nav aria-labelledby="footer-sections">
            <h2 className="eyebrow-light" id="footer-sections">
              {t('footer.sectionsTitle')}
            </h2>
            <ul className="mt-3">
              <li>
                <a href="/#packages" className={FOOTER_LINK}>
                  {t('footer.anchors.packages')}
                </a>
              </li>
              <li>
                <a href="/#how-it-works" className={FOOTER_LINK}>
                  {t('footer.anchors.steps')}
                </a>
              </li>
              <li>
                <a href="/#package-contents" className={FOOTER_LINK}>
                  {t('footer.anchors.included')}
                </a>
              </li>
              <li>
                <a href="/#faq" className={FOOTER_LINK}>
                  {t('footer.anchors.faq')}
                </a>
              </li>
            </ul>
          </nav>

          <div>
            <h2 className="eyebrow-light">{t('lang.label')}</h2>
            <LanguageSwitcher className="mt-3" tone="dark" />
          </div>
        </div>

        <div className="mt-10 border-t border-ink-700 pt-6 text-xs text-ink-200/70">
          <p className="max-w-prose">{t('footer.legal')}</p>
          <p className="mt-2">{t('footer.rights', { year: new Date().getFullYear() })}</p>
        </div>
      </div>
    </footer>
  );
}

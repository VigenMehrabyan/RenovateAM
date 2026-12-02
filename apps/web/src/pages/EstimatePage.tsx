import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { calculateEstimate, EstimateValidationError } from '@renovateam/pricing-core';
import type { AutomaticEstimateResult, EstimateResult } from '@renovateam/pricing-core';
import { Icon } from '@/components/Icon';
import { Alert, ButtonLink, DataRow, Money, Page, PageTitle, Spinner } from '@/components/ui';
import { useAuth } from '@/features/auth/auth-context';
import { useRates } from '@/features/pricing/use-rates';
import { readEstimate } from '@/lib/estimate-storage';
import { formatDate } from '@/lib/format';
import type { CalculatorValues } from '@/lib/validation';

/**
 * Экран результата.
 *
 * Дизайнерский пакет физически не может показать сумму: `EstimateResult` —
 * размеченное объединение, и ветка `needsManualReview: true` не содержит полей
 * с суммами вообще. Разметка с суммами живёт в отдельном компоненте, который
 * принимает `AutomaticEstimateResult`, — попытка отрисовать её для
 * дизайнерского пакета не проходит проверку типов.
 */
export function EstimatePage(): JSX.Element {
  const { t, i18n } = useTranslation();
  const { rates, validityDays, isLoading, isFallback } = useRates();
  const stored = useMemo(() => readEstimate(), []);

  // Сумму нельзя показать по ставкам «по умолчанию», а через мгновение
  // заменить её другой: изменившаяся на глазах цена дороже секунды ожидания.
  // Если ставки не пришли вовсе (сеть) — считаем по умолчанию, как задумано.
  if (isLoading && stored?.input.finishPackage !== 'DESIGNER') {
    return (
      <Page width="prose">
        <PageTitle>{t('result.title')}</PageTitle>
        <Spinner label={t('common.loading')} />
      </Page>
    );
  }

  if (!stored) {
    return (
      <Page width="prose">
        <PageTitle>{t('result.title')}</PageTitle>
        <p className="mt-3 text-ink-600">{t('result.empty')}</p>
        <ButtonLink to="/" className="mt-5">
          {t('result.toCalculator')}
        </ButtonLink>
      </Page>
    );
  }

  let result: EstimateResult;
  try {
    result = calculateEstimate(stored.input, rates);
  } catch (error) {
    const code = error instanceof EstimateValidationError ? error.code : 'AREA_OUT_OF_RANGE';
    return (
      <Page width="prose">
        <PageTitle>{t('result.title')}</PageTitle>
        <Alert tone="danger" className="mt-4" title={t('errors.title')}>
          {code === 'AREA_NOT_A_NUMBER'
            ? t('calculator.validation.areaNumber')
            : t('errors.AREA_OUT_OF_RANGE')}
        </Alert>
        <ButtonLink to="/" variant="secondary" className="mt-5">
          {t('result.recalculate')}
        </ButtonLink>
      </Page>
    );
  }

  const validUntil = new Date(stored.calculatedAt);
  validUntil.setDate(validUntil.getDate() + validityDays);

  return (
    <Page>
      <PageTitle>{t('result.title')}</PageTitle>
      {/* Заголовок над обеими колонками: левая колонка и карточка параметров
          начинаются с одной линии на любом языке (раньше карточку ставили
          отступом «на глаз», и в hy она съезжала на 8 px). */}
      <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="[&>*:first-child]:mt-0">
          {result.needsManualReview ? (
            <ManualReviewPanel />
          ) : (
            <>
              {isFallback ? (
                <Alert tone="warning" className="mt-5">
                  {t('result.fallbackNote')}
                </Alert>
              ) : null}
              <AutomaticPanel result={result} validUntil={validUntil} locale={i18n.language} />
              {/* Состав пакета показываем только там, где он и применяется. */}
              <PackageContents scope={stored.input.workScope} />
            </>
          )}
        </div>

        <aside>
          <ParametersCard input={stored.input} result={result} />
        </aside>
      </div>
    </Page>
  );
}

/** Панель с ценой. Принимает только «автоматический» результат — по типу. */
function AutomaticPanel({
  result,
  validUntil,
  locale,
}: {
  result: AutomaticEstimateResult;
  validUntil: Date;
  locale: string;
}): JSX.Element {
  const { t } = useTranslation();

  return (
    <section className="surface result-panel mt-6 p-5 sm:p-7" aria-live="polite">
      <p className="eyebrow">{t('result.rangeLabel')}</p>
      {/* Пара «подпись + сумма» переносится внутри себя (`flex-wrap`): сама
          сумма не рвётся никогда (`Money`), но связка «մինչև 104 868 960 ֏»
          на hy задавала карточке min-content 309 px — на 320 px страница
          уезжала вправо, а `overflow-x: hidden` на body это прятало. */}
      <p className="mt-2 flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm text-ink-500">{t('result.from')}</span>
          <Money value={result.amountMin} className="text-2xl font-semibold sm:text-4xl" />
        </span>
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          <span className="text-sm text-ink-500">{t('result.to')}</span>
          <Money value={result.amountMax} className="text-2xl font-semibold sm:text-4xl" />
        </span>
      </p>
      {/* Срок — одной строкой: раньше он повторялся дважды (п. 16). */}
      <p className="mt-4 text-sm text-ink-600">
        {t('result.validUntil', { date: formatDate(validUntil, locale) })}
      </p>
      <p className="mt-3 border-t border-ink-200 pt-3 text-sm font-medium text-ink-700">
        {t('result.disclaimer')}
      </p>
      {/* Кнопки одного размера: до 640 px друг под другом во всю ширину,
          дальше две равные колонки. `auto-rows-fr`: если подпись одной
          переносится (en 320 px), вторая становится той же высоты. */}
      <div className="mt-5 grid auto-rows-fr gap-3 sm:grid-cols-2">
        <RequestCta />
        <ButtonLink to="/" variant="secondary">
          {t('result.recalculate')}
        </ButtonLink>
      </div>
      <RegistrationNote />
    </section>
  );
}

/** Панель дизайнерского пакета. Ни одного числового поля — их неоткуда взять. */
function ManualReviewPanel(): JSX.Element {
  const { t } = useTranslation();

  return (
    <section className="surface result-panel mt-6 p-5 sm:p-7" aria-live="polite">
      <h2 className="display text-2xl sm:text-3xl">{t('result.designer.title')}</h2>
      <p className="mt-2 max-w-prose text-sm text-ink-700">{t('result.designer.text')}</p>
      {/* Что будет дальше и что подготовить, а не почему суммы нет (п. 18). */}
      <h3 className="mt-5 text-sm font-semibold text-ink-900">
        {t('result.designer.prepareTitle')}
      </h3>
      <ul className="mt-2 grid max-w-prose gap-1 text-sm text-ink-700">
        {(t('result.designer.prepare', { returnObjects: true }) as string[]).map((item) => (
          <li key={item} className="flex items-start gap-2">
            <Icon name="check" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
      {/* Кнопки одного размера: до 640 px друг под другом во всю ширину,
          дальше две равные колонки. `auto-rows-fr`: если подпись одной
          переносится (en 320 px), вторая становится той же высоты. */}
      <div className="mt-5 grid auto-rows-fr gap-3 sm:grid-cols-2">
        <RequestCta />
        <ButtonLink to="/" variant="secondary">
          {t('result.recalculate')}
        </ButtonLink>
      </div>
      <RegistrationNote />
    </section>
  );
}

/**
 * Гостю — заранее, что перед отправкой будет регистрация: раньше кнопка
 * «Отправить заявку сметчику» неожиданно приводила на форму регистрации
 * (п. 17).
 */
function RegistrationNote(): JSX.Element | null {
  const { t } = useTranslation();
  const { user } = useAuth();
  if (user) return null;
  return <p className="mt-3 text-sm text-ink-500">{t('result.registrationNote')}</p>;
}

function RequestCta(): JSX.Element {
  const { t } = useTranslation();
  const { user } = useAuth();
  return <ButtonLink to={user ? '/requests/new' : '/register'}>{t('result.toRequest')}</ButtonLink>;
}

function PackageContents({ scope }: { scope: CalculatorValues['workScope'] }): JSX.Element {
  const { t } = useTranslation();
  const items = t('landing.packageItems', { returnObjects: true }) as string[];

  return (
    <section className="mt-10" aria-labelledby="result-package">
      <h2 className="display text-2xl" id="result-package">
        {t('result.includedTitle')}
      </h2>
      {scope !== 'TURNKEY' ? (
        <p className="mt-4 text-ink-700">{t(`landing.packages.${scope}`)}</p>
      ) : (
        <ul className="mt-4 divide-y divide-ink-200 border-y border-ink-200">
          {items.map((item) => (
            <li key={item} className="py-2 text-sm text-ink-700">
              {item}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ParametersCard({
  input,
  result,
}: {
  input: CalculatorValues;
  result: EstimateResult;
}): JSX.Element {
  const { t } = useTranslation();

  return (
    <div className="surface p-5">
      <h2 className="eyebrow">{t('result.parametersTitle')}</h2>
      <dl className="mt-2">
        <DataRow
          label={t('calculator.area')}
          value={
            <span className="tnum">
              {input.areaSqm} {t('common.sqm')}
            </span>
          }
        />
        <DataRow
          label={t('calculator.objectType')}
          value={t(`calculator.objectTypeOptions.${input.objectType}`)}
        />
        <DataRow
          label={t('calculator.workScope')}
          value={t(`calculator.workScopeOptions.${input.workScope}`)}
        />
        <DataRow
          label={t('calculator.finishPackage')}
          value={t(`calculator.finishPackageOptions.${input.finishPackage}`)}
        />
        <DataRow
          label={t('calculator.condition')}
          value={t(`calculator.conditionOptions.${input.condition}`)}
        />
        <DataRow
          label={t('calculator.ceilingHeight')}
          value={t(`calculator.ceilingHeightOptions.${input.ceilingHeight}`)}
        />
      </dl>

      {result.needsManualReview ? null : <PriceFactors input={input} result={result} />}
    </div>
  );
}

/**
 * Что повлияло на цену — вместо служебных «коэффициентов 1.00 × 4» (п. 14).
 *
 * Показываются только надбавки, которые клиент может узнать в своих
 * параметрах: дом, вторичка с демонтажом, высокие потолки. Объём работ уже
 * виден в параметрах и надбавкой не является. Нет надбавок — нет блока.
 */
function PriceFactors({
  input,
  result,
}: {
  input: CalculatorValues;
  result: AutomaticEstimateResult;
}): JSX.Element | null {
  const { t } = useTranslation();
  const factors = (
    [
      ['objectType', `calculator.objectTypeOptions.${input.objectType}`],
      ['condition', `calculator.conditionOptions.${input.condition}`],
      ['ceilingHeight', `calculator.ceilingHeightOptions.${input.ceilingHeight}`],
    ] as const
  )
    .map(([key, label]) => ({
      label: t(label),
      percent: Math.round((result.applied[key] - 1) * 100),
    }))
    .filter((factor) => factor.percent !== 0);
  if (factors.length === 0) return null;

  return (
    <>
      <h3 className="mt-6 text-sm font-semibold text-ink-900">{t('result.factorsTitle')}</h3>
      <dl className="mt-2">
        {factors.map((factor) => (
          <DataRow
            key={factor.label}
            label={factor.label}
            value={
              <span className="tnum">
                {factor.percent > 0 ? '+' : '-'}
                {Math.abs(factor.percent)} %
              </span>
            }
          />
        ))}
      </dl>
    </>
  );
}

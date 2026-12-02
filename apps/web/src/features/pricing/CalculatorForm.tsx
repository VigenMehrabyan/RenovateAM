/**
 * Форма быстрого расчёта — герой лендинга. Считает локально движком
 * pricing-core, сеть на пути к результату не стоит: `POST /pricing/estimate`
 * уходит фоном, только ради аналитики, и его провал результат не отменяет.
 */
import { zodResolver } from '@hookform/resolvers/zod';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Field, Select, TextInput, Button, describedBy } from '@/components/ui';
import { toApiLocale, isLocale } from '@/i18n';
import { pricingApi } from '@/lib/api';
import {
  attachEstimateId,
  nextEstimateToken,
  readEstimate,
  saveEstimate,
} from '@/lib/estimate-storage';
import { Icon } from '@/components/Icon';
import { calculatorSchema } from '@/lib/validation';
import type { CalculatorValues } from '@/lib/validation';

const OBJECT_TYPES = ['APARTMENT', 'HOUSE'] as const;
const WORK_SCOPES = ['TURNKEY', 'FINISHING', 'ROUGH'] as const;
const FINISH_PACKAGES = ['STANDARD', 'DESIGNER'] as const;
const CONDITIONS = ['NEW_BUILDING', 'SECONDARY_WITH_DEMOLITION'] as const;
const CEILINGS = ['UP_TO_3M', 'FROM_3M'] as const;

export function CalculatorForm(): JSX.Element {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<CalculatorValues>({
    resolver: zodResolver(calculatorSchema),
    defaultValues: {
      objectType: 'APARTMENT',
      workScope: 'TURNKEY',
      finishPackage: 'STANDARD',
      condition: 'NEW_BUILDING',
      ceilingHeight: 'UP_TO_3M',
      ...readEstimate()?.input,
    },
  });

  const finishPackage = watch('finishPackage');
  const requestedPackage = searchParams.get('finishPackage');
  const requestedScope = searchParams.get('workScope');
  useEffect(() => {
    if (requestedPackage === 'DESIGNER') setValue('finishPackage', 'DESIGNER');
  }, [requestedPackage, location.key, setValue]);
  // «Посчитать для моей площади» в карточке пакета: объём работ уже выбран,
  // остаётся площадь — фокус сразу в её поле.
  useEffect(() => {
    const scope = WORK_SCOPES.find((value) => value === requestedScope);
    if (!scope) return;
    setValue('workScope', scope);
    setValue('finishPackage', 'STANDARD');
    // Повторный выбор пакета на той же странице якорь не меняет, и
    // раскладка прокрутку не сделает: прокручиваем к расчёту сами.
    document.getElementById('calculator')?.scrollIntoView({ block: 'start' });
    document.getElementById('areaSqm')?.focus({ preventScroll: true });
  }, [requestedScope, location.key, setValue]);

  const onSubmit = handleSubmit((values) => {
    const token = nextEstimateToken();
    saveEstimate({ input: values, calculatedAt: new Date().toISOString(), token });

    // Фоновая аналитика: расчёт должен попасть в БД (US-1), но UI её не ждёт.
    // Ответ дописывается к расчёту только по метке: медленный ответ прошлого
    // нажатия не имеет права затереть более свежий расчёт.
    void pricingApi
      .estimate({
        ...values,
        locale: toApiLocale(isLocale(i18n.language) ? i18n.language : 'ru'),
      })
      .then((saved) => {
        attachEstimateId(token, saved.id);
      })
      .catch(() => {
        /* аналитика не должна ломать расчёт */
      });

    navigate('/estimate');
  });

  const areaError = errors.areaSqm?.message ? t(errors.areaSqm.message) : undefined;

  return (
    // Одна колонка на всех ширинах: в паре соседние группы получали разную
    // высоту, как только подпись в одной из них переносилась (en «Apartment»
    // на 1440 px). По одной группе в ряд соседей разной высоты нет.
    <form onSubmit={onSubmit} noValidate className="calculator-form grid gap-4 lg:gap-3">
      <Field
        id="areaSqm"
        label={`${t('calculator.area')}, ${t('calculator.areaUnit')}`}
        hint={t('calculator.areaHint')}
        error={areaError}
        className="area-field"
      >
        <TextInput
          id="areaSqm"
          type="number"
          inputMode="decimal"
          step="any"
          min={10}
          max={1000}
          placeholder={t('calculator.areaPlaceholder')}
          className="text-lg"
          aria-invalid={Boolean(areaError)}
          aria-describedby={describedBy('areaSqm', t('calculator.areaHint'), areaError)}
          {...register('areaSqm', { setValueAs: (value) => (value === '' ? NaN : Number(value)) })}
        />
      </Field>

      <Segmented
        name="objectType"
        label={t('calculator.objectType')}
        options={OBJECT_TYPES.map((value) => ({
          value,
          label: t(`calculator.objectTypeOptions.${value}`),
        }))}
        field={register('objectType')}
      />

      <Segmented
        name="ceilingHeight"
        label={t('calculator.ceilingHeight')}
        options={CEILINGS.map((value) => ({
          value,
          label: t(`calculator.ceilingHeightOptions.${value}`),
        }))}
        field={register('ceilingHeight')}
      />

      <Field id="workScope" label={t('calculator.workScope')}>
        <Select id="workScope" {...register('workScope')}>
          {WORK_SCOPES.map((value) => (
            <option key={value} value={value}>
              {t(`calculator.workScopeOptions.${value}`)}
            </option>
          ))}
        </Select>
      </Field>

      <Segmented
        name="finishPackage"
        label={t('calculator.finishPackage')}
        hint={finishPackage === 'DESIGNER' ? t('calculator.designerHint') : undefined}
        options={FINISH_PACKAGES.map((value) => ({
          value,
          label: t(`calculator.finishPackageOptions.${value}`),
        }))}
        field={register('finishPackage')}
      />

      <Segmented
        name="condition"
        label={t('calculator.condition')}
        options={CONDITIONS.map((value) => ({
          value,
          label: t(`calculator.conditionOptions.${value}`),
        }))}
        field={register('condition')}
      />

      <Button type="submit" className="mt-1 w-full" disabled={isSubmitting}>
        {t('calculator.submit')}
        <Icon name="arrow" />
      </Button>
    </form>
  );
}

/**
 * Выбор из двух вариантов кнопками-переключателями (п. 12 дизайн-ревью).
 *
 * Под капотом — обычные радиокнопки в `fieldset` с `legend`: группа
 * называется программой чтения экрана, стрелки переключают вариант, а
 * react-hook-form регистрирует их как любое поле.
 */
function Segmented({
  name,
  label,
  hint,
  options,
  field,
  className = '',
}: {
  name: string;
  className?: string;
  label: string;
  hint?: string | undefined;
  options: Array<{ value: string; label: string }>;
  field: UseFormRegisterReturn;
}): JSX.Element {
  const hintId = `${name}-hint`;
  const group = useRef<HTMLDivElement>(null);
  useSegmentedLayout(group, options.map((option) => option.label).join('|'));
  return (
    <fieldset
      className={`segmented-field ${className}`}
      aria-describedby={hint ? hintId : undefined}
    >
      <legend className="field-label">{label}</legend>
      <div ref={group} className="segmented" data-layout="row">
        {options.map((option) => (
          <label key={option.value} className="segmented-option">
            <input type="radio" className="sr-only" value={option.value} {...field} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
      {hint ? (
        <p className="mt-1 text-sm text-ink-500" id={hintId}>
          {hint}
        </p>
      ) : null}
    </fieldset>
  );
}

/**
 * Строкой или столбиком (pixel-perfect ревью, декабрь 2026).
 *
 * Подпись варианта переносится только между словами, внутри слова никогда.
 * Если хоть одна подпись хоть в одной ячейке не помещается в поле
 * содержимого (ширина ячейки минус отступы по 10 px), вся группа встаёт
 * столбиком на всю ширину. Ячейки одной группы всегда одного размера: в
 * строке их выравнивает ряд сетки, в столбике `grid-auto-rows: 1fr`.
 *
 * Мерится ширина самого текста, а не `scrollWidth`: подпись отцентрована,
 * и слово шире ячейки выступает за неё поровну в обе стороны. Левый выступ
 * в `scrollWidth` не попадает, правый прячется в отступ: замер по
 * `scrollWidth` пропускал слова, упёршиеся в край плашки (hy на 320-390 px).
 */
export function segmentedLayout(
  group: HTMLElement,
  measure: (label: HTMLElement) => number = textWidth,
): 'row' | 'column' {
  group.dataset.layout = 'row';
  const labels = group.querySelectorAll<HTMLElement>('.segmented-option > span');
  const overflows = Array.from(labels).some((label) => measure(label) > contentWidth(label) + 0.5);
  return overflows ? 'column' : 'row';
}

/** Ширина поля содержимого: ячейка без внутренних отступов. */
function contentWidth(label: HTMLElement): number {
  const style = getComputedStyle(label);
  return (
    label.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
  );
}

/** Ширина самой широкой строки текста подписи. */
export function textWidth(label: HTMLElement): number {
  const range = document.createRange();
  range.selectNodeContents(label);
  // В jsdom у Range нет геометрии: там раскладки нет, и подпись «влезает».
  if (typeof range.getClientRects !== 'function') return 0;
  return Math.max(0, ...Array.from(range.getClientRects(), (rect) => rect.width));
}

/**
 * Пересчёт раскладки группы: при смене ширины, языка и после загрузки
 * шрифтов (армянский грузится подмножеством, иногда позже `fonts.ready`).
 *
 * Пересчёт откладывается на следующий кадр: смена раскладки меняет высоту
 * группы, и правка прямо в обратном вызове наблюдателя давала в консоли
 * «ResizeObserver loop completed with undelivered notifications».
 */
function useSegmentedLayout(group: { current: HTMLDivElement | null }, labels: string): void {
  useLayoutEffect(() => {
    const node = group.current;
    if (!node) return;
    let width = -1;
    const fit = (force: boolean): void => {
      // Высота группы от раскладки меняется, ширина нет: по одной высоте
      // пересчитывать нечего, иначе наблюдатель гонял бы сам себя.
      if (!force && node.clientWidth === width) return;
      width = node.clientWidth;
      node.dataset.layout = segmentedLayout(node);
    };
    fit(true);

    let frame = 0;
    const later = (force: boolean): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit(force));
    };
    const fonts = document.fonts as FontFaceSet | undefined;
    let alive = true;
    void fonts?.ready.then(() => {
      if (alive) later(true);
    });
    const onFonts = (): void => later(true);
    fonts?.addEventListener?.('loadingdone', onFonts);
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => later(false));
    observer?.observe(node);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      fonts?.removeEventListener?.('loadingdone', onFonts);
      observer?.disconnect();
    };
  }, [group, labels]);
}

import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Coins,
  Pencil,
  Plus,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { getErrorMessage } from '../api/errors';
import { useAuth } from '../auth/AuthContext';
import { AppLayout } from '../components/AppLayout';
import { useConfirm } from '../components/ConfirmDialogContext';
import { db } from '../db/database';
import { saveLocalRecord, softDeleteLocalRecord } from '../db/mutations';
import { ALL_CURRENCY_PRESETS, FIAT_CURRENCIES, getCurrencyLabel } from '../domain/currencies';
import {
  formatDecimalForInput,
  formatRatePreview,
  normalizeDecimalString,
  resolveExchangeRate,
  validateDecimalInput,
} from '../domain/decimal';
import { useI18n } from '../i18n/I18nContext';
import { useSync } from '../sync/SyncContext';
import type { ExchangeRate } from '../types/domain';

const CUSTOM_BASE_OPTION = '__CUSTOM__';
const CUSTOM_UNIT_OPTION = '__CUSTOM__';

function todayDateInputValue(): string {
  return new Date().toISOString().slice(0, 10);
}

export function CurrenciesPage() {
  const { user, updateBaseCurrency } = useAuth();
  const { isOnline } = useSync();
  const { t, locale, intlLocale } = useI18n();
  const confirm = useConfirm();
  const fromSelectRef = useRef<HTMLSelectElement | null>(null);

  const currentBase = user?.base_currency ?? 'USD';
  const isBasePreset = FIAT_CURRENCIES.some((c) => c.code === currentBase.toUpperCase());

  const [basePreset, setBasePreset] = useState(isBasePreset ? currentBase.toUpperCase() : CUSTOM_BASE_OPTION);
  const [customBase, setCustomBase] = useState(isBasePreset ? '' : currentBase.toUpperCase());
  const [baseSaving, setBaseSaving] = useState(false);
  const [baseFeedback, setBaseFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const defaultFromCode = currentBase.toUpperCase() === 'USD' ? 'BOB' : 'USD';
  const [editingRate, setEditingRate] = useState<ExchangeRate | null>(null);
  const [fromPreset, setFromPreset] = useState<string>(
    ALL_CURRENCY_PRESETS.some((p) => p.code === defaultFromCode) ? defaultFromCode : CUSTOM_UNIT_OPTION,
  );
  const [customFrom, setCustomFrom] = useState<string>(
    ALL_CURRENCY_PRESETS.some((p) => p.code === defaultFromCode) ? '' : defaultFromCode,
  );
  const [toPreset, setToPreset] = useState<string>(
    ALL_CURRENCY_PRESETS.some((p) => p.code === currentBase.toUpperCase())
      ? currentBase.toUpperCase()
      : CUSTOM_UNIT_OPTION,
  );
  const [customTo, setCustomTo] = useState<string>(
    ALL_CURRENCY_PRESETS.some((p) => p.code === currentBase.toUpperCase())
      ? ''
      : currentBase.toUpperCase(),
  );
  const [rateValue, setRateValue] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(todayDateInputValue());
  const [rateError, setRateError] = useState<string | null>(null);
  const [rateNotice, setRateNotice] = useState<string | null>(null);
  const [rateSaving, setRateSaving] = useState(false);

  const fromUnit = (fromPreset === CUSTOM_UNIT_OPTION ? customFrom : fromPreset).trim().toUpperCase();
  const toUnit = (toPreset === CUSTOM_UNIT_OPTION ? customTo : toPreset).trim().toUpperCase();

  const accounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null && !a.is_archived).toArray(),
    [],
    [],
  );

  const exchangeRates = useLiveQuery(
    () => db.exchangeRates.filter((r) => r.deleted_at === null).toArray(),
    [],
    [],
  );

  const sortedRates = useMemo(() => {
    return [...exchangeRates].sort((a, b) => {
      const effDiff = Date.parse(b.effective_date) - Date.parse(a.effective_date);
      if (effDiff !== 0) return effDiff;
      return Date.parse(b.updated_at) - Date.parse(a.updated_at);
    });
  }, [exchangeRates]);

  const activeForeignUnits = useMemo(() => {
    const units = new Set<string>();
    for (const acc of accounts) {
      const u = acc.currency_unit.toUpperCase();
      if (u && u !== currentBase.toUpperCase()) {
        units.add(u);
      }
    }
    return Array.from(units)
      .sort()
      .map((unit) => ({
        unit,
        resolution: resolveExchangeRate(unit, currentBase, exchangeRates),
      }));
  }, [accounts, currentBase, exchangeRates]);

  const customAccountUnits = useMemo(() => {
    const presetSet = new Set(ALL_CURRENCY_PRESETS.map((p) => p.code));
    const set = new Set<string>();
    for (const a of accounts) {
      const u = a.currency_unit.toUpperCase();
      if (u && !presetSet.has(u)) set.add(u);
    }
    const baseUpper = currentBase.toUpperCase();
    if (baseUpper && !presetSet.has(baseUpper)) set.add(baseUpper);
    return Array.from(set).sort();
  }, [accounts, currentBase]);

  const knownOptionCodes = useMemo(() => {
    const set = new Set<string>();
    for (const p of ALL_CURRENCY_PRESETS) set.add(p.code);
    for (const u of customAccountUnits) set.add(u);
    return set;
  }, [customAccountUnits]);

  function applyUnitToFrom(code: string) {
    const upper = code.trim().toUpperCase();
    if (knownOptionCodes.has(upper)) {
      setFromPreset(upper);
      setCustomFrom('');
    } else {
      setFromPreset(CUSTOM_UNIT_OPTION);
      setCustomFrom(upper);
    }
  }

  function applyUnitToTo(code: string) {
    const upper = code.trim().toUpperCase();
    if (knownOptionCodes.has(upper)) {
      setToPreset(upper);
      setCustomTo('');
    } else {
      setToPreset(CUSTOM_UNIT_OPTION);
      setCustomTo(upper);
    }
  }

  function handleSwapUnits() {
    const prevFromPreset = fromPreset;
    const prevCustomFrom = customFrom;
    setFromPreset(toPreset);
    setCustomFrom(customTo);
    setToPreset(prevFromPreset);
    setCustomTo(prevCustomFrom);
    setRateError(null);
  }

  async function handleSaveBaseCurrency(e: FormEvent) {
    e.preventDefault();
    setBaseFeedback(null);

    const code = (basePreset === CUSTOM_BASE_OPTION ? customBase : basePreset).trim().toUpperCase();
    if (!/^[A-Z0-9_-]{2,10}$/.test(code)) {
      setBaseFeedback({ kind: 'error', text: t('currencies.errCodeFormat') });
      return;
    }

    setBaseSaving(true);
    try {
      await updateBaseCurrency(code);
      setBaseFeedback({
        kind: 'success',
        text: t('currencies.noticeBaseUpdated', { code }),
      });
    } catch (err) {
      setBaseFeedback({
        kind: 'error',
        text: getErrorMessage(err, t('currencies.errBaseUpdateFailed')),
      });
    } finally {
      setBaseSaving(false);
    }
  }

  function resetRateForm(focus = false) {
    setEditingRate(null);
    applyUnitToFrom(activeForeignUnits[0]?.unit ?? (currentBase === 'USD' ? 'BOB' : 'USD'));
    applyUnitToTo(currentBase);
    setRateValue('');
    setEffectiveDate(todayDateInputValue());
    setRateError(null);
    if (focus) {
      setTimeout(() => fromSelectRef.current?.focus(), 0);
    }
  }

  function prefillRateForUnit(unit: string) {
    setEditingRate(null);
    applyUnitToFrom(unit);
    applyUnitToTo(currentBase);
    setRateValue('');
    setEffectiveDate(todayDateInputValue());
    setRateError(null);
    setTimeout(() => fromSelectRef.current?.focus(), 0);
  }

  function startEditRate(rate: ExchangeRate) {
    setEditingRate(rate);
    applyUnitToFrom(rate.from_unit);
    applyUnitToTo(rate.to_unit);
    setRateValue(formatDecimalForInput(rate.rate, 8));
    setEffectiveDate(rate.effective_date.slice(0, 10));
    setRateError(null);
  }

  async function handleSaveRate(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setRateError(null);
    setRateNotice(null);

    const from = fromUnit;
    const to = toUnit;

    if (!/^[A-Z0-9_-]{2,10}$/.test(from) || !/^[A-Z0-9_-]{2,10}$/.test(to)) {
      setRateError(t('currencies.errPairFormat'));
      return;
    }
    if (from === to) {
      setRateError(t('currencies.errSameUnits'));
      return;
    }

    const validationError = validateDecimalInput(rateValue, 8, {
      allowNegative: false,
      allowZero: false,
    });
    if (validationError) {
      setRateError(validationError);
      return;
    }

    const normalizedRate = normalizeDecimalString(rateValue, 8);
    const effectiveISO = effectiveDate
      ? new Date(`${effectiveDate}T12:00:00.000Z`).toISOString()
      : new Date().toISOString();
    const now = new Date().toISOString();

    setRateSaving(true);
    try {
      const record: ExchangeRate = editingRate
        ? {
            ...editingRate,
            from_unit: from,
            to_unit: to,
            rate: normalizedRate,
            effective_date: effectiveISO,
          }
        : {
            id: crypto.randomUUID(),
            user_id: user.id,
            from_unit: from,
            to_unit: to,
            rate: normalizedRate,
            effective_date: effectiveISO,
            created_at: now,
            updated_at: now,
            deleted_at: null,
          };

      await saveLocalRecord('exchangeRates', record);
      setRateNotice(
        t(editingRate ? 'currencies.noticeRateUpdated' : 'currencies.noticeRateSaved', {
          from,
          rate: formatRatePreview(Number(normalizedRate)),
          to,
        }),
      );
      resetRateForm();
    } catch (err) {
      setRateError(err instanceof Error ? err.message : t('currencies.errRateSaveFailed'));
    } finally {
      setRateSaving(false);
    }
  }

  async function handleDeleteRate(rate: ExchangeRate) {
    const ok = await confirm({
      title: t('confirm.deleteRateTitle'),
      message: t('confirm.deleteRateMessage', {
        from: rate.from_unit.toUpperCase(),
        to: rate.to_unit.toUpperCase(),
        date: rate.effective_date.slice(0, 10),
      }),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
    });
    if (!ok) return;
    await softDeleteLocalRecord('exchangeRates', rate.id);
    if (editingRate?.id === rate.id) {
      resetRateForm();
    }
    setRateNotice(
      t('currencies.noticeRateDeleted', { from: rate.from_unit, to: rate.to_unit }),
    );
  }

  const previewRateNum = Number(rateValue.replace(/,/g, ''));
  const hasValidPreview =
    fromUnit.trim().length >= 2 &&
    toUnit.trim().length >= 2 &&
    fromUnit.trim().toUpperCase() !== toUnit.trim().toUpperCase() &&
    Number.isFinite(previewRateNum) &&
    previewRateNum > 0;

  const draftBasePreview = useMemo(() => {
    if (!hasValidPreview) return null;
    const baseUpper = currentBase.trim().toUpperCase();
    if (fromUnit === baseUpper || toUnit === baseUpper) return null;

    const draftEffectiveISO = effectiveDate
      ? new Date(`${effectiveDate}T12:00:00.000Z`).toISOString()
      : new Date().toISOString();
    const draftRecord: ExchangeRate = {
      id: editingRate?.id ?? '__draft__',
      user_id: user?.id ?? '',
      from_unit: fromUnit,
      to_unit: toUnit,
      rate: String(previewRateNum),
      effective_date: draftEffectiveISO,
      created_at: editingRate?.created_at ?? draftEffectiveISO,
      updated_at: new Date().toISOString(),
      deleted_at: null,
    };
    const simulatedRates = [
      ...exchangeRates.filter((r) => !editingRate || r.id !== editingRate.id),
      draftRecord,
    ];

    const fromRes = resolveExchangeRate(fromUnit, baseUpper, simulatedRates);
    if (fromRes.source === 'indirect' && fromRes.rate !== null && fromRes.path && fromRes.path.length > 2) {
      return {
        unit: fromUnit,
        rate: fromRes.rate,
        via: fromRes.path.slice(1, -1).join(' → '),
      };
    }

    const toRes = resolveExchangeRate(toUnit, baseUpper, simulatedRates);
    if (toRes.source === 'indirect' && toRes.rate !== null && toRes.path && toRes.path.length > 2) {
      return {
        unit: toUnit,
        rate: toRes.rate,
        via: toRes.path.slice(1, -1).join(' → '),
      };
    }

    return null;
  }, [hasValidPreview, currentBase, fromUnit, toUnit, effectiveDate, previewRateNum, editingRate, user?.id, exchangeRates]);

  return (
    <AppLayout>
      <div className="space-y-6">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">{t('currencies.title')}</h2>
          <p className="mt-1 text-sm text-slate-400">{t('currencies.subtitle')}</p>
        </div>

        {/* Section 1: Base Currency */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
                <Coins className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-100">{t('currencies.baseTitle')}</h3>
                <p className="text-xs text-slate-400">
                  {t('currencies.currentBase')}{' '}
                  <strong className="font-mono text-slate-200">{currentBase}</strong>
                </p>
              </div>
            </div>
            {!isOnline && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-300">
                <WifiOff className="h-3 w-3" />
                {t('currencies.onlineRequired')}
              </span>
            )}
          </div>

          {baseFeedback && (
            <div
              className={`mt-4 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                baseFeedback.kind === 'error'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              }`}
            >
              <span>{baseFeedback.text}</span>
              <button
                type="button"
                onClick={() => setBaseFeedback(null)}
                className="rounded p-0.5 hover:bg-white/10"
                aria-label={t('common.dismiss')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <form onSubmit={handleSaveBaseCurrency} className="mt-4 flex flex-wrap items-end gap-3">
            <div className="min-w-[200px] flex-1">
              <label htmlFor="base-currency-select" className="mb-1 block text-xs font-medium text-slate-300">
                {t('currencies.selectBase')}
              </label>
              <select
                id="base-currency-select"
                value={basePreset}
                onChange={(e) => setBasePreset(e.target.value)}
                disabled={!isOnline}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-50"
              >
                {FIAT_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} — {getCurrencyLabel(c.code, locale)}
                  </option>
                ))}
                <option value={CUSTOM_BASE_OPTION}>{t('currencies.customOption')}</option>
              </select>
            </div>

            {basePreset === CUSTOM_BASE_OPTION && (
              <div className="w-36">
                <label htmlFor="base-currency-custom" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('currencies.customCode')}
                </label>
                <input
                  id="base-currency-custom"
                  type="text"
                  maxLength={10}
                  value={customBase}
                  onChange={(e) => setCustomBase(e.target.value.toUpperCase())}
                  disabled={!isOnline}
                  placeholder="CHF"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm uppercase text-slate-100 outline-none focus:border-emerald-500 disabled:opacity-50"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={!isOnline || baseSaving}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {baseSaving ? t('common.saving') : t('currencies.saveBase')}
            </button>
          </form>
        </section>

        {/* Section 2: Active Account Units Coverage */}
        {activeForeignUnits.length > 0 && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
            <h3 className="text-sm font-semibold text-slate-100">{t('currencies.coverageTitle')}</h3>
            <p className="mt-1 text-xs text-slate-400">{t('currencies.coverageSubtitle')}</p>
            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {activeForeignUnits.map(({ unit, resolution }) => (
                <div
                  key={unit}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5"
                >
                  <div>
                    <p className="font-mono text-xs font-semibold text-slate-100">
                      {unit} → {currentBase}
                    </p>
                    {resolution.rate !== null ? (
                      <p className="mt-0.5 flex items-center gap-1 text-[11px] text-emerald-300">
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                        <span>
                          1 {unit} = {formatRatePreview(resolution.rate)} {currentBase}
                          {resolution.source === 'inverse'
                            ? t('currencies.inverseSuffix')
                            : resolution.source === 'indirect' &&
                                resolution.path &&
                                resolution.path.length > 2
                              ? t('currencies.indirectSuffix', {
                                  path: resolution.path.slice(1, -1).join(' → '),
                                })
                              : ''}
                        </span>
                      </p>
                    ) : (
                      <p className="mt-0.5 flex items-center gap-1 text-[11px] text-amber-300">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        {t('common.missingRate')}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => prefillRateForUnit(unit)}
                    className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300"
                  >
                    {resolution.rate !== null ? t('common.update') : t('currencies.setRate')}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Section 3: Manual Exchange Rates CRUD */}
        <section className="grid gap-6 lg:grid-cols-5">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-2">
            <div className="flex items-center gap-2">
              <ArrowRightLeft className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                {editingRate ? t('currencies.editRateTitle') : t('currencies.addRateTitle')}
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-400">{t('currencies.rateFormSubtitle')}</p>

            {rateError && (
              <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {rateError}
              </div>
            )}

            <form onSubmit={handleSaveRate} className="mt-4 space-y-3">
              <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2">
                <div>
                  <label htmlFor="rate-from-preset" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('currencies.fromUnit')}
                  </label>
                  <select
                    ref={fromSelectRef}
                    id="rate-from-preset"
                    value={fromPreset}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFromPreset(val);
                      if (val !== CUSTOM_UNIT_OPTION) setCustomFrom('');
                      setRateError(null);
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  >
                    {customAccountUnits.length > 0 && (
                      <optgroup label={t('currencies.accountUnitsGroup')}>
                        {customAccountUnits.map((u) => (
                          <option key={`from-acc-${u}`} value={u}>
                            {u}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label={t('currencies.fiatGroup')}>
                      {ALL_CURRENCY_PRESETS.filter((c) => c.kind === 'fiat').map((c) => (
                        <option key={`from-fiat-${c.code}`} value={c.code}>
                          {c.code} — {getCurrencyLabel(c.code, locale)}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={t('currencies.assetsGroup')}>
                      {ALL_CURRENCY_PRESETS.filter((c) => c.kind === 'asset').map((c) => (
                        <option key={`from-asset-${c.code}`} value={c.code}>
                          {c.code} — {getCurrencyLabel(c.code, locale)}
                        </option>
                      ))}
                    </optgroup>
                    <option value={CUSTOM_UNIT_OPTION}>{t('currencies.customUnitOption')}</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={handleSwapUnits}
                  title={t('currencies.swapUnits')}
                  aria-label={t('currencies.swapUnits')}
                  className="mb-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-950 text-slate-300 transition hover:border-emerald-500/50 hover:bg-slate-800 hover:text-emerald-300"
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </button>

                <div>
                  <label htmlFor="rate-to-preset" className="mb-1 block text-xs font-medium text-slate-300">
                    {t('currencies.toUnit')}
                  </label>
                  <select
                    id="rate-to-preset"
                    value={toPreset}
                    onChange={(e) => {
                      const val = e.target.value;
                      setToPreset(val);
                      if (val !== CUSTOM_UNIT_OPTION) setCustomTo('');
                      setRateError(null);
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                  >
                    {customAccountUnits.length > 0 && (
                      <optgroup label={t('currencies.accountUnitsGroup')}>
                        {customAccountUnits.map((u) => (
                          <option key={`to-acc-${u}`} value={u}>
                            {u}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label={t('currencies.fiatGroup')}>
                      {ALL_CURRENCY_PRESETS.filter((c) => c.kind === 'fiat').map((c) => (
                        <option key={`to-fiat-${c.code}`} value={c.code}>
                          {c.code} — {getCurrencyLabel(c.code, locale)}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={t('currencies.assetsGroup')}>
                      {ALL_CURRENCY_PRESETS.filter((c) => c.kind === 'asset').map((c) => (
                        <option key={`to-asset-${c.code}`} value={c.code}>
                          {c.code} — {getCurrencyLabel(c.code, locale)}
                        </option>
                      ))}
                    </optgroup>
                    <option value={CUSTOM_UNIT_OPTION}>{t('currencies.customUnitOption')}</option>
                  </select>
                </div>
              </div>

              {(fromPreset === CUSTOM_UNIT_OPTION || toPreset === CUSTOM_UNIT_OPTION) && (
                <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                  {fromPreset === CUSTOM_UNIT_OPTION ? (
                    <div>
                      <label htmlFor="rate-from-custom" className="mb-1 block text-[11px] font-medium text-slate-300">
                        {t('currencies.customFromLabel')}
                      </label>
                      <input
                        id="rate-from-custom"
                        type="text"
                        required
                        maxLength={10}
                        value={customFrom}
                        onChange={(e) => setCustomFrom(e.target.value.toUpperCase())}
                        placeholder="USDT"
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs uppercase text-slate-100 outline-none focus:border-emerald-500"
                      />
                    </div>
                  ) : (
                    <div />
                  )}
                  {toPreset === CUSTOM_UNIT_OPTION ? (
                    <div>
                      <label htmlFor="rate-to-custom" className="mb-1 block text-[11px] font-medium text-slate-300">
                        {t('currencies.customToLabel')}
                      </label>
                      <input
                        id="rate-to-custom"
                        type="text"
                        required
                        maxLength={10}
                        value={customTo}
                        onChange={(e) => setCustomTo(e.target.value.toUpperCase())}
                        placeholder="NVDA"
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs uppercase text-slate-100 outline-none focus:border-emerald-500"
                      />
                    </div>
                  ) : (
                    <div />
                  )}
                  <p className="col-span-2 text-[10px] text-slate-500">{t('currencies.customCodeHint')}</p>
                </div>
              )}

              <div>
                <label htmlFor="rate-value" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('currencies.rateLabel')}
                </label>
                <input
                  id="rate-value"
                  type="text"
                  inputMode="decimal"
                  required
                  value={rateValue}
                  onChange={(e) => setRateValue(e.target.value)}
                  placeholder={t('currencies.ratePlaceholder')}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label htmlFor="rate-date" className="mb-1 block text-xs font-medium text-slate-300">
                  {t('currencies.effectiveDate')}
                </label>
                <input
                  id="rate-date"
                  type="date"
                  required
                  value={effectiveDate}
                  onChange={(e) => setEffectiveDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>

              {hasValidPreview && (
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300">
                  <p className="font-mono">
                    1 {fromUnit} = {formatRatePreview(previewRateNum)} {toUnit}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    1 {toUnit} = {formatRatePreview(1 / previewRateNum)} {fromUnit}
                  </p>
                  {draftBasePreview && (
                    <p className="mt-1.5 border-t border-slate-800/80 pt-1.5 font-mono text-[11px] text-emerald-300">
                      {t('currencies.alsoResolves', {
                        from: draftBasePreview.unit,
                        rate: formatRatePreview(draftBasePreview.rate),
                        base: currentBase.toUpperCase(),
                        path: draftBasePreview.via,
                      })}
                    </p>
                  )}
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="submit"
                  disabled={rateSaving}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {rateSaving
                    ? t('common.saving')
                    : editingRate
                      ? t('currencies.updateRate')
                      : t('currencies.saveRate')}
                </button>
                {editingRate && (
                  <button
                    type="button"
                    onClick={() => resetRateForm()}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
                  >
                    {t('common.cancel')}
                  </button>
                )}
              </div>
            </form>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 lg:col-span-3">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100">
                {t('currencies.savedRatesTitle', { count: sortedRates.length })}
              </h3>
              <button
                type="button"
                onClick={() => resetRateForm(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                {t('currencies.newPairButton')}
              </button>
            </div>

            {rateNotice && (
              <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                <span>{rateNotice}</span>
                <button
                  type="button"
                  onClick={() => setRateNotice(null)}
                  className="rounded p-0.5 hover:bg-white/10"
                  aria-label={t('common.dismiss')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {sortedRates.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-4 py-10 text-center text-xs text-slate-400">
                {t('currencies.emptyRates', { base: currentBase })}
              </div>
            ) : (
              <div className="space-y-2">
                {sortedRates.map((rate) => {
                  const num = Number(rate.rate);
                  return (
                    <div
                      key={rate.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-4 py-3"
                    >
                      <div>
                        <p className="font-mono text-xs font-semibold text-slate-100">
                          1 {rate.from_unit} = {formatRatePreview(num)} {rate.to_unit}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {t('currencies.effectiveLabel', {
                            date: new Date(rate.effective_date).toLocaleDateString(intlLocale),
                          })}{' '}
                          <span className="font-mono text-slate-400">{rate.rate}</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEditRate(rate)}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                          title={t('currencies.editRateTooltip')}
                          aria-label={t('currencies.editPairAria', {
                            from: rate.from_unit,
                            to: rate.to_unit,
                          })}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRate(rate)}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/10 hover:text-rose-400"
                          title={t('currencies.deleteRateTooltip')}
                          aria-label={t('currencies.deletePairAria', {
                            from: rate.from_unit,
                            to: rate.to_unit,
                          })}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </AppLayout>
  );
}

import { t } from '../i18n';
import type {
  Account,
  AccountType,
  ExchangeRate,
  ReconciliationCheckpoint,
  Transaction,
} from '../types/domain';
import {
  clampPrecision,
  normalizeDecimalString,
  resolveExchangeRate,
  validateDecimalInput,
} from './decimal';

export type AutoAdjustmentType = 'adjustment' | 'valuation';

export type ReconciliationHealthStatus = 'never' | 'fresh' | 'due' | 'overdue';

export interface ReconciliationHealthInfo {
  status: ReconciliationHealthStatus;
  daysSince: number | null;
  label: string;
}

/**
 * PRD Section 4.5:
 * - Investment accounts create a Valuation / Capital Gain-Loss entry.
 * - Cash, Bank, Savings, and Debt accounts create a Reconciliation Adjustment entry.
 */
export function getAutoAdjustmentType(accountType: AccountType): AutoAdjustmentType {
  return accountType === 'investment' ? 'valuation' : 'adjustment';
}

export function getAutoAdjustmentLabel(type: AutoAdjustmentType): string {
  return type === 'valuation'
    ? t('reconciliation.autoValuationLabel')
    : t('reconciliation.autoAdjustmentLabel');
}

/**
 * Computes Difference = Actual Balance - System Balance rounded cleanly to the account precision.
 */
export function calculateReconciliationDifference(
  systemBalance: number,
  actualBalance: number,
  precision: number,
): { difference: number; normalizedDifference: string; isZero: boolean } {
  const maxDec = clampPrecision(precision);
  const rawDiff = actualBalance - systemBalance;
  const factor = Math.pow(10, maxDec);
  const rounded = Math.round((rawDiff + Number.EPSILON) * factor) / factor;
  const safe = Object.is(rounded, -0) ? 0 : rounded;
  const normalizedDifference = safe.toFixed(maxDec);
  const isZero = Number(normalizedDifference) === 0;
  return {
    difference: isZero ? 0 : Number(normalizedDifference),
    normalizedDifference: isZero ? (0).toFixed(maxDec) : normalizedDifference,
    isZero,
  };
}

export interface BuildReconciliationInput {
  userId: string;
  account: Account;
  systemBalance: number;
  actualBalanceInput: string;
  generateAutoAdjustment: boolean;
  manualFrozenRate?: string;
  note?: string;
  reconciledAt?: string;
  baseCurrency: string;
  exchangeRates: ExchangeRate[];
}

export interface BuildReconciliationResult {
  checkpoint?: ReconciliationCheckpoint;
  adjustmentTransaction?: Transaction;
  error?: string;
}

/**
 * Validates user input and builds the ReconciliationCheckpoint plus an optional
 * Auto-Adjustment or Valuation transaction when Difference != 0.
 *
 * Sign convention matches computeAccountBalances:
 * For all 5 account types, adjustment/valuation adds `amount` directly to the balance,
 * so setting `amount = actualBalance - systemBalance` reconciles the account exactly.
 */
export function buildReconciliationRecords(
  input: BuildReconciliationInput,
): BuildReconciliationResult {
  const {
    userId,
    account,
    systemBalance,
    actualBalanceInput,
    generateAutoAdjustment,
    manualFrozenRate,
    note = '',
    baseCurrency,
    exchangeRates,
  } = input;

  const valErr = validateDecimalInput(actualBalanceInput, account.precision, {
    allowNegative: true,
    allowZero: true,
  });
  if (valErr) {
    return { error: t('reconciliation.errActualBalance', { error: valErr }) };
  }

  const normalizedActual = normalizeDecimalString(actualBalanceInput, account.precision);
  const normalizedSystem = normalizeDecimalString(String(systemBalance), account.precision);
  const actualNum = Number(normalizedActual);
  const systemNum = Number(normalizedSystem);
  const diffResult = calculateReconciliationDifference(systemNum, actualNum, account.precision);

  if (!diffResult.isZero && !generateAutoAdjustment) {
    return {
      error: t('reconciliation.errNeedAdjustment'),
    };
  }

  const now = input.reconciledAt ?? new Date().toISOString();
  const cleanNote = note.trim();
  const checkpointId = crypto.randomUUID();
  let adjustmentTransaction: Transaction | undefined;

  if (!diffResult.isZero && generateAutoAdjustment) {
    let frozenRate: string;
    const unit = account.currency_unit.trim().toUpperCase();
    const base = baseCurrency.trim().toUpperCase();

    if (manualFrozenRate && manualFrozenRate.trim()) {
      const rateErr = validateDecimalInput(manualFrozenRate, 8, {
        allowNegative: false,
        allowZero: false,
      });
      if (rateErr) {
        return { error: t('reconciliation.errRate', { error: rateErr }) };
      }
      frozenRate = normalizeDecimalString(manualFrozenRate, 8);
    } else if (unit === base) {
      frozenRate = '1.00000000';
    } else {
      const resolved = resolveExchangeRate(unit, base, exchangeRates);
      if (resolved.rate === null) {
        return {
          error: t('reconciliation.errMissingRate', { from: unit, to: base }),
        };
      }
      frozenRate = normalizeDecimalString(String(resolved.rate), 8);
    }

    const adjType = getAutoAdjustmentType(account.type);
    const defaultNote =
      adjType === 'valuation'
        ? t('reconciliation.defaultValuationNote', { account: account.name })
        : t('reconciliation.defaultAdjustmentNote', { account: account.name });

    adjustmentTransaction = {
      id: crypto.randomUUID(),
      user_id: userId,
      type: adjType,
      account_id: account.id,
      to_account_id: null,
      category_id: null,
      amount: diffResult.normalizedDifference,
      to_amount: null,
      frozen_exchange_rate: frozenRate,
      implicit_rate: null,
      transaction_date: now,
      note: cleanNote || defaultNote,
      recurring_template_id: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
  }

  const checkpoint: ReconciliationCheckpoint = {
    id: checkpointId,
    user_id: userId,
    account_id: account.id,
    reconciled_at: now,
    system_balance: normalizedSystem,
    actual_balance: normalizedActual,
    difference: diffResult.normalizedDifference,
    adjustment_transaction_id: adjustmentTransaction?.id ?? null,
    note: cleanNote,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };

  return { checkpoint, adjustmentTransaction };
}

/**
 * Returns the most recent active checkpoint per account ID.
 */
export function getLatestCheckpointByAccount(
  checkpoints: ReconciliationCheckpoint[],
): Map<string, ReconciliationCheckpoint> {
  const latest = new Map<string, ReconciliationCheckpoint>();

  for (const cp of checkpoints) {
    if (cp.deleted_at !== null) continue;
    const prev = latest.get(cp.account_id);
    if (!prev) {
      latest.set(cp.account_id, cp);
      continue;
    }
    const prevTime = Date.parse(prev.reconciled_at) || 0;
    const currTime = Date.parse(cp.reconciled_at) || 0;
    if (currTime > prevTime || (currTime === prevTime && cp.updated_at > prev.updated_at)) {
      latest.set(cp.account_id, cp);
    }
  }

  return latest;
}

/**
 * Classifies how recently an account was reconciled:
 * - never: no checkpoint recorded
 * - fresh: <= 14 days
 * - due: 15 - 30 days
 * - overdue: > 30 days
 */
export function getReconciliationHealth(
  lastReconciledAt: string | null | undefined,
  now: Date = new Date(),
): ReconciliationHealthInfo {
  if (!lastReconciledAt) {
    return { status: 'never', daysSince: null, label: t('reconciliation.healthNever') };
  }

  const parsedMs = Date.parse(lastReconciledAt);
  if (Number.isNaN(parsedMs)) {
    return { status: 'never', daysSince: null, label: t('reconciliation.healthNever') };
  }

  const diffMs = Math.max(0, now.getTime() - parsedMs);
  const daysSince = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (daysSince <= 14) {
    return {
      status: 'fresh',
      daysSince,
      label:
        daysSince === 0
          ? t('reconciliation.healthToday')
          : t('reconciliation.healthDaysAgo', { days: daysSince }),
    };
  }
  if (daysSince <= 30) {
    return {
      status: 'due',
      daysSince,
      label: t('reconciliation.healthDueSoon', { days: daysSince }),
    };
  }
  return {
    status: 'overdue',
    daysSince,
    label: t('reconciliation.healthOverdue', { days: daysSince }),
  };
}

export interface LiquidReconciliationStatusSummary {
  totalLiquidAccounts: number;
  freshCount: number;
  dueCount: number;
  neverCount: number;
  allFresh: boolean;
  latestReconciledAt: string | null;
}

/**
 * Summarizes reconciliation health strictly across active liquid accounts (Cash + Bank/Savings)
 * for display inside the Monthly Close modal.
 */
export function getLiquidReconciliationSummary(
  accounts: Account[],
  checkpoints: ReconciliationCheckpoint[],
  now: Date = new Date(),
): LiquidReconciliationStatusSummary {
  const activeLiquid = accounts.filter(
    (a) =>
      a.deleted_at === null &&
      !a.is_archived &&
      (a.type === 'cash' || a.type === 'bank' || a.type === 'savings'),
  );
  const latestMap = getLatestCheckpointByAccount(checkpoints);

  let freshCount = 0;
  let dueCount = 0;
  let neverCount = 0;
  let latestReconciledAt: string | null = null;

  for (const acc of activeLiquid) {
    const cp = latestMap.get(acc.id);
    const info = getReconciliationHealth(cp?.reconciled_at ?? null, now);
    if (info.status === 'fresh') freshCount++;
    else if (info.status === 'due' || info.status === 'overdue') dueCount++;
    else neverCount++;

    if (cp?.reconciled_at) {
      if (!latestReconciledAt || cp.reconciled_at > latestReconciledAt) {
        latestReconciledAt = cp.reconciled_at;
      }
    }
  }

  return {
    totalLiquidAccounts: activeLiquid.length,
    freshCount,
    dueCount,
    neverCount,
    allFresh: activeLiquid.length > 0 && freshCount === activeLiquid.length,
    latestReconciledAt,
  };
}

export interface BatchLiquidReconcileItem {
  account: Account;
  systemBalance: number;
  actualBalance: number;
}

/**
 * Builds 0-difference ReconciliationCheckpoint records in batch for matched liquid accounts.
 */
export function buildBatchMatchedCheckpoints(params: {
  userId: string;
  items: BatchLiquidReconcileItem[];
  note?: string;
  reconciledAt?: string;
}): ReconciliationCheckpoint[] {
  const now = params.reconciledAt ?? new Date().toISOString();
  const cleanNote = (params.note ?? '').trim();
  const checkpoints: ReconciliationCheckpoint[] = [];

  for (const item of params.items) {
    const diff = calculateReconciliationDifference(
      item.systemBalance,
      item.actualBalance,
      item.account.precision,
    );
    if (!diff.isZero) continue;
    const normalized = normalizeDecimalString(
      String(item.actualBalance),
      item.account.precision,
    );
    checkpoints.push({
      id: crypto.randomUUID(),
      user_id: params.userId,
      account_id: item.account.id,
      reconciled_at: now,
      system_balance: normalized,
      actual_balance: normalized,
      difference: diff.normalizedDifference,
      adjustment_transaction_id: null,
      note: cleanNote,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    });
  }

  return checkpoints;
}


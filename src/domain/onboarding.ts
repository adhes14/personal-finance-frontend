import type {
  Account,
  AnnualPlan,
  ReconciliationCheckpoint,
  Transaction,
} from '../types/domain';

export interface OnboardingPrefs {
  dismissed: boolean;
  baseCurrencyConfirmed: boolean;
}

export type OnboardingStepId = 'currency' | 'accounts' | 'planning' | 'first_record';

export interface OnboardingStep {
  id: OnboardingStepId;
  completed: boolean;
}

export interface OnboardingChecklist {
  steps: OnboardingStep[];
  completedCount: number;
  totalCount: number;
  allCompleted: boolean;
}

function getStorageKey(userId: string): string {
  return `pf_onboarding_v1_${userId}`;
}

export function readOnboardingPrefs(userId: string | undefined): OnboardingPrefs {
  if (!userId || typeof window === 'undefined' || !window.localStorage) {
    return { dismissed: false, baseCurrencyConfirmed: false };
  }
  try {
    const raw = window.localStorage.getItem(getStorageKey(userId));
    if (!raw) return { dismissed: false, baseCurrencyConfirmed: false };
    const parsed = JSON.parse(raw) as Partial<OnboardingPrefs>;
    return {
      dismissed: Boolean(parsed.dismissed),
      baseCurrencyConfirmed: Boolean(parsed.baseCurrencyConfirmed),
    };
  } catch {
    return { dismissed: false, baseCurrencyConfirmed: false };
  }
}

export function writeOnboardingPrefs(userId: string, prefs: OnboardingPrefs): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(getStorageKey(userId), JSON.stringify(prefs));
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

export function computeOnboardingChecklist(params: {
  baseCurrencyConfirmed: boolean;
  accounts: Account[];
  annualPlans: AnnualPlan[];
  transactions: Transaction[];
  reconciliationCheckpoints: ReconciliationCheckpoint[];
  year: number;
}): OnboardingChecklist {
  const {
    baseCurrencyConfirmed,
    accounts,
    annualPlans,
    transactions,
    reconciliationCheckpoints,
    year,
  } = params;

  const hasActiveAccount = accounts.some((a) => a.deleted_at === null && !a.is_archived);
  const hasYearPlan = annualPlans.some(
    (p) => p.deleted_at === null && p.year === year && Number(p.planned_amount) > 0,
  );
  const hasAnyTransaction = transactions.some((tx) => tx.deleted_at === null);
  const hasAnyCheckpoint = reconciliationCheckpoints.some((cp) => cp.deleted_at === null);

  const steps: OnboardingStep[] = [
    { id: 'currency', completed: baseCurrencyConfirmed || hasActiveAccount },
    { id: 'accounts', completed: hasActiveAccount },
    { id: 'planning', completed: hasYearPlan },
    { id: 'first_record', completed: hasAnyTransaction || hasAnyCheckpoint },
  ];

  const completedCount = steps.filter((s) => s.completed).length;

  return {
    steps,
    completedCount,
    totalCount: steps.length,
    allCompleted: completedCount === steps.length,
  };
}

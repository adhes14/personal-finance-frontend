import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  Mic,
  RefreshCw,
  Sparkles,
  Square,
  WifiOff,
  X,
} from 'lucide-react';
import { apiClient, ApiError, getErrorMessage } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { db } from '../db/database';
import { buildAiAudioMetadata, buildDraftFormState } from '../domain/aiQuickAdd';
import { buildGroupedAccountOptions, getTodayDateInputValue } from '../domain/transactions';
import { useAudioRecorder, type AudioRecorderError } from '../hooks/useAudioRecorder';
import type { TranslationKey } from '../i18n';
import { useI18n } from '../i18n/I18nContext';
import type { AiWarningCode, ParsedTransactionDraft } from '../types/ai';
import { useAiVoice } from './AiVoiceContext';
import { LAST_ACCOUNT_STORAGE_KEY, TransactionForm } from './TransactionForm';

type VoiceModalPhase = 'recording' | 'analyzing' | 'reviewing' | 'summary' | 'empty' | 'error';

const WARNING_LABEL_KEYS: Record<AiWarningCode, TranslationKey> = {
  missing_amount: 'aiVoice.warnMissingAmount',
  missing_account: 'aiVoice.warnMissingAccount',
  missing_to_account: 'aiVoice.warnMissingToAccount',
  missing_to_amount: 'aiVoice.warnMissingToAmount',
  missing_category: 'aiVoice.warnMissingCategory',
  same_account_transfer: 'aiVoice.warnSameAccount',
  ambiguous_input: 'aiVoice.warnAmbiguous',
};

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function AiVoiceModal() {
  const { user, aiConfigured, aiStatus, aiStatusError, refreshUser, updateAIRemainingToday } = useAuth();
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { isOpen, close } = useAiVoice();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const sessionIdRef = useRef(0);

  const [phase, setPhase] = useState<VoiceModalPhase>('recording');
  const [drafts, setDrafts] = useState<ParsedTransactionDraft[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [savedCount, setSavedCount] = useState(0);
  const [apiError, setApiError] = useState<string | null>(null);
  const [checkingAi, setCheckingAi] = useState(false);
  const [aiCheckError, setAiCheckError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  const baseCurrency = user?.base_currency ?? 'USD';

  const accounts = useLiveQuery(
    () => db.accounts.filter((a) => a.deleted_at === null).toArray(),
    [],
    [],
  );
  const categories = useLiveQuery(
    () => db.categories.filter((c) => c.deleted_at === null).toArray(),
    [],
    [],
  );
  const exchangeRates = useLiveQuery(
    () => db.exchangeRates.filter((r) => r.deleted_at === null).toArray(),
    [],
    [],
  );
  const transactions = useLiveQuery(
    () => db.transactions.filter((tx) => tx.deleted_at === null).toArray(),
    [],
    [],
  );
  const annualPlans = useLiveQuery(
    () => db.annualPlans.filter((p) => p.deleted_at === null).toArray(),
    [],
    [],
  );

  const activeAccounts = useMemo(
    () => accounts.filter((a) => !a.is_archived).sort((a, b) => a.name.localeCompare(b.name)),
    [accounts],
  );

  const aiUnavailableReason: 'server_not_configured' | 'daily_limit_reached' | 'status_error' | null =
    !user?.ai_enabled
      ? 'server_not_configured'
      : !aiConfigured || aiStatus?.reason === 'server_not_configured'
        ? 'server_not_configured'
        : aiStatus?.reason === 'daily_limit_reached'
          ? 'daily_limit_reached'
          : aiCheckError
            ? 'status_error'
            : null;

  const canRecord =
    Boolean(user?.ai_enabled) && isOnline && activeAccounts.length > 0 && !aiUnavailableReason;

  const handleRecordedAudio = useCallback(
    async (blob: Blob) => {
      const requestSession = sessionIdRef.current;
      setPhase('analyzing');
      setApiError(null);

      try {
        const metadata = buildAiAudioMetadata({
          today: getTodayDateInputValue(),
          locale,
          baseCurrency,
          accounts: activeAccounts,
          categories,
        });
        const result = await apiClient.parseAudioTransactionsWithAi(blob, metadata);

        // Ignore response if modal was closed or restarted while waiting
        if (sessionIdRef.current !== requestSession) {
          return;
        }

        if (typeof result.remaining_today === 'number') {
          updateAIRemainingToday(result.remaining_today);
        }

        const parsedDrafts = result.transactions ?? [];
        if (parsedDrafts.length === 0) {
          setDrafts([]);
          setPhase('empty');
          return;
        }

        setDrafts(parsedDrafts);
        setCurrentIndex(0);
        setSavedCount(0);
        setPhase('reviewing');
      } catch (err) {
        if (sessionIdRef.current !== requestSession) {
          return;
        }
        if (err instanceof ApiError && err.status === 429) {
          setApiError(err.message || t('aiVoice.rateLimited'));
        } else {
          setApiError(getErrorMessage(err, t('aiVoice.error')));
        }
        setPhase('error');
      }
    },
    [activeAccounts, baseCurrency, categories, locale, t, updateAIRemainingToday],
  );

  const recorder = useAudioRecorder({
    maxDurationMs: 120_000,
    onRecorded: (blob) => {
      void handleRecordedAudio(blob);
    },
  });

  const startFreshRecording = useCallback(async () => {
    sessionIdRef.current += 1;
    setDrafts([]);
    setCurrentIndex(0);
    setSavedCount(0);
    setApiError(null);
    recorder.clearError();
    setPhase('recording');

    const started = await recorder.start();
    if (!started) {
      setPhase('error');
    }
  }, [recorder.clearError, recorder.start]);

  const handleClose = useCallback(() => {
    sessionIdRef.current += 1;
    recorder.cancel();
    setDrafts([]);
    setCurrentIndex(0);
    setSavedCount(0);
    setApiError(null);
    setAiCheckError(null);
    close();
  }, [close, recorder.cancel]);

  // Track online/offline status
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => {
      setIsOnline(false);
      recorder.cancel();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [recorder.cancel]);

  // Sync native <dialog> open/close state and auto-start recording when opened
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      if (!dialog.open) {
        dialog.showModal();
      }
      if (canRecord) {
        void startFreshRecording();
      }
    } else {
      sessionIdRef.current += 1;
      recorder.cancel();
      if (dialog.open) {
        dialog.close();
      }
    }
  }, [isOpen]);

  // Fallback light dismiss for browsers without <dialog closedby="any"> (e.g., Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) {
        dialog.close();
      }
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  async function handleRecheckAi() {
    if (checkingAi || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    setCheckingAi(true);
    setAiCheckError(null);
    try {
      await refreshUser();
    } catch (err) {
      setAiCheckError(getErrorMessage(err, t('aiVoice.statusCheckFailed')));
    } finally {
      setCheckingAi(false);
    }
  }

  function getRecorderErrorMessage(err: AudioRecorderError | null): string | null {
    if (err === 'permission_denied') return t('aiVoice.micPermissionDenied');
    if (err === 'not_supported') return t('aiVoice.micNotSupported');
    if (err === 'recording_failed') return t('aiVoice.micError');
    return null;
  }

  const currentDraft = phase === 'reviewing' ? drafts[currentIndex] ?? null : null;

  const currentDraftFormState = useMemo(() => {
    if (!currentDraft) return null;
    const storedAccId =
      typeof window !== 'undefined' ? window.localStorage.getItem(LAST_ACCOUNT_STORAGE_KEY) : null;
    const initialSourceOptions = buildGroupedAccountOptions(activeAccounts, {
      excludeTypes: currentDraft.type === 'expense' ? ['investment'] : undefined,
    }).flatMap((g) => g.options);
    const defaultFrom =
      initialSourceOptions.find((a) => a.id === storedAccId)?.id ??
      initialSourceOptions[0]?.id ??
      '';
    const defaultTo = activeAccounts.find((a) => a.id !== defaultFrom)?.id ?? '';

    return buildDraftFormState(
      {
        accountId: defaultFrom,
        toAccountId: defaultTo,
        transactionDate: getTodayDateInputValue(),
      },
      currentDraft,
      activeAccounts,
    );
  }, [currentDraft, activeAccounts]);

  const advanceWizard = useCallback(
    (didSave: boolean) => {
      if (didSave) {
        setSavedCount((c) => c + 1);
      }
      if (currentIndex + 1 < drafts.length) {
        setCurrentIndex((i) => i + 1);
      } else {
        setPhase('summary');
      }
    },
    [currentIndex, drafts.length],
  );

  const remainingToday = aiStatus?.remaining_today;
  const dailyLimit = aiStatus?.daily_limit;
  const recordingProgressPct = Math.min(100, (recorder.elapsedMs / recorder.maxDurationMs) * 100);
  const errorMessage = apiError ?? getRecorderErrorMessage(recorder.error) ?? t('aiVoice.error');

  if (!user?.ai_enabled) {
    return null;
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="ai-voice-title"
      onClose={handleClose}
      {...({ closedby: 'any' } as Record<string, unknown>)}
      className="m-auto w-[min(94vw,32rem)] rounded-2xl border border-violet-500/30 bg-slate-900 p-0 text-slate-100 shadow-2xl"
    >
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-500/15 text-violet-300">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h1 id="ai-voice-title" className="text-base font-semibold text-slate-100">
              {t('aiVoice.title')}
            </h1>
            <p className="text-xs text-slate-400">
              {phase === 'reviewing' && drafts.length > 0
                ? t('aiVoice.stepProgress', { current: currentIndex + 1, total: drafts.length })
                : t('aiVoice.subtitle')}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleClose}
          aria-label={t('common.closeModal')}
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body */}
      {activeAccounts.length === 0 ? (
        <div className="space-y-4 p-6 text-center">
          <p className="text-sm text-slate-300">{t('quickAdd.noAccounts')}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                handleClose();
                navigate('/accounts');
              }}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              {t('quickAdd.goToAccounts')}
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      ) : !isOnline ? (
        <div className="space-y-4 p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-800 text-slate-400">
            <WifiOff className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium text-slate-100">{t('aiVoice.offlineTitle')}</p>
            <p className="text-xs text-slate-400">{t('aiVoice.offlineDesc')}</p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            {t('common.close')}
          </button>
        </div>
      ) : aiUnavailableReason ? (
        <div className="space-y-4 p-6">
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-3 text-xs text-amber-200"
          >
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-medium text-amber-100">{t('aiVoice.unavailableTitle')}</p>
              <p className="text-[11px] text-amber-200/90">
                {aiUnavailableReason === 'server_not_configured'
                  ? t('aiVoice.unavailableServerConfig')
                  : aiUnavailableReason === 'daily_limit_reached'
                    ? t('aiVoice.unavailableDailyLimit')
                    : aiCheckError || aiStatusError || t('aiVoice.statusCheckFailed')}
              </p>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleRecheckAi()}
              disabled={checkingAi}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-100 transition hover:bg-amber-500/20 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingAi ? 'animate-spin' : ''}`} aria-hidden="true" />
              {t('aiVoice.recheck')}
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      ) : phase === 'recording' ? (
        <div className="space-y-5 p-6 text-center">
          <div className="relative mx-auto flex h-24 w-24 items-center justify-center">
            <span
              className="absolute inset-0 rounded-full bg-rose-500/25 motion-safe:animate-ping"
              aria-hidden="true"
            />
            <span
              className="relative flex h-20 w-20 items-center justify-center rounded-full border border-rose-400/40 bg-rose-500/20 text-rose-300 shadow-lg shadow-rose-950/50"
              aria-hidden="true"
            >
              <Mic className="h-9 w-9" />
            </span>
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-slate-100">{t('aiVoice.recordingTitle')}</p>
            <p className="text-xs text-slate-400">{t('aiVoice.recordingHint')}</p>
          </div>

          <div className="mx-auto max-w-xs space-y-1.5">
            <div className="flex items-center justify-between font-mono text-xs tabular-nums">
              <span className="text-rose-300">{formatDuration(recorder.elapsedMs)}</span>
              <span className="text-slate-500">{formatDuration(recorder.maxDurationMs)}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-gradient-to-r from-violet-500 to-rose-400 transition-[width] duration-200"
                style={{ width: `${recordingProgressPct}%` }}
              />
            </div>
          </div>

          {typeof remainingToday === 'number' && (
            <p className="font-mono text-[11px] text-slate-400">
              {typeof dailyLimit === 'number'
                ? t('aiVoice.quotaRemainingOf', { remaining: remainingToday, limit: dailyLimit })
                : t('aiVoice.quotaRemaining', { remaining: remainingToday })}
            </p>
          )}

          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={recorder.stop}
              disabled={!recorder.isRecording}
              className="inline-flex items-center gap-2 rounded-xl bg-violet-500 px-5 py-2.5 text-xs font-semibold text-white shadow-lg shadow-violet-950/50 transition hover:bg-violet-400 disabled:opacity-60"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              {t('aiVoice.stopAndAnalyze')}
            </button>
          </div>
        </div>
      ) : phase === 'analyzing' ? (
        <div className="space-y-4 p-8 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-violet-500/15 text-violet-300">
            <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">{t('aiVoice.analyzingTitle')}</p>
            <p className="text-xs text-slate-400">{t('aiVoice.analyzingHint')}</p>
          </div>
        </div>
      ) : phase === 'empty' ? (
        <div className="space-y-4 p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-800 text-slate-300">
            <Info className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">{t('aiVoice.emptyTitle')}</p>
            <p className="text-xs text-slate-400">{t('aiVoice.emptyHint')}</p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              {t('common.close')}
            </button>
            <button
              type="button"
              onClick={() => void startFreshRecording()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-violet-400"
            >
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              {t('aiVoice.recordAgain')}
            </button>
          </div>
        </div>
      ) : phase === 'error' ? (
        <div className="space-y-4 p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-500/15 text-rose-400">
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">{t('aiVoice.errorTitle')}</p>
            <p className="text-xs text-rose-300" role="alert">
              {errorMessage}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              {t('common.close')}
            </button>
            <button
              type="button"
              onClick={() => void startFreshRecording()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-violet-400"
            >
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              {t('aiVoice.tryAgain')}
            </button>
          </div>
        </div>
      ) : phase === 'reviewing' && currentDraft && currentDraftFormState ? (
        <div className="space-y-4 p-5">
          {/* Wizard Progress Bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-violet-300">
                {t('aiVoice.stepProgress', { current: currentIndex + 1, total: drafts.length })}
              </span>
              {typeof remainingToday === 'number' && (
                <span className="font-mono text-[10px] text-slate-400">
                  {typeof dailyLimit === 'number'
                    ? t('aiVoice.quotaRemainingOf', { remaining: remainingToday, limit: dailyLimit })
                    : t('aiVoice.quotaRemaining', { remaining: remainingToday })}
                </span>
              )}
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-violet-500 transition-[width] duration-200"
                style={{ width: `${((currentIndex + 1) / drafts.length) * 100}%` }}
              />
            </div>
          </div>

          {/* Draft Warnings */}
          {currentDraft.warnings && currentDraft.warnings.length > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-violet-500/30 bg-violet-500/10 px-3 py-2 text-[11px] text-violet-200">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-violet-300" aria-hidden="true" />
              <span>
                {currentDraft.warnings
                  .map((code) => t(WARNING_LABEL_KEYS[code]))
                  .join(' · ')}
              </span>
            </div>
          )}

          <TransactionForm
            key={`${sessionIdRef.current}-${currentIndex}`}
            userId={user.id}
            baseCurrency={baseCurrency}
            accounts={accounts}
            categories={categories}
            exchangeRates={exchangeRates}
            transactions={transactions}
            annualPlans={annualPlans}
            initialDraft={currentDraftFormState}
            resetSignal={`${sessionIdRef.current}-${currentIndex}`}
            autoFocusAmount={!currentDraftFormState.amount}
            submitLabel={
              currentIndex + 1 < drafts.length
                ? t('aiVoice.saveAndNext')
                : t('aiVoice.saveAndFinish')
            }
            secondaryLabel={t('aiVoice.skip')}
            onSecondaryAction={() => advanceWizard(false)}
            onSaved={() => advanceWizard(true)}
          />
        </div>
      ) : (
        /* Summary */
        <div className="space-y-4 p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
            <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">{t('aiVoice.summaryTitle')}</p>
            <p className="text-xs text-slate-300">
              {savedCount > 0
                ? t('aiVoice.summarySavedOf', { saved: savedCount, total: drafts.length })
                : t('aiVoice.summaryNoneSaved')}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              {t('common.close')}
            </button>
            <button
              type="button"
              onClick={() => void startFreshRecording()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-violet-400"
            >
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              {t('aiVoice.recordAnother')}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

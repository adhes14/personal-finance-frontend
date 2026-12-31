import { useEffect, useState, type KeyboardEvent } from 'react';
import { Info, Loader2, Mic, MicOff, Sparkles, WifiOff } from 'lucide-react';
import { apiClient, ApiError, getErrorMessage } from '../api/client';
import { buildAiParsePayload } from '../domain/aiQuickAdd';
import { getTodayDateInputValue } from '../domain/transactions';
import { useSpeechRecognition } from '../hooks/useSpeechRecognition';
import type { TranslationKey } from '../i18n';
import { useI18n } from '../i18n/I18nContext';
import type { AiWarningCode, ParseTransactionResponse } from '../types/ai';
import type { Account, Category } from '../types/domain';

interface QuickAddAiBarProps {
  isOpen: boolean;
  baseCurrency: string;
  accounts: Account[];
  categories: Category[];
  remainingToday?: number;
  dailyLimit?: number;
  onQuotaChange?: (remaining: number) => void;
  onParsed: (result: ParseTransactionResponse) => void;
}

const WARNING_LABEL_KEYS: Record<AiWarningCode, TranslationKey> = {
  missing_amount: 'quickAdd.ai.warnMissingAmount',
  missing_account: 'quickAdd.ai.warnMissingAccount',
  missing_to_account: 'quickAdd.ai.warnMissingToAccount',
  missing_to_amount: 'quickAdd.ai.warnMissingToAmount',
  missing_category: 'quickAdd.ai.warnMissingCategory',
  same_account_transfer: 'quickAdd.ai.warnSameAccount',
  ambiguous_input: 'quickAdd.ai.warnAmbiguous',
};

export function QuickAddAiBar({
  isOpen,
  baseCurrency,
  accounts,
  categories,
  remainingToday,
  dailyLimit,
  onQuotaChange,
  onParsed,
}: QuickAddAiBarProps) {
  const { t, locale } = useI18n();
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<AiWarningCode[]>([]);
  const [successNote, setSuccessNote] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  const speech = useSpeechRecognition({
    locale,
    onTranscript: (transcript) => {
      setText(transcript);
      setError(null);
      setSuccessNote(null);
    },
  });

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => {
      setIsOnline(false);
      speech.stop();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [speech.stop]);

  useEffect(() => {
    if (!isOpen) {
      speech.stop();
      setText('');
      setError(null);
      setWarnings([]);
      setSuccessNote(null);
      setLoading(false);
    }
  }, [isOpen, speech.stop]);

  const disabled = !isOnline || loading;

  async function handleAnalyze() {
    const trimmed = text.trim();
    if (!isOnline || loading || trimmed.length < 2) {
      if (isOnline && trimmed.length < 2) {
        setError(t('quickAdd.ai.tooShort'));
      }
      return;
    }

    speech.stop();
    setLoading(true);
    setError(null);
    setWarnings([]);
    setSuccessNote(null);

    try {
      const payload = buildAiParsePayload({
        text: trimmed,
        today: getTodayDateInputValue(),
        locale,
        baseCurrency,
        accounts,
        categories,
      });
      const result = await apiClient.parseTransactionWithAi(payload);
      if (typeof result.remaining_today === 'number') {
        onQuotaChange?.(result.remaining_today);
      }
      onParsed(result);
      setWarnings(result.warnings ?? []);
      setSuccessNote(t('quickAdd.ai.applied'));
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError(err.message || t('quickAdd.ai.rateLimited'));
      } else {
        setError(getErrorMessage(err, t('quickAdd.ai.error')));
      }
    } finally {
      setLoading(false);
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      void handleAnalyze();
    }
  }

  function handleToggleMic() {
    if (disabled) return;
    if (speech.isListening) {
      speech.stop();
    } else {
      speech.start();
    }
  }

  return (
    <div className="space-y-1.5 rounded-xl border border-violet-500/25 bg-violet-500/5 p-2">
      <div className="flex items-center gap-1.5">
        <div className="relative flex flex-1 items-center">
          <Sparkles
            className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-violet-400"
            aria-hidden="true"
          />
          <input
            type="text"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError(null);
              if (successNote) setSuccessNote(null);
            }}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            maxLength={500}
            placeholder={
              !isOnline
                ? t('quickAdd.ai.offlinePlaceholder')
                : speech.isListening
                  ? t('quickAdd.ai.listening')
                  : t('quickAdd.ai.placeholder')
            }
            aria-label={t('quickAdd.ai.inputLabel')}
            className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 py-1.5 pr-2.5 pl-8 text-xs text-slate-100 placeholder:text-slate-500 outline-none focus:border-violet-400 disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>

        {speech.isSupported && (
          <button
            type="button"
            onClick={handleToggleMic}
            disabled={disabled}
            title={speech.isListening ? t('quickAdd.ai.stopMic') : t('quickAdd.ai.startMic')}
            aria-label={speech.isListening ? t('quickAdd.ai.stopMic') : t('quickAdd.ai.startMic')}
            aria-pressed={speech.isListening}
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition disabled:cursor-not-allowed disabled:opacity-50 ${
              speech.isListening
                ? 'animate-pulse border-rose-500/50 bg-rose-500/20 text-rose-300'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-violet-400/50 hover:text-violet-200'
            }`}
          >
            {speech.isListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
          </button>
        )}

        {!isOnline ? (
          <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-[11px] font-medium text-slate-400">
            <WifiOff className="h-3 w-3" aria-hidden="true" />
            {t('quickAdd.ai.offlineBadge')}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => void handleAnalyze()}
            disabled={disabled || text.trim().length < 2}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-violet-500 px-2.5 text-xs font-semibold text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
            {loading ? t('quickAdd.ai.analyzing') : t('quickAdd.ai.analyze')}
          </button>
        )}
      </div>

      {error && (
        <p className="px-1 text-[11px] text-rose-300" role="alert">
          {error}
        </p>
      )}

      {speech.error && !error && (
        <p className="px-1 text-[11px] text-amber-300">
          {t('quickAdd.ai.micError')}
        </p>
      )}

      {!error && (warnings.length > 0 || successNote) && (
        <div className="flex items-start justify-between gap-2 px-1 text-[11px] text-slate-300">
          <div className="flex items-start gap-1.5">
            <Info className="mt-0.5 h-3 w-3 shrink-0 text-violet-300" aria-hidden="true" />
            <span>
              {warnings.length > 0
                ? warnings.map((code) => t(WARNING_LABEL_KEYS[code])).join(' · ')
                : successNote}
            </span>
          </div>
          {typeof remainingToday === 'number' && (
            <span className="shrink-0 font-mono text-[10px] text-slate-400">
              {typeof dailyLimit === 'number'
                ? t('quickAdd.ai.quotaRemainingOf', { remaining: remainingToday, limit: dailyLimit })
                : t('quickAdd.ai.quotaRemaining', { remaining: remainingToday })}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

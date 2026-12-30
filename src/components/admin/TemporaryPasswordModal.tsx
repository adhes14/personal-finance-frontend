import { useState } from 'react';
import { Check, Copy, KeyRound, Mail, MailWarning, X } from 'lucide-react';
import { useI18n } from '../../i18n/I18nContext';
import type { TemporaryPasswordResult } from '../../types/admin';

interface TemporaryPasswordModalProps {
  result: TemporaryPasswordResult;
  isReset?: boolean;
  onClose: () => void;
}

export function TemporaryPasswordModal({
  result,
  isReset = false,
  onClose,
}: TemporaryPasswordModalProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(result.temporary_password);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback selection copy
      const input = document.getElementById('temp-password-value') as HTMLInputElement | null;
      if (input) {
        input.select();
        document.execCommand('copy');
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="temp-password-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 id="temp-password-modal-title" className="text-base font-semibold text-slate-100">
                {isReset ? t('admin.tempModal.resetTitle') : t('admin.tempModal.createdTitle')}
              </h2>
              <p className="text-xs text-slate-400">{result.user.email}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            aria-label={t('common.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
          {t('admin.tempModal.oneTimeWarning')}
        </div>

        <div className="mb-4">
          <label
            htmlFor="temp-password-value"
            className="mb-1.5 block text-xs font-medium text-slate-300"
          >
            {t('admin.tempModal.passwordLabel')}
          </label>
          <div className="flex items-center gap-2">
            <input
              id="temp-password-value"
              type="text"
              readOnly
              value={result.temporary_password}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm font-semibold tracking-wide text-emerald-300 outline-none"
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>{t('admin.tempModal.copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>{t('admin.tempModal.copy')}</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div
          className={`mb-5 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
            result.email_sent
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-slate-700 bg-slate-950/70 text-slate-300'
          }`}
        >
          {result.email_sent ? (
            <>
              <Mail className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <span>{t('admin.tempModal.emailSent')}</span>
            </>
          ) : (
            <>
              <MailWarning className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                {result.smtp_configured
                  ? t('admin.tempModal.emailFailed')
                  : t('admin.tempModal.smtpNotConfigured')}
              </span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400"
        >
          {t('admin.tempModal.done')}
        </button>
      </div>
    </div>
  );
}

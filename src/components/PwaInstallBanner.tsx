import { Download, Share, X } from 'lucide-react';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { useI18n } from '../i18n/I18nContext';

export function PwaInstallBanner() {
  const { canPrompt, showIosHint, promptInstall, dismiss } = usePwaInstall();
  const { t } = useI18n();

  if (!canPrompt && !showIosHint) {
    return null;
  }

  return (
    <div
      role="region"
      aria-label={t('pwa.aria')}
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-100"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {canPrompt ? (
          <Download className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
        ) : (
          <Share className="h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
        )}
        <p className="text-pretty leading-snug">
          {canPrompt ? (
            <>{t('pwa.prompt')}</>
          ) : (
            <>
              {t('pwa.iosHintPrefix')} <strong>{t('pwa.iosShare')}</strong> {t('pwa.iosHintMiddle')}{' '}
              <strong>{t('pwa.iosAddToHome')}</strong>.
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {canPrompt && (
          <button
            type="button"
            onClick={() => void promptInstall()}
            className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            {t('pwa.install')}
          </button>
        )}
        <button
          type="button"
          onClick={dismiss}
          aria-label={t('pwa.dismiss')}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-emerald-200/80 transition hover:bg-emerald-500/15 hover:text-emerald-100"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

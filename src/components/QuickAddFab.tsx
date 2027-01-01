import { useEffect } from 'react';
import { Mic, Plus, Sparkles } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { useI18n } from '../i18n/I18nContext';
import { useAiVoice } from './AiVoiceContext';
import { useQuickAdd } from './QuickAddContext';

export function QuickAddFab() {
  const { user } = useAuth();
  const { openCreate, isOpen: isQuickAddOpen } = useQuickAdd();
  const { open: openAiVoice, isOpen: isAiVoiceOpen } = useAiVoice();
  const { t } = useI18n();

  const showAiFab = Boolean(user?.ai_enabled);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (isQuickAddOpen || isAiVoiceOpen) return;
      if (e.altKey && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault();
        openCreate({ defaultType: 'expense' });
      } else if (showAiFab && e.altKey && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault();
        openAiVoice();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openCreate, openAiVoice, showAiFab, isQuickAddOpen, isAiVoiceOpen]);

  const manualLabel = t('quickAdd.fabAria');
  const aiLabel = t('aiVoice.fabAria');

  return (
    <div
      style={{
        right: 'max(1.25rem, env(safe-area-inset-right, 0px))',
        bottom: 'max(1.25rem, env(safe-area-inset-bottom, 0px))',
      }}
      className="fixed z-30 flex flex-col items-center gap-3"
    >
      {showAiFab && (
        <button
          type="button"
          onClick={openAiVoice}
          aria-label={aiLabel}
          title={aiLabel}
          className="relative flex h-12 w-12 items-center justify-center rounded-full bg-violet-500 text-white shadow-lg shadow-violet-950/60 transition hover:scale-105 hover:bg-violet-400 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-300"
        >
          <Mic className="h-5 w-5 stroke-[2.25]" aria-hidden="true" />
          <Sparkles
            className="absolute top-1.5 right-1.5 h-3 w-3 text-violet-100"
            aria-hidden="true"
          />
        </button>
      )}

      <button
        type="button"
        onClick={() => openCreate({ defaultType: 'expense' })}
        aria-label={manualLabel}
        title={manualLabel}
        className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-950/60 transition hover:scale-105 hover:bg-emerald-400 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300"
      >
        <Plus className="h-6 w-6 stroke-[2.5]" />
      </button>
    </div>
  );
}

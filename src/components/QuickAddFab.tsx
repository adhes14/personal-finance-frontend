import { useEffect } from 'react';
import { Plus } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { useQuickAdd } from './QuickAddContext';

export function QuickAddFab() {
  const { openCreate, isOpen } = useQuickAdd();
  const { t } = useI18n();

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.altKey && (e.key === 'n' || e.key === 'N') && !isOpen) {
        e.preventDefault();
        openCreate({ defaultType: 'expense' });
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openCreate, isOpen]);

  const label = t('quickAdd.fabAria');

  return (
    <button
      type="button"
      onClick={() => openCreate({ defaultType: 'expense' })}
      aria-label={label}
      title={label}
      style={{
        right: 'max(1.25rem, env(safe-area-inset-right, 0px))',
        bottom: 'max(1.25rem, env(safe-area-inset-bottom, 0px))',
      }}
      className="fixed z-30 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-950/60 transition hover:scale-105 hover:bg-emerald-400 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-300"
    >
      <Plus className="h-6 w-6 stroke-[2.5]" />
    </button>
  );
}

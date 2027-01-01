import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { db } from '../db/database';
import { useI18n } from '../i18n/I18nContext';
import { useQuickAdd } from './QuickAddContext';
import { TransactionForm } from './TransactionForm';

export function QuickAddTransactionModal() {
  const { user } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const baseCurrency = user?.base_currency ?? 'USD';
  const { isOpen, defaultType, editingTransaction, defaultDate, defaultAccountId, close } =
    useQuickAdd();

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [openCounter, setOpenCounter] = useState(0);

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

  const activeAccounts = useMemo(() => {
    const includedIds = new Set<string>();
    if (editingTransaction) {
      includedIds.add(editingTransaction.account_id);
      if (editingTransaction.to_account_id) includedIds.add(editingTransaction.to_account_id);
    }
    return accounts
      .filter((a) => !a.is_archived || includedIds.has(a.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [accounts, editingTransaction]);

  // Sync native <dialog> open/close state with React context
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen) {
      setOpenCounter((c) => c + 1);
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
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

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="quick-add-title"
      onClose={close}
      {...({ closedby: 'any' } as Record<string, unknown>)}
      className="m-auto w-[min(94vw,32rem)] rounded-2xl border border-slate-800 bg-slate-900 p-0 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
        <div>
          <h1 id="quick-add-title" className="text-base font-semibold text-slate-100">
            {editingTransaction ? t('quickAdd.editTitle') : t('quickAdd.createTitle')}
          </h1>
          <p className="text-xs text-slate-400">{t('quickAdd.subtitle')}</p>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label={t('common.closeModal')}
          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {activeAccounts.length === 0 ? (
        <div className="space-y-4 p-5 text-center">
          <p className="text-sm text-slate-300">{t('quickAdd.noAccounts')}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                close();
                navigate('/accounts');
              }}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              {t('quickAdd.goToAccounts')}
            </button>
            <button
              type="button"
              onClick={close}
              className="rounded-lg bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      ) : user ? (
        <div className="p-5">
          <TransactionForm
            userId={user.id}
            baseCurrency={baseCurrency}
            accounts={accounts}
            categories={categories}
            exchangeRates={exchangeRates}
            transactions={transactions}
            annualPlans={annualPlans}
            editingTransaction={editingTransaction}
            defaultType={defaultType}
            defaultDate={defaultDate}
            defaultAccountId={defaultAccountId}
            resetSignal={openCounter}
            autoFocusAmount={isOpen}
            submitLabel={editingTransaction ? t('common.saveChanges') : t('quickAdd.logTransaction')}
            secondaryLabel={t('common.cancel')}
            onSecondaryAction={close}
            onSaved={close}
          />
        </div>
      ) : null}
    </dialog>
  );
}

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Transaction } from '../types/domain';

export type QuickAddDefaultType = 'expense' | 'income' | 'transfer';

interface QuickAddState {
  isOpen: boolean;
  defaultType: QuickAddDefaultType;
  editingTransaction: Transaction | null;
  defaultDate?: string;
  defaultAccountId?: string;
}

interface QuickAddContextValue extends QuickAddState {
  openCreate: (options?: {
    defaultType?: QuickAddDefaultType;
    defaultDate?: string;
    defaultAccountId?: string;
  }) => void;
  openEdit: (tx: Transaction) => void;
  close: () => void;
}

const QuickAddContext = createContext<QuickAddContextValue | null>(null);

export function QuickAddProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<QuickAddState>({
    isOpen: false,
    defaultType: 'expense',
    editingTransaction: null,
  });

  const openCreate = useCallback(
    (options?: {
      defaultType?: QuickAddDefaultType;
      defaultDate?: string;
      defaultAccountId?: string;
    }) => {
      setState({
        isOpen: true,
        defaultType: options?.defaultType ?? 'expense',
        editingTransaction: null,
        defaultDate: options?.defaultDate,
        defaultAccountId: options?.defaultAccountId,
      });
    },
    [],
  );

  const openEdit = useCallback((tx: Transaction) => {
    const type: QuickAddDefaultType =
      tx.type === 'income' || tx.type === 'transfer' ? tx.type : 'expense';
    setState({
      isOpen: true,
      defaultType: type,
      editingTransaction: tx,
    });
  }, []);

  const close = useCallback(() => {
    setState((prev) => ({
      ...prev,
      isOpen: false,
      editingTransaction: null,
    }));
  }, []);

  const value = useMemo<QuickAddContextValue>(
    () => ({
      ...state,
      openCreate,
      openEdit,
      close,
    }),
    [state, openCreate, openEdit, close],
  );

  return <QuickAddContext.Provider value={value}>{children}</QuickAddContext.Provider>;
}

export function useQuickAdd(): QuickAddContextValue {
  const ctx = useContext(QuickAddContext);
  if (!ctx) {
    throw new Error('useQuickAdd must be used inside QuickAddProvider');
  }
  return ctx;
}

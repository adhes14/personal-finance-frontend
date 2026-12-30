import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AlertTriangle, Archive, X } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning';
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmDialogContext = createContext<ConfirmFn | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null);

  const [state, setState] = useState<ConfirmOptions | null>(null);

  const settle = useCallback((confirmed: boolean) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setState(null);
    if (resolve) resolve(confirmed);
  }, []);

  const confirm = useCallback<ConfirmFn>((options) => {
    if (resolverRef.current) {
      resolverRef.current(false);
      resolverRef.current = null;
    }
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setState(options);
    });
  }, []);

  // Open/close native <dialog> in sync with active confirmation request
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (state) {
      if (!dialog.open) {
        dialog.returnValue = '';
        dialog.showModal();
      }
      requestAnimationFrame(() => cancelBtnRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [state]);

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
        dialog.close('cancel');
      }
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  // Cleanup any pending promise on unmount
  useEffect(() => {
    return () => {
      if (resolverRef.current) {
        resolverRef.current(false);
        resolverRef.current = null;
      }
    };
  }, []);

  const handleClose = useCallback(() => {
    const dialog = dialogRef.current;
    const returnValue = dialog?.returnValue ?? '';
    if (dialog) {
      dialog.returnValue = '';
    }
    settle(returnValue === 'confirm');
  }, [settle]);

  const variant = state?.variant ?? 'danger';
  const isWarning = variant === 'warning';

  const contextValue = useMemo(() => confirm, [confirm]);

  return (
    <ConfirmDialogContext.Provider value={contextValue}>
      {children}
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        aria-describedby={descId}
        onClose={handleClose}
        {...({ closedby: 'any' } as Record<string, unknown>)}
        className="m-auto w-[min(92vw,26rem)] rounded-2xl border border-slate-800 bg-slate-900 p-0 text-slate-100 shadow-2xl"
      >
        {state && (
          <div className="space-y-4 p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div
                  className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                    isWarning
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                      : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                  }`}
                >
                  {isWarning ? (
                    <Archive className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0">
                  <h1 id={titleId} className="text-sm font-semibold text-slate-100">
                    {state.title}
                  </h1>
                  <p id={descId} className="mt-1 text-xs leading-relaxed text-slate-400">
                    {state.message}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => dialogRef.current?.close('cancel')}
                aria-label={t('common.closeModal')}
                className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form method="dialog" className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
              <button
                ref={cancelBtnRef}
                type="submit"
                value="cancel"
                autoFocus
                className="rounded-lg border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-500"
              >
                {state.cancelLabel ?? t('common.cancel')}
              </button>
              <button
                type="submit"
                value="confirm"
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-slate-950 transition focus:outline-none focus:ring-2 ${
                  isWarning
                    ? 'bg-amber-400 hover:bg-amber-300 focus:ring-amber-300'
                    : 'bg-rose-500 hover:bg-rose-400 focus:ring-rose-400'
                }`}
              >
                {state.confirmLabel ?? t('common.confirm')}
              </button>
            </form>
          </div>
        )}
      </dialog>
    </ConfirmDialogContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmDialogContext);
  if (!ctx) {
    throw new Error('useConfirm must be used within ConfirmProvider');
  }
  return ctx;
}

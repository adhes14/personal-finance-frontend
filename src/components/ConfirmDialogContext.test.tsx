import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nContext';
import { ConfirmProvider, useConfirm, type ConfirmOptions } from './ConfirmDialogContext';

beforeAll(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.open = true;
    };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function close(returnValue?: string) {
      if (returnValue !== undefined) {
        this.returnValue = returnValue;
      }
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
  }
});

function Trigger({
  options,
  onResult,
}: {
  options: ConfirmOptions;
  onResult: (value: boolean) => void;
}) {
  const confirm = useConfirm();
  return (
    <button
      type="button"
      onClick={() => {
        void confirm(options).then(onResult);
      }}
    >
      Open Confirm
    </button>
  );
}

describe('ConfirmDialogContext', () => {
  it('resolves true when confirm button is clicked', async () => {
    let result: boolean | null = null;
    render(
      <I18nProvider>
        <ConfirmProvider>
          <Trigger
            options={{
              title: 'Delete transaction?',
              message: 'This action cannot be undone.',
              confirmLabel: 'Delete',
              cancelLabel: 'Keep',
              variant: 'danger',
            }}
            onResult={(v) => {
              result = v;
            }}
          />
        </ConfirmProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open Confirm' }));
    expect(await screen.findByText('Delete transaction?')).toBeTruthy();
    expect(screen.getByText('This action cannot be undone.')).toBeTruthy();

    const dialog = document.querySelector('dialog')!;
    act(() => {
      dialog.close('confirm');
    });

    await waitFor(() => {
      expect(result).toBe(true);
    });
    expect(dialog.returnValue).toBe('');
  });

  it('resolves false when dismissed or cancelled with warning variant', async () => {
    let result: boolean | null = null;
    render(
      <I18nProvider>
        <ConfirmProvider>
          <Trigger
            options={{
              title: 'Archive account?',
              message: 'History will be preserved.',
              confirmLabel: 'Archive',
              cancelLabel: 'Cancel',
              variant: 'warning',
            }}
            onResult={(v) => {
              result = v;
            }}
          />
        </ConfirmProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open Confirm' }));
    expect(await screen.findByText('Archive account?')).toBeTruthy();

    const confirmBtn = screen.getByRole('button', { name: 'Archive' });
    expect(confirmBtn.className).toContain('bg-amber-400');

    const dialog = document.querySelector('dialog')!;
    act(() => {
      dialog.close('cancel');
    });

    await waitFor(() => {
      expect(result).toBe(false);
    });
  });

  it('resolves false when dialog is closed without a return value (e.g. Esc)', async () => {
    let result: boolean | null = null;
    render(
      <I18nProvider>
        <ConfirmProvider>
          <Trigger
            options={{
              title: 'Delete rate?',
              message: 'Are you sure?',
            }}
            onResult={(v) => {
              result = v;
            }}
          />
        </ConfirmProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open Confirm' }));
    expect(await screen.findByText('Delete rate?')).toBeTruthy();

    const dialog = document.querySelector('dialog')!;
    dialog.returnValue = '';
    act(() => {
      dialog.close();
    });

    await waitFor(() => {
      expect(result).toBe(false);
    });
  });
});

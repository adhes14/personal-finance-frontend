import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '../i18n/I18nContext';
import type { AccountSelectGroup } from '../domain/transactions';
import { AccountCombobox } from './AccountCombobox';

const groups: AccountSelectGroup[] = [
  {
    type: 'cash',
    typeLabel: 'Cash',
    options: [
      {
        id: 'acc-wallet',
        name: 'Billetera',
        type: 'cash',
        currencyUnit: 'BOB',
        label: 'Billetera (BOB)',
        isArchived: false,
      },
    ],
  },
  {
    type: 'bank',
    typeLabel: 'Bank',
    options: [
      {
        id: 'acc-union',
        name: 'Banco Unión',
        type: 'bank',
        currencyUnit: 'BOB',
        label: 'Banco Unión (BOB)',
        isArchived: false,
      },
      {
        id: 'acc-usd',
        name: 'Mercantil USD',
        type: 'bank',
        currencyUnit: 'USD',
        label: 'Mercantil USD (USD)',
        isArchived: false,
      },
    ],
  },
  {
    type: 'savings',
    typeLabel: 'Savings',
    options: [
      {
        id: 'acc-sav',
        name: 'Fondo Emergencia',
        type: 'savings',
        currencyUnit: 'USD',
        label: 'Fondo Emergencia (USD)',
        isArchived: false,
      },
    ],
  },
  {
    type: 'debt',
    typeLabel: 'Debt / Credit',
    options: [
      {
        id: 'acc-card',
        name: 'Visa',
        type: 'debt',
        currencyUnit: 'BOB',
        label: 'Visa (BOB)',
        isArchived: false,
      },
    ],
  },
];

describe('AccountCombobox', () => {
  it('renders groups in provided order and filters by name without accents, currency, or group label', () => {
    const onChange = vi.fn();
    render(
      <I18nProvider>
        <AccountCombobox
          id="test-acc"
          groups={groups}
          value=""
          onChange={onChange}
          placeholder="Select account"
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole('combobox');
    fireEvent.click(trigger);

    const groupEls = screen.getAllByRole('group');
    expect(groupEls.map((g) => g.getAttribute('aria-label'))).toEqual([
      'Cash',
      'Bank',
      'Savings',
      'Debt / Credit',
    ]);

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(5);

    // Accent-insensitive search by account name
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'union' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option').textContent).toContain('Banco Unión (BOB)');

    // Search by currency unit
    fireEvent.change(search, { target: { value: 'usd' } });
    expect(screen.getAllByRole('option')).toHaveLength(2);

    // Search by group label
    fireEvent.change(search, { target: { value: 'savings' } });
    const filtered = screen.getAllByRole('option');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].textContent).toContain('Fondo Emergencia (USD)');

    fireEvent.click(filtered[0]);
    expect(onChange).toHaveBeenCalledWith('acc-sav');
  });

  it('supports keyboard navigation (ArrowDown + Enter) and Escape to close', () => {
    const onChange = vi.fn();
    render(
      <I18nProvider>
        <AccountCombobox
          id="test-acc-kb"
          groups={groups}
          value="acc-wallet"
          onChange={onChange}
          placeholder="Select account"
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole('combobox');
    fireEvent.click(trigger);
    const search = screen.getByRole('searchbox');

    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('acc-union');

    // Reopen and close with Escape
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

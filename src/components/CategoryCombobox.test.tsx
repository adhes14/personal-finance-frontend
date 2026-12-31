import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '../i18n/I18nContext';
import type { CategorySelectGroup } from '../domain/transactions';
import { CategoryCombobox } from './CategoryCombobox';

const groups: CategorySelectGroup[] = [
  {
    parentId: 'p-food',
    parentName: 'Alimentación',
    isArchived: false,
    options: [
      {
        id: 'c-groceries',
        name: 'Supermercado',
        parentId: 'p-food',
        parentName: 'Alimentación',
        label: 'Alimentación → Supermercado',
        type: 'expense',
        isSubcategory: true,
        isArchived: false,
      },
      {
        id: 'c-restaurants',
        name: 'Restaurantes y cafés',
        parentId: 'p-food',
        parentName: 'Alimentación',
        label: 'Alimentación → Restaurantes y cafés',
        type: 'expense',
        isSubcategory: true,
        isArchived: false,
      },
    ],
  },
  {
    parentId: 'p-edu',
    parentName: 'Educación',
    isArchived: false,
    options: [
      {
        id: 'c-edu',
        name: 'Educación',
        parentId: 'p-edu',
        parentName: 'Educación',
        label: 'Educación',
        type: 'expense',
        isSubcategory: true,
        isArchived: false,
      },
    ],
  },
];

describe('CategoryCombobox', () => {
  it('groups subcategories under non-selectable parent headers and filters without accents', () => {
    const onChange = vi.fn();
    render(
      <I18nProvider>
        <CategoryCombobox
          id="test-cat"
          groups={groups}
          value=""
          onChange={onChange}
          placeholder="Select category"
        />
      </I18nProvider>,
    );

    const trigger = screen.getByRole('combobox');
    fireEvent.click(trigger);

    // Only subcategories are selectable options
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(screen.getByText('Alimentación')).toBeTruthy();

    // Accent-insensitive search by parent name returns all children in that group
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'educacion' } });
    const filtered = screen.getAllByRole('option');
    expect(filtered).toHaveLength(1);
    expect(filtered[0].textContent).toContain('Educación');

    fireEvent.click(filtered[0]);
    expect(onChange).toHaveBeenCalledWith('c-edu');
  });

  it('supports keyboard navigation (ArrowDown + Enter) and clearing when allowEmpty is set', () => {
    const onChange = vi.fn();
    render(
      <I18nProvider>
        <CategoryCombobox
          id="test-cat-kb"
          groups={groups}
          value="c-groceries"
          onChange={onChange}
          allowEmpty
          emptyLabel="None"
          placeholder="Select category"
        />
      </I18nProvider>,
    );

    // Clear button works
    const clearBtn = screen.getByRole('button', { name: /clear|limpiar|cancella/i });
    fireEvent.click(clearBtn);
    expect(onChange).toHaveBeenCalledWith('');

    // Open and pick second item via keyboard
    const trigger = screen.getByRole('combobox');
    fireEvent.click(trigger);
    const search = screen.getByRole('searchbox');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('c-restaurants');
  });
});

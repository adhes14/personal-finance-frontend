import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { CategorySelectGroup, CategorySelectOption } from '../domain/transactions';
import { useI18n } from '../i18n/I18nContext';

interface CategoryComboboxProps {
  id: string;
  groups: CategorySelectGroup[];
  value: string;
  onChange: (categoryId: string) => void;
  placeholder: string;
  allowEmpty?: boolean;
  emptyLabel?: string;
  required?: boolean;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
}

function normalizeSearch(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLowerCase();
}

export function CategoryCombobox({
  id,
  groups,
  value,
  onChange,
  placeholder,
  allowEmpty = false,
  emptyLabel,
  required = false,
  disabled = false,
  compact = false,
  className = '',
}: CategoryComboboxProps) {
  const { t } = useI18n();
  const generatedId = useId();
  const listboxId = `${id}-listbox-${generatedId}`;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [openUpward, setOpenUpward] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const selectedOption = useMemo<CategorySelectOption | null>(() => {
    if (!value) return null;
    for (const g of groups) {
      const found = g.options.find((opt) => opt.id === value);
      if (found) return found;
    }
    return null;
  }, [groups, value]);

  const filteredGroups = useMemo<CategorySelectGroup[]>(() => {
    const q = normalizeSearch(query);
    if (!q) return groups;

    const result: CategorySelectGroup[] = [];
    for (const group of groups) {
      const parentMatches = normalizeSearch(group.parentName).includes(q);
      if (parentMatches) {
        result.push(group);
        continue;
      }
      const matchingOptions = group.options.filter(
        (opt) =>
          normalizeSearch(opt.name).includes(q) || normalizeSearch(opt.label).includes(q),
      );
      if (matchingOptions.length > 0) {
        result.push({ ...group, options: matchingOptions });
      }
    }
    return result;
  }, [groups, query]);

  const flatSelectable = useMemo<Array<{ id: string; isEmpty?: boolean }>>(() => {
    const items: Array<{ id: string; isEmpty?: boolean }> = [];
    if (allowEmpty && !normalizeSearch(query)) {
      items.push({ id: '', isEmpty: true });
    }
    for (const g of filteredGroups) {
      for (const opt of g.options) {
        items.push({ id: opt.id });
      }
    }
    return items;
  }, [allowEmpty, filteredGroups, query]);

  useEffect(() => {
    if (!isOpen) return;

    // Flip upward when there isn't enough room below inside viewport or parent dialog.
    const trigger = triggerRef.current;
    if (trigger) {
      const rect = trigger.getBoundingClientRect();
      const dialog = trigger.closest('dialog');
      const boundaryBottom = dialog
        ? Math.min(window.innerHeight, dialog.getBoundingClientRect().bottom)
        : window.innerHeight;
      const boundaryTop = dialog
        ? Math.max(0, dialog.getBoundingClientRect().top)
        : 0;
      const spaceBelow = boundaryBottom - rect.bottom;
      const spaceAbove = rect.top - boundaryTop;
      setOpenUpward(spaceBelow < 260 && spaceAbove > spaceBelow);
    }

    const currentIdx = flatSelectable.findIndex((item) => item.id === value);
    setActiveIndex(currentIdx >= 0 ? currentIdx : 0);

    const frame = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });

    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setQuery('');
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [isOpen]);

  // Keep activeIndex in bounds as search query filters the list.
  useEffect(() => {
    if (!isOpen) return;
    setActiveIndex((prev) => {
      if (flatSelectable.length === 0) return -1;
      if (prev < 0 || prev >= flatSelectable.length) return 0;
      return prev;
    });
  }, [flatSelectable.length, isOpen]);

  useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    const activeItem = flatSelectable[activeIndex];
    if (!activeItem) return;
    const el = optionRefs.current.get(activeItem.id || '__empty__');
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, flatSelectable, isOpen]);

  function openMenu() {
    if (disabled) return;
    setQuery('');
    setIsOpen(true);
  }

  function closeMenu(restoreFocus = false) {
    setIsOpen(false);
    setQuery('');
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }

  function selectOption(categoryId: string) {
    onChange(categoryId);
    closeMenu(true);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(true);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatSelectable.length === 0) return;
      setActiveIndex((prev) => (prev + 1) % flatSelectable.length);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatSelectable.length === 0) return;
      setActiveIndex((prev) => (prev - 1 + flatSelectable.length) % flatSelectable.length);
      return;
    }

    if (e.key === 'Home') {
      e.preventDefault();
      if (flatSelectable.length > 0) setActiveIndex(0);
      return;
    }

    if (e.key === 'End') {
      e.preventDefault();
      if (flatSelectable.length > 0) setActiveIndex(flatSelectable.length - 1);
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIndex >= 0 && flatSelectable[activeIndex]) {
        selectOption(flatSelectable[activeIndex].id);
      }
      return;
    }

    if (e.key === 'Tab') {
      closeMenu(false);
    }
  }

  const archivedSuffix = ` ${t('common.archivedParen')}`;
  const activeOptionKey =
    isOpen && activeIndex >= 0 && flatSelectable[activeIndex]
      ? `${listboxId}-opt-${flatSelectable[activeIndex].id || 'empty'}`
      : undefined;

  let optionCursor = 0;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      {required && (
        <input
          tabIndex={-1}
          aria-hidden="true"
          required
          value={value}
          onChange={() => {}}
          onInvalid={(e) => {
            e.preventDefault();
            triggerRef.current?.focus();
            openMenu();
          }}
          className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
        />
      )}

      <div className="relative flex items-center">
        <button
          ref={triggerRef}
          id={id}
          type="button"
          role="combobox"
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          aria-controls={listboxId}
          aria-required={required || undefined}
          disabled={disabled}
          onClick={() => (isOpen ? closeMenu(false) : openMenu())}
          onKeyDown={handleKeyDown}
          className={`flex w-full items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-950 text-left text-slate-100 outline-none transition focus-visible:border-emerald-500 focus-visible:ring-1 focus-visible:ring-emerald-500/40 disabled:cursor-not-allowed disabled:opacity-60 ${
            compact ? 'px-2.5 py-2 text-xs' : 'px-3 py-2 text-sm'
          } ${isOpen ? 'border-emerald-500' : 'hover:border-slate-600'}`}
        >
          <span className={`min-w-0 truncate ${selectedOption ? 'text-slate-100' : 'text-slate-400'}`}>
            {selectedOption ? selectedOption.label : allowEmpty && emptyLabel ? emptyLabel : placeholder}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            <ChevronDown
              className={`h-4 w-4 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </span>
        </button>

        {allowEmpty && value && !disabled && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
              triggerRef.current?.focus();
            }}
            aria-label={t('categoryCombobox.clear')}
            title={t('categoryCombobox.clear')}
            className="absolute right-8 rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      {isOpen && (
        <div
          className={`absolute left-0 right-0 z-50 overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl ${
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          }`}
        >
          <div className="border-b border-slate-800 p-2">
            <div className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t('categoryCombobox.searchPlaceholder')}
                aria-label={t('categoryCombobox.searchAria')}
                aria-controls={listboxId}
                aria-activedescendant={activeOptionKey}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-base text-slate-100 placeholder-slate-500 outline-none focus:border-emerald-500 sm:text-xs"
              />
            </div>
          </div>

          <div
            id={listboxId}
            role="listbox"
            className="max-h-60 overflow-y-auto overscroll-contain py-1"
          >
            {allowEmpty && !normalizeSearch(query) && (() => {
              const myIdx = optionCursor++;
              const isActive = myIdx === activeIndex;
              const isSelected = value === '';
              return (
                <button
                  key="__empty__"
                  ref={(el) => {
                    if (el) optionRefs.current.set('__empty__', el);
                    else optionRefs.current.delete('__empty__');
                  }}
                  id={`${listboxId}-opt-empty`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActiveIndex(myIdx)}
                  onClick={() => selectOption('')}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition ${
                    isActive ? 'bg-emerald-500/15 text-emerald-200' : 'text-slate-400 hover:bg-slate-800/70'
                  }`}
                >
                  <span className="truncate">{emptyLabel ?? placeholder}</span>
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />}
                </button>
              );
            })()}

            {filteredGroups.length === 0 ? (
              <p className="px-3 py-4 text-center text-xs text-slate-400">
                {t('categoryCombobox.noResults')}
              </p>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.parentId} role="group" aria-label={group.parentName} className="mt-1 first:mt-0">
                  <div
                    role="presentation"
                    className="sticky top-0 z-10 border-y border-slate-800/60 bg-slate-900/95 px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 backdrop-blur"
                  >
                    {group.parentName}
                  </div>
                  {group.options.map((opt) => {
                    const myIdx = optionCursor++;
                    const isActive = myIdx === activeIndex;
                    const isSelected = value === opt.id;
                    const displayName = opt.isArchived ? `${opt.name}${archivedSuffix}` : opt.name;
                    return (
                      <button
                        key={opt.id}
                        ref={(el) => {
                          if (el) optionRefs.current.set(opt.id, el);
                          else optionRefs.current.delete(opt.id);
                        }}
                        id={`${listboxId}-opt-${opt.id}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setActiveIndex(myIdx)}
                        onClick={() => selectOption(opt.id)}
                        className={`flex w-full items-center justify-between gap-2 py-1.5 pl-5 pr-3 text-left text-xs transition ${
                          isActive
                            ? 'bg-emerald-500/15 text-emerald-200'
                            : isSelected
                              ? 'bg-slate-800/60 text-slate-100'
                              : 'text-slate-200 hover:bg-slate-800/70'
                        }`}
                      >
                        <span className="min-w-0 truncate">{displayName}</span>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

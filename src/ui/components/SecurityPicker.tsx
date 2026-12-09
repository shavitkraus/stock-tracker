// The one security picker (spec §7.7): searches name or ticker as you type, shows
// "TICKER — Name", options alphabetical. Callers pass the allowed securities (e.g. only those
// held in an account) and may add extra info per option (average price, available quantity).
import { ChevronDown, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { SecurityRow } from '../../services/appData';
import { cx } from './ui';

export interface SecurityPickerProps {
  securities: readonly SecurityRow[];
  value: number | null;
  onChange: (id: number | null) => void;
  /** Extra text next to an option. */
  extra?: (s: SecurityRow) => ReactNode;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  autoFocus?: boolean;
  'aria-describedby'?: string;
}

const collator = new Intl.Collator(['he', 'en'], { sensitivity: 'base' });

export function matchesSecurity(s: Pick<SecurityRow, 'ticker' | 'name'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return s.ticker.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
}

export function SecurityPicker({ securities, value, onChange, extra, id, placeholder, disabled, invalid, autoFocus, ...aria }: SecurityPickerProps) {
  const { t } = useTranslation();
  const listId = useId();
  const selected = securities.find((s) => s.id === value) ?? null;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const options = useMemo(() => {
    const sorted = [...securities].sort((a, b) => collator.compare(a.name, b.name));
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    // Exact ticker first, then ticker prefix, then the rest.
    const rank = (s: SecurityRow) => (s.ticker.toLowerCase() === q ? 0 : s.ticker.toLowerCase().startsWith(q) ? 1 : 2);
    return sorted.filter((s) => matchesSecurity(s, q)).sort((a, b) => rank(a) - rank(b));
  }, [securities, query]);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  function choose(s: SecurityRow) {
    onChange(s.id);
    setQuery('');
    setOpen(false);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, options.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      if (open && options[active]) {
        e.preventDefault();
        choose(options[active]);
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
      setQuery('');
    }
  }

  const shown = open ? query : selected ? `${selected.ticker} — ${selected.name}` : '';

  return (
    <div ref={rootRef} className="relative">
      <input
        ref={inputRef}
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-invalid={invalid}
        aria-describedby={aria['aria-describedby']}
        autoComplete="off"
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={placeholder ?? t('filter.search')}
        className={cx(
          'min-h-11 w-full rounded-md border border-slate-300 bg-white ps-3 pe-16 text-sm focus:border-petrol-500 focus:ring-2 focus:ring-petrol-200 focus:outline-none disabled:bg-slate-100',
          invalid && 'border-red-500',
        )}
        value={shown}
        onFocus={() => {
          setOpen(true);
          setActive(0);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        data-testid="security-picker"
      />
      <div className="absolute inset-y-0 end-1 flex items-center">
        {selected && !disabled && (
          <button
            type="button"
            className="inline-flex size-8 items-center justify-center rounded text-slate-500 hover:bg-slate-100"
            aria-label={t('filter.clear')}
            onClick={() => {
              onChange(null);
              setQuery('');
              inputRef.current?.focus();
            }}
          >
            <X className="size-4" />
          </button>
        )}
        <ChevronDown className="pointer-events-none size-4 text-slate-400" />
      </div>
      {open && !disabled && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-md border border-line bg-white py-1 shadow-float"
        >
          {options.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">{t('table.empty')}</li>}
          {options.map((s, i) => (
            <li
              key={s.id}
              role="option"
              aria-selected={s.id === value}
              className={cx('flex min-h-10 cursor-pointer items-center justify-between gap-3 px-3 py-1.5 text-sm', i === active && 'bg-petrol-50')}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(s);
              }}
            >
              <span>
                <bdi dir="ltr" className="font-medium">
                  {s.ticker}
                </bdi>{' '}
                — {s.name}
              </span>
              {extra && <span className="text-xs text-slate-500">{extra(s)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Page count and previous/next/jump controls, shown above tables (spec §7.3).
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from './ui';

export function Pager({ page, pages, count, onPage }: { page: number; pages: number; count: number; onPage: (page: number) => void }) {
  const { t, i18n } = useTranslation();
  const rtl = i18n.language === 'he';
  // In RTL "previous" points right.
  const Prev = rtl ? ChevronRight : ChevronLeft;
  const Next = rtl ? ChevronLeft : ChevronRight;
  const First = rtl ? ChevronLast : ChevronFirst;
  const Last = rtl ? ChevronFirst : ChevronLast;
  return (
    <nav className="flex flex-wrap items-center gap-1 text-sm text-slate-600" aria-label={t('pager.jump')}>
      <IconButton label={t('pager.first')} disabled={page === 0} onClick={() => onPage(0)}>
        <First className="size-4" />
      </IconButton>
      <IconButton label={t('pager.prev')} disabled={page === 0} onClick={() => onPage(page - 1)}>
        <Prev className="size-4" />
      </IconButton>
      <label className="inline-flex items-center gap-1">
        <span className="sr-only">{t('pager.jump')}</span>
        <select
          className="tabular min-h-11 rounded-md border border-line bg-white px-1.5 hover:border-slate-300 md:min-h-9"
          value={page}
          onChange={(e) => onPage(Number(e.target.value))}
          data-testid="pager-select"
        >
          {Array.from({ length: pages }, (_, i) => (
            <option key={i} value={i}>
              {i + 1}
            </option>
          ))}
        </select>
      </label>
      <span className="tabular">{t('pager.page', { page: page + 1, pages })}</span>
      <IconButton label={t('pager.next')} disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>
        <Next className="size-4" />
      </IconButton>
      <IconButton label={t('pager.last')} disabled={page >= pages - 1} onClick={() => onPage(pages - 1)}>
        <Last className="size-4" />
      </IconButton>
      <span className="tabular ms-2 text-slate-500">{t('pager.rows', { count })}</span>
    </nav>
  );
}

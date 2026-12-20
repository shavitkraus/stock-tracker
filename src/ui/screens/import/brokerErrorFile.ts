// The error file of a broker import (SPEC_ADDENDUM §M): every row that was not loaded, as in the
// broker's file, with the reason and what to do. Sheet 1 needs handling by hand; sheet 2 does not.
import type { TFunction } from 'i18next';
import { BROKER_COLUMNS, type BrokerPlan, type BrokerPlanRow } from '../../../services/import/brokerCsv';
import { parseNumberCell } from '../../../services/import/csv';
import type { ExportCell, ExportSheet } from '../../export/excel';

const NUMERIC = new Set(['quantity', 'price', 'gross', 'commission', 'net']);

export function reasonText(t: TFunction, r: Pick<BrokerPlanRow, 'reason' | 'available'>): string {
  return r.reason ? t(`import:reason.${r.reason}`, { available: r.available ?? 0 }) : '';
}

export function brokerErrorSheets(plan: BrokerPlan, t: TFunction, rtl: boolean): ExportSheet[] {
  const columns = [
    { header: t('import:col.line'), format: '0' },
    ...BROKER_COLUMNS.map((c) => ({ header: t(`import:broker.col.${c}`), format: NUMERIC.has(c) ? '#,##0.00####' : undefined })),
    { header: t('import:broker.col.reason') },
    { header: t('import:broker.col.todo') },
  ];
  const toRow = (r: BrokerPlanRow): ExportCell[] => [
    r.line,
    ...BROKER_COLUMNS.map((c): ExportCell => {
      const v = r.file[c];
      if (c === 'date') return { date: v };
      return NUMERIC.has(c) ? (parseNumberCell(v) ?? v) : v;
    }),
    reasonText(t, r),
    r.status === 'error' ? t(`import:broker.todo.${r.reason}`, { defaultValue: t('import:broker.todo.default') }) : t('import:broker.todo.none'),
  ];
  const sheet = (name: string, rows: BrokerPlanRow[]): ExportSheet => ({ name, columns, rows: rows.map(toRow), rtl });
  const out = [sheet(t('import:broker.sheetErrors'), plan.rows.filter((r) => r.status === 'error'))];
  const rest = plan.rows.filter((r) => r.status !== 'error' && r.status !== 'ready');
  if (rest.length) out.push(sheet(t('import:broker.sheetOther'), rest));
  return out;
}

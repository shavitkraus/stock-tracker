// Raw values in the Data area: always left-to-right (raw data, SQL-ish text), NULL marked as such,
// foreign keys as links to the referenced row.
import { useTranslation } from 'react-i18next';
import type { Row, SqlValue } from '../../../../db/protocol';
import type { ColumnInfo, ForeignKeyTarget } from '../../../../services/dataArea';
import { rawText } from '../dataExport';

/** Router state of a jump to a referenced row. */
export interface FocusState {
  focus?: { column: string; value: SqlValue; row: Row };
}

export const MAX_CELL_CHARS = 80;

export function NullMark() {
  const { t } = useTranslation('dataArea');
  return <span className="text-slate-400 italic">{t('tables.null')}</span>;
}

/** One grid cell. A foreign key value is a button that opens the referenced row. */
export function CellValue({
  value,
  column,
  onJump,
  linkLabel,
}: {
  value: SqlValue | undefined;
  column: ColumnInfo | undefined;
  onJump?: () => void;
  /** Name of the row a foreign key points to (e.g. the underlying of an option). */
  linkLabel?: string;
}) {
  const { t } = useTranslation('dataArea');
  if (value === null || value === undefined) return <NullMark />;
  const text = rawText(value);
  const oneLine = text.replace(/\s*\n\s*/g, ' ⏎ ');
  const short = oneLine.length > MAX_CELL_CHARS ? `${oneLine.slice(0, MAX_CELL_CHARS)}…` : oneLine;
  if (column?.references && onJump) {
    return (
      <button
        type="button"
        className="min-h-9 rounded px-1 text-petrol-700 underline underline-offset-2 hover:bg-petrol-50 focus-visible:outline-2 focus-visible:outline-petrol"
        onClick={onJump}
        title={t('tables.fkJump', { table: column.references.table, value: text })}
      >
        <bdi dir="ltr">{short}</bdi>
        {linkLabel && (
          <>
            {' · '}
            <bdi>{linkLabel}</bdi>
          </>
        )}
      </button>
    );
  }
  return (
    <bdi dir="ltr" title={short !== text ? text : undefined} className="font-mono text-[13px]">
      {short}
    </bdi>
  );
}

/** The router target of a resolved foreign key, or the message when the referenced row is missing. */
export function jumpTarget(target: ForeignKeyTarget): { to: string; state: FocusState } | null {
  if (!target.row) return null;
  return {
    to: `/data/tables/${encodeURIComponent(target.table)}`,
    state: { focus: { column: target.column, value: target.value, row: target.row } },
  };
}

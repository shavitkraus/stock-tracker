// Edit mode form (spec §11.1): add, edit or duplicate one row of a base table. Every column with
// its real name; read-only columns locked; foreign keys picked from the referenced table. Issues
// come back per column; a holdings-rule refusal on transactions can be forced after a second
// confirmation (repair work).
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SqlValue } from '../../../../db/protocol';
import { foreignKeyChoices, insertTableRow, updateTableRow, type ColumnInfo, type TableInfo } from '../../../../services/dataArea';
import { useEnv, useRefresh } from '../../../app/env';
import { Modal, useConfirm } from '../../../components/Dialog';
import { Alert, Button, Field, Input, Select, Textarea } from '../../../components/ui';
import { describeError } from '../../../errors';
import { rawText } from '../dataExport';
import { canForce, DATA_KEY, useDebounced, useNames } from '../hooks';
import { editPayload, isDateColumn, isNumericType } from './grid';

export interface EditorTarget {
  mode: 'add' | 'edit';
  /** The row's key (edit). */
  key?: SqlValue;
  /** Starting values: the row (edit) or a duplicate's draft (add). */
  initial: Record<string, SqlValue | undefined>;
  /** Set when the add form is a duplicate of this row. */
  duplicateOf?: SqlValue;
}

const LONG_TEXT = new Set(['notes', 'sql', 'value', 'description', 'done_note', 'price_error', 'before_json', 'after_json']);

function FkPicker({
  table,
  column,
  refTable,
  value,
  onChange,
  controlProps,
}: {
  table: string;
  column: string;
  refTable: string;
  value: string;
  onChange: (v: string) => void;
  controlProps: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string };
}) {
  const { t } = useTranslation('dataArea');
  const env = useEnv();
  const [search, setSearch] = useState('');
  const term = useDebounced(search);
  const choices = useQuery({
    queryKey: [DATA_KEY, 'fk', table, column, term],
    queryFn: () => foreignKeyChoices(env, table, column, term, 100),
    placeholderData: keepPreviousData,
  });
  const list = choices.data ?? [];
  const listed = list.some((c) => rawText(c.key) === value);
  return (
    <div className="flex flex-col gap-1 sm:flex-row">
      <Input
        type="search"
        className="sm:w-48"
        placeholder={t('edit.fkSearch', { table: refTable })}
        aria-label={t('edit.fkSearch', { table: refTable })}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <Select {...controlProps} dir="ltr" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('edit.fkNone')}</option>
        {value !== '' && !listed && <option value={value}>{t('edit.fkCurrent', { value })}</option>}
        {list.map((c) => {
          const k = rawText(c.key);
          return (
            <option key={k} value={k}>
              {k} — {c.label}
            </option>
          );
        })}
      </Select>
    </div>
  );
}

export function RowEditor({
  info,
  target,
  onClose,
  onSaved,
}: {
  info: TableInfo;
  target: EditorTarget;
  onClose: () => void;
  onSaved: (key: SqlValue, mode: 'add' | 'edit') => void;
}) {
  const { t } = useTranslation('dataArea');
  const env = useEnv();
  const refresh = useRefresh();
  const confirm = useConfirm();
  const names = useNames();
  const formId = useId();
  const isEdit = target.mode === 'edit';

  const original = useMemo(
    () => Object.fromEntries(info.columns.map((c) => [c.name, rawText(target.initial[c.name])])),
    [info.columns, target.initial],
  );
  const [values, setValues] = useState<Record<string, string>>(original);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const locked = (c: ColumnInfo) => c.readOnly || (isEdit && c.name === info.keyColumn);
  const shown = info.columns.filter((c) => isEdit || !c.readOnly);
  const editable = shown.filter((c) => !locked(c)).map((c) => c.name);
  const described = error ? describeError(error, t, names) : null;
  const forceable = error !== null && canForce(info.name, error);

  async function save(force: boolean) {
    const data = editPayload(target.mode, editable, values, original);
    if (isEdit && Object.keys(data).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let key: SqlValue;
      if (isEdit) {
        await updateTableRow(env, info.name, target.key ?? null, data, { force });
        key = target.key ?? null;
      } else {
        key = await insertTableRow(env, info.name, data, { force });
      }
      await refresh();
      onSaved(key, target.mode);
    } catch (err) {
      setError(err);
      // A write can succeed and the cache rebuild after it fail: show whatever is stored now.
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function forceSave() {
    const ok = await confirm({ title: t('edit.forceTitle'), message: t('edit.forceMessage'), danger: true, confirmLabel: t('edit.force') });
    if (ok) await save(true);
  }

  const title = isEdit
    ? t('edit.editTitle', { table: info.name, key: rawText(target.key) })
    : target.duplicateOf !== undefined
      ? t('edit.duplicateTitle', { table: info.name, key: rawText(target.duplicateOf) })
      : t('edit.addTitle', { table: info.name });

  return (
    <Modal
      open
      wide
      onOpenChange={(open) => !open && !busy && onClose()}
      title={<bdi>{title}</bdi>}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common:action.cancel')}
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy} data-testid="row-save">
            {t('common:action.save')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
        className="flex flex-col gap-3"
      >
        <p className="text-xs text-slate-600">{t(`edit.via.${info.editVia ?? 'constraints'}`)}</p>
        {described && (
          <Alert kind="error">
            <p className="font-medium">{t('edit.saveError')}</p>
            <p className="break-words">{described.message}</p>
            {forceable && (
              <div className="mt-2 flex flex-col items-start gap-2">
                <p>{t('edit.forceOffer')}</p>
                <Button variant="danger" size="sm" onClick={() => void forceSave()} disabled={busy} data-testid="row-force">
                  <AlertTriangle className="size-4" />
                  {t('edit.force')}
                </Button>
              </div>
            )}
          </Alert>
        )}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {shown.map((c) => {
            const isLocked = locked(c);
            const value = values[c.name] ?? '';
            const long = !isNumericType(c.type) && (LONG_TEXT.has(c.name) || value.length > 60 || value.includes('\n'));
            const hints = [
              isLocked ? t('edit.readOnlyColumn') : c.notNull ? t('edit.required') : t('edit.emptyIsNull'),
              !isEdit && c.defaultValue !== null ? t('edit.default', { value: c.defaultValue }) : null,
              c.references ? t('edit.references', { table: c.references.table, column: c.references.column }) : null,
            ].filter(Boolean);
            const set = (v: string) => setValues((prev) => ({ ...prev, [c.name]: v }));
            return (
              <Field
                key={c.name}
                className={long ? 'md:col-span-2' : undefined}
                label={
                  <>
                    <bdi dir="ltr" className="font-mono">{c.name}</bdi>
                    <span className="ms-2 text-xs font-normal text-slate-400">
                      <bdi dir="ltr">{c.type || '—'}</bdi>
                    </span>
                  </>
                }
                error={described?.fields[c.name]}
                hint={<bdi>{hints.join(' · ')}</bdi>}
              >
                {(p) =>
                  c.references && !isLocked ? (
                    <FkPicker table={info.name} column={c.name} refTable={c.references.table} value={value} onChange={set} controlProps={p} />
                  ) : long ? (
                    <Textarea {...p} dir="ltr" className="font-mono" value={value} disabled={isLocked} onChange={(e) => set(e.target.value)} />
                  ) : (
                    <Input
                      {...p}
                      dir="ltr"
                      className="font-mono"
                      inputMode={isNumericType(c.type) ? 'decimal' : undefined}
                      placeholder={isDateColumn(c.name) && !c.name.endsWith('_at') && c.name !== 'ts' ? 'YYYY-MM-DD' : undefined}
                      value={value}
                      disabled={isLocked}
                      onChange={(e) => set(e.target.value)}
                    />
                  )
                }
              </Field>
            );
          })}
        </div>
      </form>
    </Modal>
  );
}

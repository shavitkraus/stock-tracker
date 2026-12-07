// Turns service errors into plain-language messages (spec §9.4: show the real reason, never a
// generic "save failed").
import type { TFunction } from 'i18next';
import { DbError } from '../db/protocol';
import { NotFoundError, ValidationError } from '../services/core';
import { SecurityInUseError } from '../services/securities';
import { HoldingIntegrityError } from '../services/transactions';
import { formatDate, formatQuantity } from './format';

export interface DescribedError {
  /** Shown at the top of the form or in a toast. */
  message: string;
  /** Messages per field (camelCase path), shown next to the field. */
  fields: Record<string, string>;
}

export interface NameLookup {
  account(id: number): string | undefined;
  security(id: number): string | undefined;
}

function issueText(t: TFunction, code: string, message: string, params?: Record<string, string | number>): string {
  const key = `common:error.${code}`;
  const text = t(key, { ...params, defaultValue: '' });
  return text || message;
}

export function describeError(err: unknown, t: TFunction, names?: NameLookup): DescribedError {
  if (err instanceof ValidationError) {
    const fields: Record<string, string> = {};
    const general: string[] = [];
    for (const issue of err.issues) {
      const text = issueText(t, issue.code, issue.message, issue.params);
      if (issue.path) fields[issue.path] ??= text;
      else general.push(text);
    }
    const listed = Object.entries(fields).map(([path, text]) => `${t(`fields.${path}`, { defaultValue: path })}: ${text}`);
    return { message: [...general, ...listed].join(' · '), fields };
  }
  if (err instanceof HoldingIntegrityError) {
    const details = err.violations
      .map((v) => {
        const sec = names?.security(v.securityId) ?? `#${v.securityId}`;
        const acc = names?.account(v.accountId) ?? `#${v.accountId}`;
        return `${sec} (${acc}) ${formatQuantity(v.quantityAfter)} @ ${formatDate(v.date)}`;
      })
      .join('; ');
    return { message: t('common:error.holding_negative', { details }), fields: {} };
  }
  if (err instanceof SecurityInUseError) {
    const details = Object.entries(err.references)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${t(`common:refs.${k}`, { defaultValue: k })}`)
      .join(', ');
    return { message: t('common:error.in_use', { details }), fields: {} };
  }
  if (err instanceof NotFoundError) return { message: t('common:error.notFound'), fields: {} };
  // Errors of the multi-tab link (src/db/tabs.ts), e.g. the tab that owned the database closed.
  if (err instanceof DbError && err.code.startsWith('instance.')) return { message: issueText(t, err.code, err.message), fields: {} };
  const message = err instanceof Error ? err.message : String(err);
  return { message: t('common:error.unknown', { message }), fields: {} };
}

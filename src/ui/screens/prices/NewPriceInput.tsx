// The "new price" cell of Price Update (spec §9.11). Enter saves and moves on, empty Enter skips,
// Escape restores the field. For ILA securities the value is typed in agorot.
import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { SecurityRow } from '../../../services/appData';
import { Input } from '../../components/ui';
import { parseNumberInput } from '../../format';

export function NewPriceInput({
  security,
  register,
  onSave,
  onSkip,
}: {
  security: SecurityRow;
  register: (id: number, el: HTMLInputElement | null) => void;
  /** Saves the price (in the quote unit); resolves true on success. */
  onSave: (id: number, price: number) => Promise<boolean>;
  onSkip: (id: number) => void;
}) {
  const { t } = useTranslation('prices');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const agorot = security.currency === 'ILA';

  async function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      setValue('');
      setError(null);
      return;
    }
    if (e.key !== 'Enter' || saving) return;
    e.preventDefault();
    const price = parseNumberInput(value);
    if (price === null) {
      setError(null);
      onSkip(security.id);
      return;
    }
    if (price === undefined) {
      setError(t('error.number'));
      return;
    }
    setSaving(true);
    const ok = await onSave(security.id, price);
    setSaving(false);
    if (ok) {
      setValue('');
      setError(null);
    } else {
      setError(t('common:error.title'));
    }
  }

  return (
    <span className="inline-flex items-center gap-1">
      <Input
        ref={(el) => register(security.id, el)}
        dir="ltr"
        inputMode="decimal"
        enterKeyHint="next"
        className="w-28! shrink-0"
        value={value}
        placeholder={agorot ? t('input.agorot') : undefined}
        aria-label={t('input.label', { ticker: security.ticker }) + (agorot ? ` (${t('input.agorot')})` : '')}
        aria-invalid={Boolean(error)}
        title={error ?? undefined}
        readOnly={saving}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => void onKeyDown(e)}
        data-testid={`new-price-${security.id}`}
      />
      {agorot && <span className="text-xs text-slate-500">{t('input.agorot')}</span>}
    </span>
  );
}

// Export button of the Data area: pick what (current view, whole table, selection) and the format.
import * as Popover from '@radix-ui/react-popover';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui';
import { EXPORT_FORMATS, type ExportFormat } from './dataExport';

export interface ExportScope {
  id: string;
  label: string;
  disabled?: boolean;
}

export function ExportMenu({
  scopes,
  onExport,
  testId,
}: {
  scopes: ExportScope[];
  onExport: (scope: string, format: ExportFormat) => Promise<void>;
  testId?: string;
}) {
  const { t } = useTranslation('dataArea');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run(scope: string, format: ExportFormat) {
    setBusy(true);
    try {
      await onExport(scope, format);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button size="sm" disabled={busy} data-testid={testId}>
          <Download className="size-4" />
          {busy ? t('export.working') : t('export.button')}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} align="end" collisionPadding={8} className="z-50 w-72 max-w-[calc(100vw-1rem)] rounded-md border border-slate-200 bg-white p-2 shadow-lg">
          {scopes.map((s) => (
            <fieldset key={s.id} className="mb-2 last:mb-0" disabled={s.disabled || busy}>
              <legend className="px-1 text-xs font-medium text-slate-600">{s.label}</legend>
              <div className="mt-1 flex flex-wrap gap-1">
                {EXPORT_FORMATS.map((f) => (
                  <Button key={f} size="sm" onClick={() => void run(s.id, f)} data-testid={`export-${s.id}-${f}`}>
                    {t(`export.${f}`)}
                  </Button>
                ))}
              </div>
            </fieldset>
          ))}
          <p className="mt-2 px-1 text-xs text-slate-500">{t('export.tokenNote')}</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

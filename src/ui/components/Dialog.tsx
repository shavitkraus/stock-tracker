// Dialogs: full-screen sheets on phones, centred panels on wider screens (spec §7.4), and the
// confirmation every delete goes through (spec §7.2).
import * as RD from '@radix-ui/react-dialog';
import { AlertTriangle, X } from 'lucide-react';
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, cx } from './ui';

export function Modal({
  open,
  onOpenChange,
  title,
  children,
  footer,
  wide = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** true: up to 64rem; "medium": up to 48rem; default 32rem. */
  wide?: boolean | 'medium';
}) {
  const { t } = useTranslation();
  return (
    <RD.Root open={open} onOpenChange={onOpenChange}>
      <RD.Portal>
        <RD.Overlay className="fixed inset-0 z-40 bg-ink/45" />
        <RD.Content
          className={cx(
            'fixed z-50 flex flex-col bg-white shadow-float focus:outline-none',
            'inset-0 sm:inset-auto sm:start-1/2 sm:top-1/2 sm:max-h-[90vh] sm:w-[calc(100vw-2rem)] sm:-translate-y-1/2 sm:rounded-lg',
            'sm:ltr:-translate-x-1/2 sm:rtl:translate-x-1/2',
            wide === 'medium' ? 'sm:max-w-3xl' : wide ? 'sm:max-w-5xl' : 'sm:max-w-lg',
          )}
          aria-describedby={undefined}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
            <RD.Title className="text-lg font-semibold text-ink">{title}</RD.Title>
            <RD.Close asChild>
              <button type="button" className="inline-flex size-11 items-center justify-center rounded-md text-slate-600 hover:bg-petrol-50 hover:text-ink" aria-label={t('action.close')}>
                <X className="size-5" />
              </button>
            </RD.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-mist/60 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}

export interface ConfirmOptions {
  title?: ReactNode;
  message: ReactNode;
  confirmLabel?: ReactNode;
  /** Red confirm button with a warning icon (deletes, Account Update). */
  danger?: boolean;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;
const ConfirmContext = createContext<ConfirmFn | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback<ConfirmFn>((o) => {
    resolver.current?.(false);
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const finish = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOpts(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <Modal
        open={opts !== null}
        onOpenChange={(open) => !open && finish(false)}
        title={opts?.title ?? t('confirm.title')}
        footer={
          <>
            <Button onClick={() => finish(false)}>{t('action.cancel')}</Button>
            <Button variant={opts?.danger ? 'danger' : 'primary'} onClick={() => finish(true)} data-testid="confirm-ok">
              {opts?.danger && <AlertTriangle className="size-4" />}
              {opts?.confirmLabel ?? t('action.confirm')}
            </Button>
          </>
        }
      >
        <div className="text-sm text-ink">{opts?.message}</div>
      </Modal>
    </ConfirmContext.Provider>
  );
}

/** Asks "Are you sure?"; resolves true only when the owner confirms. */
export function useConfirm(): ConfirmFn {
  const fn = useContext(ConfirmContext);
  if (!fn) throw new Error('useConfirm outside ConfirmProvider');
  return fn;
}

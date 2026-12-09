// Small building blocks shared by every screen. Logical properties (ms/me/ps/pe, start/end)
// keep RTL and LTR correct; touch targets are at least 44 px (spec §14).
import { forwardRef, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ');
export { cx };

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-petrol text-white hover:bg-petrol-700 active:bg-petrol-800 disabled:bg-petrol-200 disabled:text-petrol-800',
  secondary: 'border border-line bg-white text-ink hover:border-slate-300 hover:bg-mist active:bg-slate-100 disabled:text-slate-400',
  danger: 'bg-loss text-white hover:bg-red-800 active:bg-red-900 disabled:bg-red-200 disabled:text-red-900',
  ghost: 'text-slate-700 hover:bg-petrol-50 hover:text-petrol-800 active:bg-petrol-100 disabled:text-slate-300',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'md' | 'sm';
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', className, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-petrol disabled:cursor-not-allowed',
        // 44 px targets on touch screens; the small size is only smaller where a pointer is likely.
        size === 'md' ? 'min-h-11 px-4 text-sm' : 'min-h-11 px-2.5 text-sm md:min-h-9',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    />
  );
});

/** Square icon button with an accessible label. */
export function IconButton({ label, children, className, ...rest }: ButtonProps & { label: string }) {
  return (
    <Button variant="ghost" size="sm" aria-label={label} title={label} className={cx('min-w-11 px-1.5 md:min-w-9', className)} {...rest}>
      {children}
    </Button>
  );
}

const inputBase =
  // 16 px text on phones keeps iOS from zooming into a focused field; 14 px from tablet up.
  'min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-base text-ink placeholder:text-slate-400 focus:border-petrol focus:outline-none focus:ring-2 focus:ring-petrol-200 disabled:bg-slate-100 disabled:text-slate-500 aria-[invalid=true]:border-loss md:text-sm';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx(inputBase, className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, ...rest }, ref) {
  return <select ref={ref} className={cx(inputBase, 'pe-8', className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(
  { className, ...rest },
  ref,
) {
  return <textarea ref={ref} className={cx(inputBase, 'min-h-20 py-2', className)} {...rest} />;
});

/** Label, control and the field's error message. `children` receives the control's id. */
export function Field({
  label,
  error,
  hint,
  className,
  children,
}: {
  label: ReactNode;
  error?: string;
  hint?: ReactNode;
  className?: string;
  children: (props: { id: string; 'aria-invalid': boolean; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = useId();
  const errId = `${id}-err`;
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      {children({ id, 'aria-invalid': Boolean(error), 'aria-describedby': error ? errId : undefined })}
      {hint && !error && <div className="text-xs text-slate-500">{hint}</div>}
      {error && (
        <div id={errId} className="text-xs text-loss" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

export function Checkbox({ label, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label className={cx('inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm', className)}>
      <input type="checkbox" className="size-4 accent-petrol" {...rest} />
      {label}
    </label>
  );
}

export function Alert({ kind = 'error', children, className }: { kind?: 'error' | 'warning' | 'info' | 'success'; children: ReactNode; className?: string }) {
  const styles = {
    error: 'border-red-200 bg-loss-soft text-red-800',
    warning: 'border-amber-300 bg-stale-bg text-amber-900',
    info: 'border-petrol-200 bg-petrol-50 text-petrol-900',
    success: 'border-emerald-200 bg-gain-soft text-emerald-800',
  }[kind];
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} className={cx('rounded-md border px-3 py-2 text-sm', styles, className)}>
      {children}
    </div>
  );
}

/** Screen title row with actions at the end. */
export function ScreenHeader({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-lg font-semibold text-ink md:text-xl">{title}</h1>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** Wraps LTR content (tickers, numbers, English names) so it does not reorder in Hebrew (spec §14). */
export function Ltr({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <bdi dir="ltr" className={className}>
      {children}
    </bdi>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  // Flat: one hairline border, no shadow (shadows belong to floating layers only).
  return <section className={cx('rounded-lg border border-line bg-white p-4', className)}>{children}</section>;
}

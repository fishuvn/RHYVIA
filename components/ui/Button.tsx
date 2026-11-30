import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'cobalt';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-vermilion text-white border border-vermilion hover:bg-vermilion-hover hover:border-vermilion-hover shadow-xs',
  cobalt:
    'bg-cobalt text-white border border-cobalt hover:bg-cobalt-hover hover:border-cobalt-hover shadow-xs',
  secondary:
    'bg-surface text-ink border border-line-strong hover:bg-subtle hover:border-ink/40',
  ghost:
    'bg-transparent text-ink-secondary border border-transparent hover:bg-subtle hover:text-ink',
  danger:
    'bg-broken text-white border border-broken hover:bg-broken-hover hover:border-broken-hover',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-md',
  md: 'h-10 px-4 text-sm gap-2 rounded-lg',
  lg: 'h-12 px-5 text-sm font-semibold gap-2 rounded-lg',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'primary', size = 'md', type = 'button', ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex items-center justify-center font-medium transition-[transform,background-color,border-color,color,opacity] duration-150 ease-[var(--ease-out-quart)] active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none cursor-pointer select-none',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className
      )}
      {...props}
    />
  );
});

export function buttonLinkClasses(
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'md',
  className?: string
): string {
  return cn(
    'inline-flex items-center justify-center font-medium transition-[transform,background-color,border-color,color,opacity] duration-150 ease-[var(--ease-out-quart)] active:scale-[0.97] select-none',
    VARIANT_CLASSES[variant],
    SIZE_CLASSES[size],
    className
  );
}

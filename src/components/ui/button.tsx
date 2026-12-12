import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-xs font-medium transition-all duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--qd-accent)] disabled:pointer-events-none disabled:opacity-45 cursor-pointer select-none',
  {
    variants: {
      variant: {
        default:
          'bg-[var(--qd-surface-elevated)] text-[var(--qd-text)] border border-[var(--qd-border-strong)] hover:bg-[var(--qd-surface-hover)] hover:-translate-y-[0.5px]',
        primary:
          'bg-[var(--qd-accent)] text-white hover:bg-[var(--qd-accent-hover)] border border-transparent shadow-sm hover:-translate-y-[0.5px]',
        secondary:
          'bg-[var(--qd-surface-alt)] text-[var(--qd-text-secondary)] border border-[var(--qd-border)] hover:text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)]',
        ghost:
          'bg-transparent text-[var(--qd-text-secondary)] hover:bg-[var(--qd-surface-hover)] hover:text-[var(--qd-text)]',
        outline:
          'bg-transparent border border-[var(--qd-border-strong)] text-[var(--qd-text)] hover:bg-[var(--qd-surface-hover)]',
        success:
          'bg-[var(--qd-up)] text-white hover:opacity-92 border border-transparent hover:-translate-y-[0.5px]',
        destructive:
          'bg-[var(--qd-down-soft)] text-[var(--qd-down)] border border-[var(--qd-down)]/30 hover:bg-[var(--qd-down)] hover:text-white',
        subtleAccent:
          'bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)] border border-[var(--qd-accent)]/30 hover:bg-[var(--qd-accent)] hover:text-white',
      },
      size: {
        xs: 'h-6 px-2 text-[11px]',
        sm: 'h-7 px-2.5 text-xs',
        md: 'h-8 px-3.5 text-xs',
        lg: 'h-9 px-4 text-sm',
        icon: 'h-7 w-7 p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'sm',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = 'button', ...props }, ref) => {
    const isSolid = variant === 'primary' || variant === 'success';
    return (
      <button
        ref={ref}
        type={type}
        data-solid-cta={isSolid ? 'true' : undefined}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      />
    );
  }
);

Button.displayName = 'Button';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { cn } from '../../lib/utils';

/** Apple / Linear signature non-linear exponential ease-out curve */
export const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;

/** Snappy spring for shared-element gliding tabs and segmented controls */
export const SPRING_SNAPPY = {
  type: 'spring' as const,
  stiffness: 480,
  damping: 34,
  mass: 0.78,
};

/** Silky spring for panel reveals, cards, and theme thumbnails */
export const SPRING_SILKY = {
  type: 'spring' as const,
  stiffness: 320,
  damping: 29,
  mass: 0.88,
};

/** Tactile spring for button taps and interactive hover nudges */
export const SPRING_TACTILE = {
  type: 'spring' as const,
  stiffness: 520,
  damping: 26,
  mass: 0.6,
};

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  title?: string;
  activeClassName?: string;
  disabled?: boolean;
  testId?: string;
}

interface AnimatedSegmentedControlProps<T extends string> {
  layoutId: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  itemClassName?: string;
  thumbClassName?: string;
  size?: 'xs' | 'sm' | 'md';
}

export function AnimatedSegmentedControl<T extends string>({
  layoutId,
  options,
  value,
  onChange,
  ariaLabel,
  className,
  itemClassName,
  thumbClassName,
  size = 'sm',
}: AnimatedSegmentedControlProps<T>) {
  const sizeStyles =
    size === 'xs'
      ? 'px-2 py-1 text-[11px]'
      : size === 'md'
        ? 'px-3 py-1.5 text-xs'
        : 'px-2.5 py-1 text-[11px]';

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        'relative inline-flex items-center p-0.5 rounded-lg border border-[var(--qd-border)] bg-[var(--qd-input-bg)]',
        className
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <motion.button
            key={opt.value}
            type="button"
            title={opt.title}
            data-testid={opt.testId}
            disabled={opt.disabled}
            whileTap={opt.disabled ? undefined : { scale: 0.965 }}
            transition={SPRING_TACTILE}
            onClick={() => !opt.disabled && onChange(opt.value)}
            className={cn(
              'relative z-10 inline-flex items-center justify-center rounded-md font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed',
              sizeStyles,
              active
                ? opt.activeClassName ?? 'text-white'
                : 'text-[var(--qd-text-muted)] hover:text-[var(--qd-text)]',
              itemClassName
            )}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={SPRING_SNAPPY}
                className={cn(
                  'absolute inset-0 -z-10 rounded-md bg-[var(--qd-accent)] shadow-sm',
                  thumbClassName
                )}
              />
            )}
            <span className="relative z-10">{opt.label}</span>
          </motion.button>
        );
      })}
    </div>
  );
}

interface WorkbenchViewTransitionProps {
  viewKey: string;
  children: ReactNode;
  className?: string;
}

export function WorkbenchViewTransition({
  viewKey,
  children,
  className,
}: WorkbenchViewTransitionProps) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={viewKey}
        initial={{ opacity: 0, y: 10, scale: 0.994 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -6, scale: 0.996 }}
        transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
        className={cn('flex-1 flex flex-col min-h-0', className)}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

export function MotionReveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.34, delay, ease: EASE_OUT_EXPO }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

export function LiveTickValue({
  numericValue,
  children,
  className,
}: {
  numericValue: number;
  children: ReactNode;
  className?: string;
}) {
  const prevRef = useRef<number>(numericValue);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = numericValue;
    if (!Number.isFinite(prev) || !Number.isFinite(numericValue) || prev === numericValue) return;
    const dir = numericValue > prev ? 'up' : 'down';
    setFlash(dir);
    const timer = window.setTimeout(() => setFlash(null), 420);
    return () => window.clearTimeout(timer);
  }, [numericValue]);

  return (
    <motion.span
      animate={
        flash === 'up'
          ? { scale: [1, 1.03, 1], filter: ['brightness(1)', 'brightness(1.25)', 'brightness(1)'] }
          : flash === 'down'
            ? { scale: [1, 1.03, 1], filter: ['brightness(1)', 'brightness(1.22)', 'brightness(1)'] }
            : { scale: 1, filter: 'brightness(1)' }
      }
      transition={{ duration: 0.36, ease: EASE_OUT_EXPO }}
      className={cn('inline-block origin-left will-change-transform', className)}
    >
      {children}
    </motion.span>
  );
}

/** Smooth spring for sidebar & card disclosures */
export const SPRING_PANEL = {
  type: 'spring' as const,
  stiffness: 380,
  damping: 33,
  mass: 0.85,
};

export function SlidingTabUnderline({
  layoutId,
  className,
}: {
  layoutId: string;
  className?: string;
}) {
  return (
    <motion.span
      layoutId={layoutId}
      transition={SPRING_SNAPPY}
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--qd-accent)]',
        className
      )}
    />
  );
}

export function SlidingTabPill({
  layoutId,
  className,
}: {
  layoutId: string;
  className?: string;
}) {
  return (
    <motion.span
      layoutId={layoutId}
      transition={SPRING_SNAPPY}
      className={cn(
        'pointer-events-none absolute inset-0 rounded-lg bg-[var(--qd-surface-elevated)] border border-[var(--qd-border-strong)] shadow-xs',
        className
      )}
    />
  );
}

export function AnimatedPopoverSurface({
  children,
  className,
  testId,
}: {
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <motion.div
      data-testid={testId}
      initial={{ opacity: 0, y: -6, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -4, scale: 0.97 }}
      transition={{ duration: 0.19, ease: EASE_OUT_EXPO }}
      className={cn('qd-glass-popover rounded-xl', className)}
    >
      {children}
    </motion.div>
  );
}


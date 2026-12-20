import { Separator } from 'react-resizable-panels';

interface ResizableSplitterProps {
  /** 'horizontal' separates left/right columns (vertical bar); 'vertical' separates top/bottom rows (horizontal bar) */
  axis: 'horizontal' | 'vertical';
  id?: string;
  testId?: string;
  ariaLabel: string;
  title?: string;
  onDoubleClick?: () => void;
}

/**
 * Institutional-grade resizable splitter built on `react-resizable-panels` Separator.
 * Subtle at rest, tactile highlight on hover/active drag, double-click resets proportion.
 */
export function ResizableSplitter({
  axis,
  id,
  testId,
  ariaLabel,
  title = '拖拽调整分区比例 · 双击恢复默认',
  onDoubleClick,
}: ResizableSplitterProps) {
  const isHorizontal = axis === 'horizontal';

  return (
    <Separator
      id={id}
      data-testid={testId}
      aria-label={ariaLabel}
      title={title}
      disableDoubleClick={Boolean(onDoubleClick)}
      onDoubleClick={onDoubleClick}
      className={`group relative flex items-center justify-center shrink-0 select-none outline-none transition-colors ${
        isHorizontal
          ? 'w-2.5 cursor-col-resize'
          : 'h-2.5 cursor-row-resize'
      }`}
    >
      {/* Subtle hairline rail that illuminates on hover/drag */}
      <span
        aria-hidden="true"
        className={`rounded-full transition-all duration-150 bg-[var(--qd-border-strong)]/70 group-hover:bg-[var(--qd-accent)]/85 group-data-[separator=hover]:bg-[var(--qd-accent)] group-data-[separator=active]:bg-[var(--qd-accent)] group-focus-visible:bg-[var(--qd-accent)] ${
          isHorizontal
            ? 'w-[2px] h-14 group-hover:h-24 group-data-[separator=active]:h-32 group-data-[separator=active]:w-[3px]'
            : 'h-[2px] w-16 group-hover:w-28 group-data-[separator=active]:w-36 group-data-[separator=active]:h-[3px]'
        }`}
      />
    </Separator>
  );
}

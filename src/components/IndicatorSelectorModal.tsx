import { useMemo, useState } from 'react';
import { Check, Search, SlidersHorizontal } from 'lucide-react';
import {
  CHART_INDICATOR_CATALOG,
  type IndicatorCategory,
} from '../quant/chartRegion';
import type { ChartIndicatorId } from '../quant/types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Button } from './ui/button';
import { cn } from '../lib/utils';

interface IndicatorSelectorModalProps {
  open: boolean;
  activeIndicators: ChartIndicatorId[];
  onToggleIndicator: (id: ChartIndicatorId) => void;
  onResetDefaults: () => void;
  onClose: () => void;
}

const CATEGORY_TABS: Array<{ id: 'ALL' | IndicatorCategory; label: string }> = [
  { id: 'ALL', label: '全部指标' },
  { id: 'TREND', label: '均线与趋势' },
  { id: 'STRUCTURE', label: 'ICT 与事件结构' },
  { id: 'MOMENTUM', label: '动量与成交量' },
];

export function IndicatorSelectorModal({
  open,
  activeIndicators,
  onToggleIndicator,
  onResetDefaults,
  onClose,
}: IndicatorSelectorModalProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'ALL' | IndicatorCategory>('ALL');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return CHART_INDICATOR_CATALOG.filter((item) => {
      if (category !== 'ALL' && item.category !== category) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.shortLabel.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [query, category]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        aria-label="技术指标库与图层选择"
        className="max-w-[640px] max-h-[82vh] p-0"
      >
        <DialogHeader className="pr-12">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[var(--qd-accent-text)] shrink-0" />
            <DialogTitle>技术指标与筹码图层</DialogTitle>
          </div>
          <DialogDescription>
            已启用 {activeIndicators.length} 项 · 所选指标实时叠加到主图并同步至 AI 盘面分析
          </DialogDescription>
        </DialogHeader>

        {/* Search & Categories */}
        <div className="px-5 py-3 border-b border-[var(--qd-border)] space-y-2.5 bg-[var(--qd-surface)]">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-[var(--qd-text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索指标名称，如 筹码 VPVR、EMA、布林带、VWAP、ICT、RSI、MACD..."
              aria-label="搜索技术指标"
              className="w-full pl-9 pr-3 py-2 rounded-md bg-[var(--qd-input-bg)] border border-[var(--qd-border-strong)] text-xs text-[var(--qd-text)] placeholder:text-[var(--qd-text-muted)] focus:outline-none focus:border-[var(--qd-accent)]"
            />
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5" role="group" aria-label="指标分类筛选">
              {CATEGORY_TABS.map((tab) => {
                const active = category === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategory(tab.id)}
                    data-solid-cta={active ? 'true' : undefined}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer',
                      active
                        ? 'bg-[var(--qd-accent)] text-white'
                        : 'bg-[var(--qd-surface-alt)] text-[var(--qd-text-secondary)] hover:text-[var(--qd-text)] border border-[var(--qd-border)]'
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={onResetDefaults}
              className="text-[11px] text-[var(--qd-text-muted)] hover:text-[var(--qd-accent-text)] underline cursor-pointer"
            >
              恢复默认组合
            </button>
          </div>
        </div>

        {/* Indicator List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[var(--qd-border)]">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--qd-text-muted)]">
              未找到匹配「{query}」的指标，试试搜索 EMA、布林带、VWAP 或 RSI。
            </div>
          ) : (
            filtered.map((item) => {
              const enabled = activeIndicators.includes(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onToggleIndicator(item.id)}
                  aria-pressed={enabled}
                  className={cn(
                    'w-full text-left px-5 py-3 flex items-start justify-between gap-4 transition-colors cursor-pointer',
                    enabled
                      ? 'bg-[var(--qd-accent-soft)]/50 hover:bg-[var(--qd-accent-soft)]'
                      : 'hover:bg-[var(--qd-surface-hover)]/60'
                  )}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="text-xs font-semibold text-[var(--qd-text)]">
                        {item.name}
                      </span>
                      <span className="text-[10px] font-mono text-[var(--qd-text-muted)]">
                        {item.isOverlay ? '主图叠加' : '副图/指标栏'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--qd-text-secondary)] leading-relaxed pl-4.5">
                      {item.description}
                    </p>
                  </div>
                  <span
                    className={cn(
                      'mt-0.5 h-5 w-5 rounded border flex items-center justify-center shrink-0 transition-colors',
                      enabled
                        ? 'border-[var(--qd-accent)] bg-[var(--qd-accent-soft)] text-[var(--qd-accent-text)]'
                        : 'border-[var(--qd-border-strong)] bg-[var(--qd-input-bg)] text-transparent'
                    )}
                  >
                    <Check className="h-3.5 w-3.5" />
                  </span>
                </button>
              );
            })
          )}
        </div>

        <DialogFooter>
          <span className="text-[11px] text-[var(--qd-text-muted)]">
            提示：叠加指标后，可直接用「画笔框选」或点击 K 线让 AI 结合这些指标为你答疑
          </span>
          <Button variant="primary" size="sm" onClick={onClose}>
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

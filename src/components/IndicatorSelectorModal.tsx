import { useMemo, useState } from 'react';
import { Check, Search, SlidersHorizontal, X } from 'lucide-react';
import {
  CHART_INDICATOR_CATALOG,
  type IndicatorCategory,
} from '../quant/chartRegion';
import type { ChartIndicatorId } from '../quant/types';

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

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="技术指标库与图层选择"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[640px] max-h-[82vh] flex flex-col rounded-lg border border-[#262D3E] bg-[#0D1017] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#1D2230] flex items-center justify-between gap-3 bg-[#10141E]">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">指标与图表图层 (TradingView 风格)</h2>
              <p className="text-[11px] text-neutral-400 mt-0.5">
                已启用 {activeIndicators.length} 项 · 所选指标会同步叠加到图表并传入 AI 盘面解盘
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭指标选择器"
            className="p-1.5 rounded text-neutral-400 hover:text-white hover:bg-[#1A202E] transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Search & Categories */}
        <div className="px-5 py-3 border-b border-[#1B202C] space-y-2.5 bg-[#0B0E14]">
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索指标名称，如 EMA、布林带、VWAP、ICT、RSI、MACD..."
              aria-label="搜索技术指标"
              className="w-full pl-9 pr-3 py-2 rounded bg-[#090B10] border border-[#242B3B] text-xs text-white placeholder:text-neutral-500 focus:outline-none focus:border-sky-500"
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
                    className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#121621] text-neutral-400 hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={onResetDefaults}
              className="text-[11px] text-neutral-400 hover:text-sky-300 underline"
            >
              恢复默认组合
            </button>
          </div>
        </div>

        {/* Indicator List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#171B26]">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-xs text-neutral-500">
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
                  className={`w-full text-left px-5 py-3 flex items-start justify-between gap-4 transition-colors ${
                    enabled ? 'bg-[#121826]/80 hover:bg-[#161D2E]' : 'hover:bg-[#11151F]'
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="text-xs font-semibold text-white">{item.name}</span>
                      <span className="text-[10px] font-mono text-neutral-500">
                        {item.isOverlay ? '主图叠加' : '副图/指标栏'}
                      </span>
                    </div>
                    <p className="text-[11px] text-neutral-400 leading-relaxed pl-4.5">
                      {item.description}
                    </p>
                  </div>
                  <span
                    className={`mt-0.5 h-5 w-5 rounded border flex items-center justify-center shrink-0 transition-colors ${
                      enabled
                        ? 'border-sky-400 bg-sky-500/20 text-sky-300'
                        : 'border-[#2A3142] bg-[#0A0C10] text-transparent'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5" />
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#1D2230] bg-[#10141E] flex items-center justify-between text-[11px] text-neutral-400">
          <span>提示：叠加指标后，可直接用「画笔框选」或点击 K 线让 AI 结合这些指标为你答疑</span>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded bg-[#2563EB] hover:bg-[#3B82F6] text-xs font-semibold text-white transition-colors shrink-0"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
}

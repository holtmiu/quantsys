import { useState } from 'react';
import {
  ExternalLink,
  Loader2,
  Newspaper,
  Plug,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { summarizeChartSentiment } from '../quant/sentiment';
import type {
  AnchoredSentimentEvent,
  SentimentPolarity,
  SymbolId,
} from '../quant/types';

interface SentimentLayerPanelProps {
  symbol: SymbolId;
  saTicker: string;
  saLabel: string;
  isProxy: boolean;
  sourceMode: 'live-multi-source' | 'live-seeking-alpha' | 'unavailable';
  activeProviders: {
    id: string;
    name: string;
    shortLabel: string;
    count: number;
    ok: boolean;
  }[];
  loadingFeed: boolean;
  feedNotice?: string | null;
  events: AnchoredSentimentEvent[];
  selectedEventId: string | null;
  analyzingEventId: string | null;
  analysisError?: string | null;
  precision: number;
  onSelectEvent: (id: string) => void;
  onRefreshFeed: () => void;
  onAnalyzeEvent: (ev: AnchoredSentimentEvent) => void;
  onAddSubscriberNote: (note: {
    title: string;
    summary: string;
    publishedAt: number;
    author: string;
    quantRating: string;
  }) => void;
  onOpenSentimentGateway: () => void;
}

const POLARITY_LABEL: Record<SentimentPolarity, string> = {
  BULLISH: '偏多',
  NEUTRAL: '中性',
  BEARISH: '偏空',
};

function polarityColor(p: SentimentPolarity): string {
  if (p === 'BULLISH') return 'text-[#0ECB81]';
  if (p === 'BEARISH') return 'text-[#F6465D]';
  return 'text-purple-300';
}

function formatEventTime(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function toDatetimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function SentimentLayerPanel({
  symbol,
  saTicker,
  saLabel,
  isProxy,
  sourceMode,
  activeProviders,
  loadingFeed,
  feedNotice,
  events,
  selectedEventId,
  analyzingEventId,
  analysisError,
  precision,
  onSelectEvent,
  onRefreshFeed,
  onAnalyzeEvent,
  onAddSubscriberNote,
  onOpenSentimentGateway,
}: SentimentLayerPanelProps) {
  const [showImportForm, setShowImportForm] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteAuthor, setNoteAuthor] = useState('Seeking Alpha Premium');
  const [noteRating, setNoteRating] = useState('Strong Buy');
  const [noteTime, setNoteTime] = useState(() => toDatetimeLocalValue(new Date()));
  const [noteSummary, setNoteSummary] = useState('');

  const summary = summarizeChartSentiment(events);
  const selectedEvent =
    events.find((e) => e.id === selectedEventId) ??
    events.find((e) => e.inChartWindow) ??
    events[0] ??
    null;

  const handleImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (noteTitle.trim().length < 3) return;
    const parsedMs = Date.parse(noteTime);
    const publishedAt = Number.isFinite(parsedMs)
      ? Math.floor(parsedMs / 1000)
      : Math.floor(Date.now() / 1000);
    onAddSubscriberNote({
      title: noteTitle.trim(),
      summary: noteSummary.trim(),
      publishedAt,
      author: noteAuthor.trim() || 'Seeking Alpha Premium',
      quantRating: noteRating,
    });
    setNoteTitle('');
    setNoteSummary('');
    setShowImportForm(false);
  };

  const fmtPct = (v: number | null) => {
    if (v === null) return '—';
    return `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
  };

  return (
    <div className="flex flex-col">
      {/* Top Multi-Source Sentiment Summary Bar */}
      <div className="px-5 py-2.5 border-b border-[#181B23] bg-[#0B0D11] flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <div className="flex items-center gap-1.5">
            <Newspaper className="h-3.5 w-3.5 text-purple-400" />
            <span className="font-semibold text-white">
              {activeProviders.filter((p) => p.ok).length > 1
                ? activeProviders
                    .filter((p) => p.ok)
                    .map((p) => p.shortLabel)
                    .join(' + ')
                : activeProviders[0]?.shortLabel ?? 'Seeking Alpha'}
            </span>
            <span className="font-mono text-sky-400">{saTicker}</span>
            {isProxy && (
              <span className="text-[11px] text-neutral-500">({saLabel})</span>
            )}
          </div>

          <div className="font-mono tabular-nums text-[11px] text-neutral-400">
            图表锚定{' '}
            <span className="text-white font-semibold">{summary.anchoredCount}</span> /{' '}
            {summary.totalCount} 条
          </div>

          <div className="font-mono tabular-nums text-[11px]">
            <span className="text-neutral-500 font-sans">综合舆情：</span>
            <span className={`font-semibold ${polarityColor(summary.compositeBias)}`}>
              {POLARITY_LABEL[summary.compositeBias]} ({summary.compositeScore >= 0 ? '+' : ''}
              {summary.compositeScore})
            </span>
          </div>

          <span className="text-[11px] text-neutral-500 hidden lg:inline">
            {sourceMode === 'live-multi-source'
              ? `多源实时聚合 (${activeProviders.filter((p) => p.ok).length} API)`
              : sourceMode === 'live-seeking-alpha'
                ? '实时直连 Seeking Alpha RSS'
                : '等待舆情源同步'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenSentimentGateway}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#252A36] text-sky-300 hover:text-white hover:bg-[#171B24] text-[11px] transition-colors whitespace-nowrap"
          >
            <Plug className="h-3 w-3" />
            <span>管理舆情 API</span>
          </button>
          <button
            type="button"
            onClick={() => setShowImportForm((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-purple-500/40 bg-purple-500/10 text-purple-200 hover:bg-purple-500/20 text-[11px] transition-colors whitespace-nowrap"
          >
            {showImportForm ? <X className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
            <span>{showImportForm ? '取消导入' : '导入订阅研报'}</span>
          </button>
          <button
            type="button"
            disabled={loadingFeed}
            onClick={onRefreshFeed}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#252A36] text-neutral-300 hover:text-white hover:bg-[#171B24] disabled:opacity-50 text-[11px] transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`h-3 w-3 ${loadingFeed ? 'animate-spin' : ''}`} />
            <span>同步舆情</span>
          </button>
        </div>
      </div>

      {/* Inline Seeking Alpha Paid Subscriber Note / Article Importer */}
      {showImportForm && (
        <form
          onSubmit={handleImportSubmit}
          className="px-5 py-4 border-b border-[#1D2029] bg-[#0B0E15] space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-purple-200">
              导入你的 Seeking Alpha 订阅研报 / Quant Rating（自动按发布时间锚定至 {symbol} K 线图）
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="md:col-span-2 space-y-1">
              <label htmlFor="sa-note-title" className="block text-[11px] text-neutral-400">
                研报 / 快讯标题
              </label>
              <input
                id="sa-note-title"
                type="text"
                required
                placeholder="例如：NVIDIA Q4 Blackwell Margins Beat Expectations: Raising Target"
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded bg-[#090A0D] border border-[#262B38] text-xs text-white focus:outline-none focus:border-purple-500"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="sa-note-time" className="block text-[11px] text-neutral-400">
                发布时间（对应 K 线锚点）
              </label>
              <input
                id="sa-note-time"
                type="datetime-local"
                value={noteTime}
                onChange={(e) => setNoteTime(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded bg-[#090A0D] border border-[#262B38] text-xs font-mono text-white focus:outline-none focus:border-purple-500"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="space-y-1">
              <label htmlFor="sa-note-author" className="block text-[11px] text-neutral-400">
                专栏作者 / 机构
              </label>
              <input
                id="sa-note-author"
                type="text"
                value={noteAuthor}
                onChange={(e) => setNoteAuthor(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded bg-[#090A0D] border border-[#262B38] text-xs text-white"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="sa-note-rating" className="block text-[11px] text-neutral-400">
                SA 评级 / Quant Rating
              </label>
              <select
                id="sa-note-rating"
                value={noteRating}
                onChange={(e) => setNoteRating(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded bg-[#090A0D] border border-[#262B38] text-xs text-white"
              >
                <option value="Strong Buy">Strong Buy (强烈买入)</option>
                <option value="Buy">Buy (买入)</option>
                <option value="Hold">Hold (持有观望)</option>
                <option value="Sell">Sell (卖出)</option>
                <option value="Strong Sell">Strong Sell (强烈卖出)</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full py-1.5 px-3 rounded bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white transition-colors"
              >
                锚定到 K 线图层
              </button>
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor="sa-note-summary" className="block text-[11px] text-neutral-400">
              付费研报核心摘录（可选，供 AI 结合 K 线盘面深度研判）
            </label>
            <textarea
              id="sa-note-summary"
              rows={2}
              placeholder="粘贴 Seeking Alpha 订阅文章的核心论点、业绩数据或风险提示..."
              value={noteSummary}
              onChange={(e) => setNoteSummary(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded bg-[#090A0D] border border-[#262B38] text-xs text-white focus:outline-none focus:border-purple-500"
            />
          </div>
        </form>
      )}

      {feedNotice && (
        <div className="px-5 py-2 bg-amber-500/10 border-b border-amber-500/25 text-xs text-amber-300">
          {feedNotice}
        </div>
      )}

      {events.length === 0 ? (
        <div className="py-10 px-5 text-center text-xs text-neutral-500">
          {loadingFeed
            ? `正在拉取 ${saTicker} 的 Seeking Alpha 实时舆情与研报...`
            : '当前标的暂无 Seeking Alpha 事件，点击右上角「同步舆情」或「导入订阅研报」锚定至图表。'}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] divide-y lg:divide-y-0 lg:divide-x divide-[#181B23]">
          {/* Left: Chronological Event Timeline */}
          <div className="max-h-[300px] overflow-y-auto divide-y divide-[#161922]">
            {events.map((ev) => {
              const isSelected = selectedEvent?.id === ev.id;
              const pol = ev.aiAnalysis?.polarity ?? ev.baselinePolarity;
              const score = ev.aiAnalysis?.score ?? ev.baselineScore;
              return (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onSelectEvent(ev.id)}
                  className={`w-full text-left px-4 py-2.5 transition-colors flex items-start justify-between gap-3 ${
                    isSelected ? 'bg-[#171C28]' : 'hover:bg-[#12151D]'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                      <span className="font-mono text-neutral-400 tabular-nums">
                        {formatEventTime(ev.publishedAt)}
                      </span>
                      <span className={`font-semibold ${polarityColor(pol)}`}>
                        {POLARITY_LABEL[pol]} {score >= 0 ? `+${score}` : score}
                      </span>
                      <span className="text-neutral-400">
                        {ev.providerName ?? (ev.eventType === 'SUBSCRIBER_NOTE' ? 'SA 订阅' : 'Seeking Alpha')}
                      </span>
                      <span className="text-neutral-500">
                        {ev.eventType === 'SUBSCRIBER_NOTE'
                          ? '订阅研报'
                          : ev.eventType === 'ANALYSIS'
                            ? '深度研报'
                            : '快讯'}
                      </span>
                      {ev.inChartWindow ? (
                        <span className="text-sky-400 font-mono">已锚定K线</span>
                      ) : (
                        <span className="text-neutral-600">窗口外(切4h/1d可见)</span>
                      )}
                    </div>
                    <div className="text-xs text-neutral-100 leading-snug line-clamp-2">
                      {ev.aiAnalysis?.chineseHeadline ?? ev.title}
                    </div>
                  </div>

                  <div className="text-right font-mono tabular-nums text-[11px] shrink-0">
                    <div
                      className={
                        ev.postToNowReturnPct === null
                          ? 'text-neutral-600'
                          : ev.postToNowReturnPct >= 0
                            ? 'text-[#0ECB81]'
                            : 'text-[#F6465D]'
                      }
                    >
                      {ev.postToNowReturnPct !== null ? `发后 ${fmtPct(ev.postToNowReturnPct)}` : '窗口外'}
                    </div>
                    {ev.volumeSpikeRatio !== null && (
                      <div className="text-neutral-500 mt-0.5">
                        量能 {ev.volumeSpikeRatio.toFixed(1)}x
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right: Selected Event Inspector & Gemini Deep Analysis */}
          {selectedEvent && (
            <div className="p-4 space-y-3.5 bg-[#0A0C10] max-h-[300px] overflow-y-auto">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-mono text-purple-300 font-semibold">
                      {formatEventTime(selectedEvent.publishedAt)}
                    </span>
                    <span className="text-neutral-500">· {selectedEvent.author}</span>
                    {selectedEvent.quantRating && (
                      <span className="font-mono text-amber-300">
                        SA Rating: {selectedEvent.quantRating}
                      </span>
                    )}
                  </div>
                  <h3 className="text-xs font-semibold text-white leading-relaxed">
                    {selectedEvent.aiAnalysis?.chineseHeadline ?? selectedEvent.title}
                  </h3>
                  {selectedEvent.aiAnalysis && (
                    <p className="text-[11px] text-neutral-500 leading-snug">
                      原标题：{selectedEvent.title}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={analyzingEventId === selectedEvent.id}
                  onClick={() => onAnalyzeEvent(selectedEvent)}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2563EB] hover:bg-[#3B82F6] disabled:opacity-60 text-xs font-medium text-white transition-colors whitespace-nowrap"
                >
                  {analyzingEventId === selectedEvent.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {analyzingEventId === selectedEvent.id
                      ? '分析中...'
                      : selectedEvent.aiAnalysis
                        ? '重新研判'
                        : 'AI 事件研判'}
                  </span>
                </button>
              </div>

              {/* Event-to-Price Reaction Metrics */}
              <div className="grid grid-cols-4 gap-2 font-mono tabular-nums text-[11px]">
                <div className="p-2 rounded bg-[#0F1117] border border-[#1D2029]">
                  <div className="font-sans text-neutral-500">锚定K线价</div>
                  <div className="text-white font-semibold mt-0.5">
                    {selectedEvent.eventBarPrice !== null
                      ? selectedEvent.eventBarPrice.toLocaleString('en-US', {
                          minimumFractionDigits: precision,
                          maximumFractionDigits: precision,
                        })
                      : '窗口外'}
                  </div>
                </div>
                <div className="p-2 rounded bg-[#0F1117] border border-[#1D2029]">
                  <div className="font-sans text-neutral-500">发后+1根</div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      (selectedEvent.post1BarReturnPct ?? 0) >= 0
                        ? 'text-[#0ECB81]'
                        : 'text-[#F6465D]'
                    }`}
                  >
                    {fmtPct(selectedEvent.post1BarReturnPct)}
                  </div>
                </div>
                <div className="p-2 rounded bg-[#0F1117] border border-[#1D2029]">
                  <div className="font-sans text-neutral-500">发后至今</div>
                  <div
                    className={`font-semibold mt-0.5 ${
                      (selectedEvent.postToNowReturnPct ?? 0) >= 0
                        ? 'text-[#0ECB81]'
                        : 'text-[#F6465D]'
                    }`}
                  >
                    {fmtPct(selectedEvent.postToNowReturnPct)}
                  </div>
                </div>
                <div className="p-2 rounded bg-[#0F1117] border border-[#1D2029]">
                  <div className="font-sans text-neutral-500">量能放大</div>
                  <div className="text-sky-300 font-semibold mt-0.5">
                    {selectedEvent.volumeSpikeRatio !== null
                      ? `${selectedEvent.volumeSpikeRatio.toFixed(2)}x`
                      : '—'}
                  </div>
                </div>
              </div>

              {analysisError && (
                <div className="rounded px-3 py-2 bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                  {analysisError}
                </div>
              )}

              {selectedEvent.aiAnalysis ? (
                <div className="space-y-2.5 text-xs border-t border-[#1A1E28] pt-3">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-sky-400">AI 量化事件深度研判</span>
                    <span className="font-mono text-neutral-500">
                      影响度：{selectedEvent.aiAnalysis.impactLevel} · 评分{' '}
                      {selectedEvent.aiAnalysis.score >= 0
                        ? `+${selectedEvent.aiAnalysis.score}`
                        : selectedEvent.aiAnalysis.score}
                    </span>
                  </div>
                  <div className="space-y-1">
                    <div className="text-[11px] text-neutral-500">核心事件解读</div>
                    <p className="text-neutral-200 leading-relaxed">
                      {selectedEvent.aiAnalysis.eventSummary}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <div className="text-[11px] text-neutral-500">K 线盘面量价验证</div>
                    <p className="text-neutral-300 leading-relaxed">
                      {selectedEvent.aiAnalysis.priceReactionAnalysis}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <div className="text-[11px] text-neutral-500">交易与风控建议</div>
                    <p className="text-emerald-300 leading-relaxed">
                      {selectedEvent.aiAnalysis.tradingThesis}
                    </p>
                  </div>
                  {selectedEvent.aiAnalysis.keyRisks.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-neutral-500">关键风险点</div>
                      <ul className="space-y-0.5 text-neutral-400 text-[11px]">
                        {selectedEvent.aiAnalysis.keyRisks.map((r, i) => (
                          <li key={i}>· {r}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-xs text-neutral-400 leading-relaxed border-t border-[#1A1E28] pt-3 space-y-2">
                  {selectedEvent.summary ? (
                    <p className="text-neutral-300">{selectedEvent.summary}</p>
                  ) : (
                    <p>
                      已将该 Seeking Alpha 事件按精确时间戳锚定至图表 K 线。点击右上角「AI 事件研判」，将结合发布后的真实涨跌幅、成交量异动与当前均线趋势生成结构化交易分析。
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-neutral-500">
                <div className="font-mono">
                  关联标的：
                  {selectedEvent.relatedTickers.length > 0
                    ? selectedEvent.relatedTickers.join(' · ')
                    : selectedEvent.saTicker}
                </div>
                {selectedEvent.link && (
                  <a
                    href={selectedEvent.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
                  >
                    <span>打开 Seeking Alpha 原文</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import type {
  AmbientWorkspaceContext,
  ContextChipDescriptor,
  ContextChipKey,
} from './types.ts';

export interface BuiltAmbientContext {
  snapshot: AmbientWorkspaceContext;
  chips: ContextChipDescriptor[];
  promptBlock: string;
  estimatedTokens: number;
}

function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
  return Number(v).toFixed(digits);
}

/**
 * Serializes the live terminal state into a compact (< 500 tokens) ambient context
 * block plus interactive `@Context` chips so users can inspect or toggle each context slice.
 */
export function buildAmbientWorkspaceContext(
  ctx: AmbientWorkspaceContext,
  enabledOverride?: ContextChipKey[]
): BuiltAmbientContext {
  const enabledSet = new Set<ContextChipKey>(
    enabledOverride ??
      ctx.enabledChips ?? ['symbol_tf', 'strategy', 'selected_region', 'order_ticket', 'portfolio']
  );

  const stratStats =
    ctx.activeStrategy.totalTrades && ctx.activeStrategy.totalTrades > 0
      ? `胜率 ${fmtNum(ctx.activeStrategy.winRatePct, 0)}% · PF ${fmtNum(ctx.activeStrategy.profitFactor, 2)} (${ctx.activeStrategy.totalTrades}笔)`
      : '暂无样本';

  const chips: ContextChipDescriptor[] = [
    {
      key: 'symbol_tf',
      label: `@${ctx.activeSymbol} ${ctx.activeTimeframe}`,
      summary: `现价 ${fmtNum(ctx.currentPrice, ctx.currentPrice >= 100 ? 2 : 4)} (${ctx.change24hPct >= 0 ? '+' : ''}${fmtNum(ctx.change24hPct, 2)}%)`,
      available: true,
      enabled: enabledSet.has('symbol_tf'),
      preview: {
        symbol: ctx.activeSymbol,
        timeframe: ctx.activeTimeframe,
        currentPrice: ctx.currentPrice,
        change24hPct: ctx.change24hPct,
        workspaceMode: ctx.workspaceMode,
      },
    },
    {
      key: 'strategy',
      label: `@策略:${ctx.activeStrategy.name}`,
      summary: `${ctx.activeStrategy.maType}(${ctx.activeStrategy.fastPeriod}/${ctx.activeStrategy.slowPeriod}) · ${stratStats}`,
      available: true,
      enabled: enabledSet.has('strategy'),
      preview: ctx.activeStrategy as unknown as Record<string, unknown>,
    },
    {
      key: 'selected_region',
      label: '@K线框选区间',
      summary: ctx.selectedRegion
        ? `${ctx.selectedRegion.barCount}根 · 振幅 ${fmtNum(ctx.selectedRegion.rangePct, 2)}%`
        : '未框选',
      available: Boolean(ctx.selectedRegion),
      enabled: Boolean(ctx.selectedRegion) && enabledSet.has('selected_region'),
      preview: (ctx.selectedRegion ?? { note: '当前未框选图表区域' }) as Record<string, unknown>,
    },
    {
      key: 'order_ticket',
      label: '@下单台草稿',
      summary: ctx.ticketDraft
        ? `${ctx.ticketDraft.side} ${ctx.ticketDraft.symbol} @ ${fmtNum(ctx.ticketDraft.limitPrice, 2)} · ${ctx.ticketDraft.riskGateStatus}`
        : '无草稿',
      available: Boolean(ctx.ticketDraft),
      enabled: Boolean(ctx.ticketDraft) && enabledSet.has('order_ticket'),
      preview: (ctx.ticketDraft ?? { note: '下单台未填写' }) as Record<string, unknown>,
    },
    {
      key: 'portfolio',
      label: `@${ctx.workspaceMode === 'LIVE' ? '实盘' : '模拟'}账户`,
      summary: `权益 $${fmtNum(ctx.portfolio.totalEquityUsd, 0)} · 持仓 ${ctx.portfolio.positions.length} · 挂单 ${ctx.portfolio.openOrders.length}`,
      available: true,
      enabled: enabledSet.has('portfolio'),
      preview: {
        workspaceMode: ctx.workspaceMode,
        totalEquityUsd: ctx.portfolio.totalEquityUsd,
        availableCashUsd: ctx.portfolio.availableCashUsd,
        futuresCashUsd: ctx.portfolio.futuresCashUsd,
        positionsCount: ctx.portfolio.positions.length,
        openOrdersCount: ctx.portfolio.openOrders.length,
      },
    },
  ];

  const lines: string[] = [];
  lines.push(`[QuantDesk Ambient Context · Workspace=${ctx.workspaceMode}]`);

  if (enabledSet.has('symbol_tf')) {
    lines.push(
      `Market: ${ctx.activeSymbol} | TF=${ctx.activeTimeframe} | Price=${ctx.currentPrice} | 24h=${ctx.change24hPct >= 0 ? '+' : ''}${fmtNum(ctx.change24hPct, 2)}%`
    );
  }
  if (enabledSet.has('strategy')) {
    lines.push(
      `Strategy: ${ctx.activeStrategy.mode} (${ctx.activeStrategy.name}) | MA=${ctx.activeStrategy.maType}(${ctx.activeStrategy.fastPeriod}/${ctx.activeStrategy.slowPeriod}) | LiveBench=${stratStats}`
    );
  }
  if (enabledSet.has('selected_region') && ctx.selectedRegion) {
    const r = ctx.selectedRegion;
    lines.push(
      `SelectedRegion: ${r.barCount} bars | O=${r.openPrice} H=${r.highPrice} L=${r.lowPrice} C=${r.closePrice} | Chg=${fmtNum(r.priceChangePct, 2)}% Range=${fmtNum(r.rangePct, 2)}%`
    );
  }
  if (enabledSet.has('order_ticket') && ctx.ticketDraft) {
    const t = ctx.ticketDraft;
    lines.push(
      `TicketDraft: ${t.marketType} ${t.side} ${t.orderType} ${t.symbol} qty=${t.quantity} px=${t.limitPrice} lev=${t.leverage}x SL=${t.stopLossPrice ?? 'none'} TP1=${t.takeProfitPrice ?? 'none'} TP2=${t.takeProfit2Price ?? 'none'} riskBudget=${t.riskBudgetPct}% gate=${t.riskGateStatus}${t.riskGateReason ? `(${t.riskGateReason.slice(0, 60)})` : ''}`
    );
  }
  if (enabledSet.has('portfolio')) {
    const posStr =
      ctx.portfolio.positions.length > 0
        ? ctx.portfolio.positions
            .slice(0, 4)
            .map(
              (p) =>
                `${p.symbol}:${p.side} qty=${p.quantity} avg=${p.avgEntryPrice}${p.unrealizedPnlPct !== undefined ? `(${fmtNum(p.unrealizedPnlPct, 1)}%)` : ''}`
            )
            .join(', ')
        : 'none';
    const ordStr =
      ctx.portfolio.openOrders.length > 0
        ? ctx.portfolio.openOrders
            .slice(0, 4)
            .map((o) => `#${o.id}:${o.side} ${o.symbol} ${o.quantity}@${o.price}`)
            .join(', ')
        : 'none';
    lines.push(
      `Account: Equity=$${fmtNum(ctx.portfolio.totalEquityUsd, 2)} Cash=$${fmtNum(ctx.portfolio.availableCashUsd, 2)} FutCash=$${fmtNum(ctx.portfolio.futuresCashUsd, 2)}`
    );
    lines.push(`Positions: ${posStr}`);
    lines.push(`OpenOrders: ${ordStr}`);
  }
  if (ctx.activeRadarSignal) {
    const s = ctx.activeRadarSignal;
    lines.push(
      `ActiveRadarSignal: ${s.kind} score=${s.score} entry=${s.entryPrice ?? 'N/A'} sl=${s.stopLossPrice ?? 'N/A'} tp1=${s.tp1Price ?? 'N/A'} tp2=${s.tp2Price ?? 'N/A'} rr=${s.riskRewardRatio ?? 'N/A'} | ${s.plainSummary.slice(0, 140)}`
    );
  }

  let promptBlock = lines.join('\n');
  // Hard budget cap: keep strictly under ~500 tokens (~1600 chars)
  if (promptBlock.length > 1600) {
    promptBlock = `${promptBlock.slice(0, 1580)}\n...(truncated)`;
  }

  return {
    snapshot: { ...ctx, enabledChips: Array.from(enabledSet) },
    chips,
    promptBlock,
    estimatedTokens: Math.ceil(promptBlock.length / 3.4),
  };
}

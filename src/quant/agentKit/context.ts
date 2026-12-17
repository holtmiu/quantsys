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
 * Serializes the live terminal state into a compact (< 550 tokens) ambient context
 * block plus interactive `@Context` capsules:
 * `@当前标的传感器`, `@多策略胜率参考`, `@实盘持仓与杠杆`, `@SA舆情` (+ `@K线框选区间` / `@下单台草稿`).
 */
export function buildAmbientWorkspaceContext(
  ctx: AmbientWorkspaceContext,
  enabledOverride?: ContextChipKey[]
): BuiltAmbientContext {
  const enabledSet = new Set<ContextChipKey>(
    enabledOverride ??
      ctx.enabledChips ?? [
        'symbol_tf',
        'strategy',
        'portfolio',
        'sa_sentiment',
        'selected_region',
        'order_ticket',
      ]
  );

  const tel = ctx.telemetrySummary ?? null;
  const priceDigits = ctx.currentPrice >= 100 ? 2 : 4;
  const sensorSummary = tel
    ? `${ctx.activeSymbol} ${ctx.activeTimeframe} · 现价 ${fmtNum(ctx.currentPrice, priceDigits)} · Z=${tel.zScore20 !== null ? `${tel.zScore20 >= 0 ? '+' : ''}${fmtNum(tel.zScore20, 2)}σ` : 'N/A'} · 区间 ${tel.dealingRangePct}%`
    : `${ctx.activeSymbol} ${ctx.activeTimeframe} · 现价 ${fmtNum(ctx.currentPrice, priceDigits)} (${ctx.change24hPct >= 0 ? '+' : ''}${fmtNum(ctx.change24hPct, 2)}%)`;

  const stratStats =
    ctx.activeStrategy.longWinRatePct !== undefined || ctx.activeStrategy.shortWinRatePct !== undefined
      ? `多 ${fmtNum(ctx.activeStrategy.longWinRatePct, 0)}%(PF ${fmtNum(ctx.activeStrategy.longProfitFactor, 2)}) · 空 ${fmtNum(ctx.activeStrategy.shortWinRatePct, 0)}%(PF ${fmtNum(ctx.activeStrategy.shortProfitFactor, 2)})`
      : ctx.activeStrategy.totalTrades && ctx.activeStrategy.totalTrades > 0
        ? `胜率 ${fmtNum(ctx.activeStrategy.winRatePct, 0)}% · PF ${fmtNum(ctx.activeStrategy.profitFactor, 2)} (${ctx.activeStrategy.totalTrades}笔)`
        : '双向实时统计就绪';

  const effLev =
    ctx.portfolio.totalEffectiveLeverage !== undefined
      ? `${fmtNum(ctx.portfolio.totalEffectiveLeverage, 2)}x`
      : '0.00x';
  const nakedCount =
    ctx.portfolio.nakedPositionCount ??
    ctx.portfolio.positions.filter((p) => p.hasStopLoss === false).length;

  const sent = ctx.sentimentSummary ?? null;
  const sentSummary = sent
    ? `${sent.eventCount}条研报/快讯 · 综合 ${sent.saCompositeScore !== null ? (sent.saCompositeScore >= 0 ? `+${fmtNum(sent.saCompositeScore, 2)}` : fmtNum(sent.saCompositeScore, 2)) : '中性'}${sent.fundingRatePct !== null && sent.fundingRatePct !== undefined ? ` · 费率 ${fmtNum(sent.fundingRatePct, 4)}%` : ''}`
    : '实时同步 SA 舆情与费率';

  const chips: ContextChipDescriptor[] = [
    {
      key: 'symbol_tf',
      label: '@当前标的传感器',
      summary: sensorSummary,
      available: true,
      enabled: enabledSet.has('symbol_tf'),
      preview: {
        symbol: ctx.activeSymbol,
        timeframe: ctx.activeTimeframe,
        currentPrice: ctx.currentPrice,
        change24hPct: ctx.change24hPct,
        telemetry: tel,
        activeRadarSignal: ctx.activeRadarSignal ?? null,
      },
    },
    {
      key: 'strategy',
      label: '@多策略胜率参考',
      summary: `${ctx.activeStrategy.name} · ${stratStats}`,
      available: true,
      enabled: enabledSet.has('strategy'),
      preview: {
        activeStrategy: ctx.activeStrategy,
        strategyMatrix: ctx.strategyMatrixSummary ?? [],
      },
    },
    {
      key: 'portfolio',
      label: `@${ctx.workspaceMode === 'LIVE' ? '实盘' : '模拟'}持仓与杠杆`,
      summary: `权益 $${fmtNum(ctx.portfolio.totalEquityUsd, 0)} · 总杠杆 ${effLev} · 持仓 ${ctx.portfolio.positions.length}${nakedCount > 0 ? ` (${nakedCount}笔无止损)` : ''}`,
      available: true,
      enabled: enabledSet.has('portfolio'),
      preview: {
        workspaceMode: ctx.workspaceMode,
        totalEquityUsd: ctx.portfolio.totalEquityUsd,
        totalEffectiveLeverage: ctx.portfolio.totalEffectiveLeverage ?? 0,
        nakedPositionCount: nakedCount,
        sectorConcentrationNote: ctx.portfolio.sectorConcentrationNote ?? null,
        positions: ctx.portfolio.positions,
        openOrdersCount: ctx.portfolio.openOrders.length,
      },
    },
    {
      key: 'sa_sentiment',
      label: '@SA舆情',
      summary: sentSummary,
      available: true,
      enabled: enabledSet.has('sa_sentiment'),
      preview: (sent ?? { note: '可在对话中通过工具拉取完整 SA 舆情与实时联网搜索' }) as Record<
        string,
        unknown
      >,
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
  ];

  const lines: string[] = [];
  lines.push(`[QuantDesk Ambient Telemetry · Workspace=${ctx.workspaceMode}]`);

  if (enabledSet.has('symbol_tf')) {
    lines.push(
      `Market: ${ctx.activeSymbol} | TF=${ctx.activeTimeframe} | Price=${ctx.currentPrice} | 24h=${ctx.change24hPct >= 0 ? '+' : ''}${fmtNum(ctx.change24hPct, 2)}%`
    );
    if (tel) {
      const resTxt = tel.nearestResistance
        ? `${tel.nearestResistance.label}@${tel.nearestResistance.price}(+${tel.nearestResistance.distancePct}%)`
        : 'none';
      const supTxt = tel.nearestSupport
        ? `${tel.nearestSupport.label}@${tel.nearestSupport.price}(${tel.nearestSupport.distancePct}%)`
        : 'none';
      lines.push(
        `Sensors: ICT=${tel.ictBias} Zone=${tel.zone}(${tel.dealingRangePct}%) MA=${tel.maAlignment} Z20=${tel.zScore20 ?? 'N/A'} Keltner=${tel.keltnerState} POC=${tel.pocPrice ?? 'N/A'} | NearestRes=${resTxt} | NearestSup=${supTxt}`
      );
    }
    if (ctx.activeRadarSignal) {
      const sig = ctx.activeRadarSignal;
      const act = sig.actionability ?? (sig.kind === 'ANOMALY_MOVE' ? 'WATCH_ONLY' : 'ACTIONABLE');
      const dir = sig.direction ?? 'NEUTRAL';
      const isActionable = act === 'ACTIONABLE' || act === 'HOLDING_MANAGEMENT';
      const planStr =
        isActionable && sig.entryPrice !== undefined && sig.stopLossPrice !== undefined
          ? `Entry=${sig.entryPrice} SL=${sig.stopLossPrice} TP1=${sig.tp1Price ?? 'N/A'}(${sig.tp1Source ?? 'UNSPECIFIED'}) TP2=${sig.tp2Price ?? 'N/A'}(${sig.tp2Source ?? 'UNSPECIFIED'}) RR=${sig.riskRewardRatio ?? 'N/A'}`
          : 'NO_EXECUTABLE_PLAN(observation_only)';
      lines.push(
        `ActiveRadarSignal: kind=${sig.kind} actionability=${act} dir=${dir} score=${sig.score} | ${planStr}`
      );
    }
  }
  if (enabledSet.has('strategy')) {
    lines.push(
      `StrategyRef(ProbabilisticOnly): Active=${ctx.activeStrategy.mode}(${ctx.activeStrategy.name}) | ${stratStats}`
    );
    if (ctx.strategyMatrixSummary && ctx.strategyMatrixSummary.length > 0) {
      const matrixLine = ctx.strategyMatrixSummary
        .slice(0, 4)
        .map(
          (r) =>
            `${r.shortName}[${r.instantState}]:L=${fmtNum(r.longWinRatePct, 0)}%/PF${fmtNum(r.longProfitFactor, 1)},S=${fmtNum(r.shortWinRatePct, 0)}%/PF${fmtNum(r.shortProfitFactor, 1)}`
        )
        .join(' | ');
      lines.push(`StrategyMatrix: ${matrixLine}`);
    }
  }
  if (enabledSet.has('portfolio')) {
    const posStr =
      ctx.portfolio.positions.length > 0
        ? ctx.portfolio.positions
            .slice(0, 6)
            .map(
              (p) =>
                `${p.symbol}:${p.side} qty=${p.quantity} avg=${p.avgEntryPrice}${p.unrealizedPnlUsd !== undefined ? ` pnl=$${fmtNum(p.unrealizedPnlUsd, 1)}` : ''}${p.hasStopLoss === false ? '[NO_SL!]' : ''}`
            )
            .join(', ')
        : 'none';
    lines.push(
      `Account: Equity=$${fmtNum(ctx.portfolio.totalEquityUsd, 2)} SpotCash=$${fmtNum(ctx.portfolio.availableCashUsd, 2)} FutCash=$${fmtNum(ctx.portfolio.futuresCashUsd, 2)} TrueTotalLeverage=${effLev}${ctx.portfolio.sectorConcentrationNote ? ` | ${ctx.portfolio.sectorConcentrationNote}` : ''}`
    );
    lines.push(`Positions: ${posStr}`);
  }
  if (enabledSet.has('sa_sentiment') && sent) {
    const hl = sent.topHeadlines
      .slice(0, 3)
      .map((h) => `[${h.polarity}] ${h.title.slice(0, 65)}`)
      .join(' ; ');
    lines.push(
      `LocalSentiment: count=${sent.eventCount} score=${sent.saCompositeScore ?? 'N/A'} funding=${sent.fundingRatePct ?? 'N/A'}% oi24h=${sent.oiChangePct24h ?? 'N/A'}%${hl ? ` | Headlines: ${hl}` : ''}`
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
      `TicketDraft: ${t.marketType} ${t.side} ${t.orderType} ${t.symbol} qty=${t.quantity} px=${t.limitPrice} lev=${t.leverage}x SL=${t.stopLossPrice ?? 'none'} TP1=${t.takeProfitPrice ?? 'none'} gate=${t.riskGateStatus}`
    );
  }

  let promptBlock = lines.join('\n');
  if (promptBlock.length > 1850) {
    promptBlock = `${promptBlock.slice(0, 1830)}\n...(truncated)`;
  }

  return {
    snapshot: { ...ctx, enabledChips: Array.from(enabledSet) },
    chips,
    promptBlock,
    estimatedTokens: Math.ceil(promptBlock.length / 3.4),
  };
}

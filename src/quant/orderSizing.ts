import type {
  ExecutionMode,
  FuturesOrderAction,
  MarketType,
  OrderSide,
} from './types';

export interface WalletBalancesContext {
  executionMode: ExecutionMode;
  paperCashUsd: number;
  paperFuturesCashUsd?: number;
  liveSpotAvailableUsd: number;
  liveFuturesAvailableUsd: number;
  liveEarnUsd: number;
  liveAccountSynced: boolean;
}

export interface ComputeOrderPlanParams {
  wallet: WalletBalancesContext;
  requestedMarketType?: MarketType;
  currentMarketType: MarketType;
  allowFuturesAutoRoute?: boolean;
  supportsFutures: boolean;
  side: OrderSide;
  requestedFuturesAction?: FuturesOrderAction;
  entryPrice: number;
  leverage: number;
  lotSize: number;
  qtyPrecision: number;
  contractMultiplier?: number;
  requestedQty?: number;
  allocationPct?: number;
  maxOrderNotionalUsd?: number;
  holdingQty?: number;
  minNotionalUsd?: number;
  /** Optional structural stop-loss price enabling risk-based sizing (以损定仓) */
  stopLossPrice?: number;
  /** Max allowed loss per trade as % of total equity (e.g. 0.5 => 0.5% equity risk) */
  riskBudgetPct?: number;
  /** Total account equity in USD used as the denominator for riskBudgetPct */
  accountEquityUsd?: number;
}

export interface WalletSwitchSuggestion {
  targetMarketType: MarketType;
  targetFuturesAction?: FuturesOrderAction;
  targetSide: OrderSide;
  availableUsd: number;
  label: string;
  reason: string;
}

export interface RiskBasedSizingSummary {
  enabled: boolean;
  riskBudgetPct: number;
  maxRiskUsd: number;
  stopDistancePct: number;
  estimatedMaxLossUsd: number;
  equityPctAtRisk: number;
  cappedByBuyingPower: boolean;
}

export interface ExecutableOrderPlan {
  resolvedMarketType: MarketType;
  resolvedFuturesAction?: FuturesOrderAction;
  resolvedSide: OrderSide;
  resolvedLeverage: number;
  quantity: number;
  notionalUsd: number;
  requiredMarginUsd: number;
  activeWalletAvailableUsd: number;
  autoRoutedNote?: string;
  balanceSufficient: boolean;
  balanceWarning?: string;
  switchSuggestion?: WalletSwitchSuggestion;
  riskBasedSizing?: RiskBasedSizingSummary;
}

export function roundQtyDown(rawQty: number, lotSize: number, qtyPrecision: number): number {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  const safeLot = lotSize > 0 ? lotSize : Math.pow(10, -Math.max(qtyPrecision, 4));
  const steps = Math.floor(rawQty / safeLot + 1e-12);
  const aligned = steps * safeLot;
  const decimals =
    safeLot >= 1
      ? 0
      : Math.max(qtyPrecision, Math.min(8, Math.ceil(-Math.log10(safeLot))));
  return Number(aligned.toFixed(decimals));
}

export function roundQtyUp(rawQty: number, lotSize: number, qtyPrecision: number): number {
  if (!Number.isFinite(rawQty) || rawQty <= 0) return 0;
  const safeLot = lotSize > 0 ? lotSize : Math.pow(10, -Math.max(qtyPrecision, 4));
  const steps = Math.ceil(rawQty / safeLot - 1e-12);
  const aligned = steps * safeLot;
  const decimals =
    safeLot >= 1
      ? 0
      : Math.max(qtyPrecision, Math.min(8, Math.ceil(-Math.log10(safeLot))));
  return Number(aligned.toFixed(decimals));
}

export function getActiveWalletAvailableUsd(
  wallet: WalletBalancesContext,
  marketType: MarketType
): number {
  if (wallet.executionMode !== 'LIVE' || !wallet.liveAccountSynced) {
    if (marketType === 'FUTURES' && wallet.paperFuturesCashUsd !== undefined) {
      return Math.max(0, wallet.paperFuturesCashUsd);
    }
    return Math.max(0, wallet.paperCashUsd);
  }
  return marketType === 'FUTURES'
    ? Math.max(0, wallet.liveFuturesAvailableUsd)
    : Math.max(0, wallet.liveSpotAvailableUsd);
}

/**
 * Returns exchange minimum notional in USDT (e.g. Binance USD-M Futures BTCUSDT requires >= 100 USDT,
 * ETHUSDT >= 20 USDT, while Spot BTCUSDT requires >= 5 USDT).
 */
export function getExchangeMinNotionalUsd(symbol: string, marketType: MarketType): number {
  const base = symbol.split('/')[0].split('.')[0].toUpperCase();
  if (marketType === 'FUTURES') {
    if (base === 'BTC') return 100;
    if (base === 'ETH') return 20;
    return 6;
  }
  return 6;
}

/**
 * Evaluates live/paper wallet sufficiency for the order currently typed into the ticket,
 * and suggests a one-click Spot <-> Futures switch whenever the other wallet has funds.
 */
export function evaluateTicketBalance(params: {
  wallet: WalletBalancesContext;
  marketType: MarketType;
  side: OrderSide;
  futuresAction?: FuturesOrderAction;
  supportsFutures: boolean;
  quantity: number;
  entryPrice: number;
  leverage: number;
  contractMultiplier?: number;
  holdingQty?: number;
  minNotionalUsd?: number;
}): {
  isOpening: boolean;
  notionalUsd: number;
  requiredMarginUsd: number;
  activeAvailableUsd: number;
  sufficient: boolean;
  warning?: string;
  switchSuggestion?: WalletSwitchSuggestion;
} {
  const {
    wallet,
    marketType,
    side,
    futuresAction,
    supportsFutures,
    quantity,
    entryPrice,
    leverage,
    contractMultiplier = 1,
    holdingQty = 0,
    minNotionalUsd = marketType === 'FUTURES' ? 6 : 6,
  } = params;

  const isOpening =
    marketType === 'FUTURES'
      ? futuresAction === 'OPEN_LONG' || futuresAction === 'OPEN_SHORT' || !futuresAction
      : side === 'BUY';

  const safeQty = Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
  const safePrice = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 0;
  const notionalUsd = Number((safeQty * safePrice * contractMultiplier).toFixed(2));
  const safeLev = marketType === 'FUTURES' ? Math.max(1, Math.min(20, leverage)) : 1;
  const requiredMarginUsd = Number((notionalUsd / safeLev).toFixed(2));
  const activeAvailableUsd = getActiveWalletAvailableUsd(wallet, marketType);

  if (wallet.executionMode !== 'LIVE' || !wallet.liveAccountSynced) {
    if (!isOpening) {
      return {
        isOpening: false,
        notionalUsd,
        requiredMarginUsd: 0,
        activeAvailableUsd,
        sufficient: true,
      };
    }
    const sufficient = requiredMarginUsd <= activeAvailableUsd * 1.0001;
    let paperSwitch: WalletSwitchSuggestion | undefined;
    if (!sufficient && wallet.paperFuturesCashUsd !== undefined) {
      if (marketType === 'SPOT' && side === 'BUY' && supportsFutures && wallet.paperFuturesCashUsd >= requiredMarginUsd / Math.max(1, safeLev)) {
        paperSwitch = {
          targetMarketType: 'FUTURES',
          targetFuturesAction: 'OPEN_LONG',
          targetSide: 'BUY',
          availableUsd: wallet.paperFuturesCashUsd,
          label: `切至模拟合约开多（合约可用 $${wallet.paperFuturesCashUsd.toFixed(2)}）`,
          reason: '模拟现货余额不足，可直接切换模拟合约或前往账户页划转资金',
        };
      } else if (marketType === 'FUTURES' && futuresAction === 'OPEN_LONG' && wallet.paperCashUsd >= notionalUsd) {
        paperSwitch = {
          targetMarketType: 'SPOT',
          targetSide: 'BUY',
          availableUsd: wallet.paperCashUsd,
          label: `切至模拟现货买入（现货可用 $${wallet.paperCashUsd.toFixed(2)}）`,
          reason: '模拟合约保证金不足，可切回现货或前往「账户资产」划转 USDT',
        };
      }
    }
    const label = marketType === 'FUTURES' ? '模拟合约可用保证金' : '模拟现货可用资金';
    return {
      isOpening: true,
      notionalUsd,
      requiredMarginUsd,
      activeAvailableUsd,
      sufficient,
      warning: sufficient
        ? undefined
        : `${label}不足：需 $${requiredMarginUsd.toFixed(2)}，当前可用 $${activeAvailableUsd.toFixed(2)}（可前往「账户资产」实时划转）。`,
      switchSuggestion: paperSwitch,
    };
  }

  // Live mode closing / selling checks holding quantity
  if (!isOpening) {
    if (safeQty > holdingQty * 1.0001 && holdingQty >= 0) {
      const targetName =
        marketType === 'FUTURES'
          ? futuresAction === 'CLOSE_SHORT'
            ? '合约空头'
            : '合约多头'
          : '现货';
      return {
        isOpening: false,
        notionalUsd,
        requiredMarginUsd: 0,
        activeAvailableUsd,
        sufficient: false,
        warning: `实盘${targetName}可平数量不足：委托 ${safeQty}，当前可平 ${Number(holdingQty.toFixed(6))}`,
      };
    }
    return {
      isOpening: false,
      notionalUsd,
      requiredMarginUsd: 0,
      activeAvailableUsd,
      sufficient: true,
    };
  }

  // Opening order in LIVE mode
  const sufficient =
    requiredMarginUsd <= activeAvailableUsd * 0.999 &&
    (notionalUsd === 0 || notionalUsd >= minNotionalUsd * 0.99);

  if (notionalUsd > 0 && notionalUsd < minNotionalUsd * 0.99) {
    return {
      isOpening: true,
      notionalUsd,
      requiredMarginUsd,
      activeAvailableUsd,
      sufficient: false,
      warning: `单笔名义价值 $${notionalUsd.toFixed(2)} 低于交易所最小下单额 ($${minNotionalUsd} USDT)，请调高数量或适当使用杠杆。`,
    };
  }

  if (requiredMarginUsd <= activeAvailableUsd * 0.999) {
    return {
      isOpening: true,
      notionalUsd,
      requiredMarginUsd,
      activeAvailableUsd,
      sufficient: true,
    };
  }

  // Insufficient in active wallet — check whether the alternate wallet has usable USDT
  let switchSuggestion: WalletSwitchSuggestion | undefined;
  if (
    marketType === 'SPOT' &&
    side === 'BUY' &&
    supportsFutures &&
    wallet.liveFuturesAvailableUsd >= Math.max(2, minNotionalUsd / Math.max(1, safeLev))
  ) {
    switchSuggestion = {
      targetMarketType: 'FUTURES',
      targetFuturesAction: 'OPEN_LONG',
      targetSide: 'BUY',
      availableUsd: wallet.liveFuturesAvailableUsd,
      label: `切至永续合约开多（合约可用 $${wallet.liveFuturesAvailableUsd.toFixed(2)}）`,
      reason: '现货 USDT 不足，可直接用 U本位合约保证金开多',
    };
  } else if (
    marketType === 'FUTURES' &&
    futuresAction === 'OPEN_LONG' &&
    wallet.liveSpotAvailableUsd >= minNotionalUsd
  ) {
    switchSuggestion = {
      targetMarketType: 'SPOT',
      targetSide: 'BUY',
      availableUsd: wallet.liveSpotAvailableUsd,
      label: `切至现货买入（现货可用 $${wallet.liveSpotAvailableUsd.toFixed(2)}）`,
      reason: '合约保证金不足，可直接用现货可用 USDT 买入',
    };
  }

  const walletLabel = marketType === 'FUTURES' ? 'U本位合约可用保证金' : '现货可用 USDT';
  let warning = `${walletLabel}不足：本单需 $${requiredMarginUsd.toFixed(2)}，当前仅 $${activeAvailableUsd.toFixed(2)}。`;

  if (!switchSuggestion) {
    if (marketType === 'SPOT' && wallet.liveEarnUsd >= minNotionalUsd) {
      warning += ` 检测到 $${wallet.liveEarnUsd.toFixed(2)} 在币安活期理财，可先赎回至现货或划转至 U本位合约钱包。`;
    } else if (marketType === 'FUTURES' && wallet.liveSpotAvailableUsd < minNotionalUsd && wallet.liveEarnUsd >= minNotionalUsd) {
      warning += ` 检测到 $${wallet.liveEarnUsd.toFixed(2)} 在活期理财，请先赎回并划转至 U本位合约钱包后再开仓。`;
    } else if (marketType === 'FUTURES' && futuresAction === 'OPEN_SHORT' && wallet.liveSpotAvailableUsd >= minNotionalUsd) {
      warning += ` 现货钱包有 $${wallet.liveSpotAvailableUsd.toFixed(2)} USDT，请先在币安将 USDT 划转至 U本位合约钱包即可开空。`;
    }
  }

  return {
    isOpening: true,
    notionalUsd,
    requiredMarginUsd,
    activeAvailableUsd,
    sufficient: false,
    warning,
    switchSuggestion,
  };
}

/**
 * Computes an executable quantity and optimal Spot/Futures wallet routing whenever the user
 * clicks a Strategy Radar prefill button or quick percentage button.
 *
 * Guarantees that strategy buttons NEVER leave a stale oversized default (e.g. 0.1 BTC = $4,705)
 * when the real Binance account only has smaller Spot or Futures USDT balances.
 */
export function computeExecutableOrderPlan(params: ComputeOrderPlanParams): ExecutableOrderPlan {
  const {
    wallet,
    requestedMarketType,
    currentMarketType,
    allowFuturesAutoRoute = false,
    supportsFutures,
    side,
    requestedFuturesAction,
    entryPrice,
    leverage,
    lotSize,
    qtyPrecision,
    contractMultiplier = 1,
    requestedQty,
    allocationPct = 0.25,
    maxOrderNotionalUsd = 50000,
    holdingQty = 0,
    minNotionalUsd = 6,
    stopLossPrice,
    riskBudgetPct,
    accountEquityUsd,
  } = params;

  const isShortOpen =
    requestedFuturesAction === 'OPEN_SHORT' ||
    (requestedMarketType === 'FUTURES' && side === 'SELL' && !requestedFuturesAction);

  let resolvedMarketType: MarketType;
  let autoRoutedNote: string | undefined;

  if (isShortOpen) {
    resolvedMarketType = supportsFutures ? 'FUTURES' : 'SPOT';
  } else if (requestedMarketType) {
    resolvedMarketType =
      requestedMarketType === 'FUTURES' && !supportsFutures ? 'SPOT' : requestedMarketType;
  } else {
    // Preserve user's active tab when possible
    resolvedMarketType = supportsFutures ? currentMarketType : 'SPOT';
  }

  let resolvedFuturesAction: FuturesOrderAction | undefined =
    resolvedMarketType === 'FUTURES'
      ? requestedFuturesAction ?? (side === 'SELL' ? 'OPEN_SHORT' : 'OPEN_LONG')
      : undefined;

  const isOpeningLong =
    (resolvedMarketType === 'SPOT' && side === 'BUY') ||
    (resolvedMarketType === 'FUTURES' && resolvedFuturesAction === 'OPEN_LONG');

  // Smart LIVE wallet auto-routing for opening LONG orders when allowed:
  // If Spot has insufficient USDT (< minNotionalUsd) while Futures wallet has usable USDT, auto-route to Futures OPEN_LONG!
  if (
    allowFuturesAutoRoute &&
    isOpeningLong &&
    supportsFutures &&
    wallet.executionMode === 'LIVE' &&
    wallet.liveAccountSynced
  ) {
    const safeLev = Math.max(1, Math.min(20, Math.round(leverage || 2)));
    if (
      resolvedMarketType === 'SPOT' &&
      wallet.liveSpotAvailableUsd < minNotionalUsd &&
      wallet.liveFuturesAvailableUsd * safeLev >= minNotionalUsd
    ) {
      resolvedMarketType = 'FUTURES';
      resolvedFuturesAction = 'OPEN_LONG';
      autoRoutedNote = `现货可用 $${wallet.liveSpotAvailableUsd.toFixed(2)} 不足，已自动切换「永续合约 · 开多」(合约可用 $${wallet.liveFuturesAvailableUsd.toFixed(2)})`;
    } else if (
      resolvedMarketType === 'FUTURES' &&
      wallet.liveFuturesAvailableUsd * safeLev < minNotionalUsd &&
      wallet.liveSpotAvailableUsd >= minNotionalUsd &&
      !requestedMarketType
    ) {
      resolvedMarketType = 'SPOT';
      resolvedFuturesAction = undefined;
      autoRoutedNote = `合约可用保证金不足，已自动切换「现货买入」(现货可用 $${wallet.liveSpotAvailableUsd.toFixed(2)})`;
    }
  }

  const resolvedSide: OrderSide =
    resolvedMarketType === 'FUTURES' && resolvedFuturesAction
      ? resolvedFuturesAction === 'OPEN_LONG' || resolvedFuturesAction === 'CLOSE_SHORT'
        ? 'BUY'
        : 'SELL'
      : side;

  const resolvedLeverage =
    resolvedMarketType === 'FUTURES' ? Math.max(1, Math.min(20, Math.round(leverage || 1))) : 1;

  const isOpening =
    resolvedMarketType === 'FUTURES'
      ? resolvedFuturesAction === 'OPEN_LONG' || resolvedFuturesAction === 'OPEN_SHORT'
      : resolvedSide === 'BUY';

  const activeWalletAvailableUsd = getActiveWalletAvailableUsd(wallet, resolvedMarketType);
  const safePrice = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 1;
  const safeMult = contractMultiplier > 0 ? contractMultiplier : 1;

  let quantity = 0;
  let riskBasedSizing: RiskBasedSizingSummary | undefined;

  // Resolve valid stop-distance for risk-based position sizing (以损定仓)
  const effectiveEquityUsd =
    accountEquityUsd !== undefined && Number.isFinite(accountEquityUsd) && accountEquityUsd > 0
      ? accountEquityUsd
      : activeWalletAvailableUsd;
  const effectiveRiskPct =
    riskBudgetPct !== undefined && Number.isFinite(riskBudgetPct) && riskBudgetPct > 0
      ? Math.max(0.1, Math.min(5, riskBudgetPct))
      : 0.5;
  const isLongDirection = resolvedSide === 'BUY';
  const hasValidDirectionalStop =
    isOpening &&
    stopLossPrice !== undefined &&
    Number.isFinite(stopLossPrice) &&
    stopLossPrice > 0 &&
    ((isLongDirection && stopLossPrice < safePrice * 0.9992) ||
      (!isLongDirection && stopLossPrice > safePrice * 1.0008));
  const stopDistanceRatio = hasValidDirectionalStop
    ? Math.abs(safePrice - stopLossPrice!) / safePrice
    : 0;
  const useRiskBasedSizing =
    hasValidDirectionalStop &&
    stopDistanceRatio >= 0.0008 &&
    !(requestedQty && requestedQty > 0) &&
    effectiveEquityUsd > 0;

  if (!isOpening) {
    // Selling / closing: honor requestedQty capped to holdingQty if known, otherwise allocationPct * holdingQty
    const baseQty =
      requestedQty && requestedQty > 0
        ? holdingQty > 0
          ? Math.min(requestedQty, holdingQty)
          : requestedQty
        : holdingQty * Math.max(0.05, Math.min(1, allocationPct));
    quantity = roundQtyDown(baseQty, lotSize, qtyPrecision);
    if (quantity <= 0 && baseQty > 0) {
      quantity = roundQtyUp(lotSize, lotSize, qtyPrecision);
    }
  } else {
    // Opening buy/long/short: compute executable quantity from active wallet balance or risk-budget sizing
    const feeSafetyFactor = 0.97;
    const maxNotionalCap =
      Number.isFinite(maxOrderNotionalUsd) && maxOrderNotionalUsd > 0
        ? maxOrderNotionalUsd * 0.95
        : Number.POSITIVE_INFINITY;
    const maxBuyingPowerUsd = Math.min(
      activeWalletAvailableUsd * resolvedLeverage * feeSafetyFactor,
      maxNotionalCap
    );
    const pct = Math.max(0.05, Math.min(1, allocationPct));

    if (maxBuyingPowerUsd >= minNotionalUsd) {
      let targetNotional: number;
      let cappedByBuyingPower = false;
      if (requestedQty && requestedQty > 0) {
        const reqNotional = requestedQty * safePrice * safeMult;
        // Never allow a hardcoded suggestion (e.g. $1000) to overshoot real available buying power
        targetNotional = Math.min(reqNotional, maxBuyingPowerUsd);
      } else if (useRiskBasedSizing) {
        const maxRiskUsd = effectiveEquityUsd * (effectiveRiskPct / 100);
        // Position notional such that hitting stopLossPrice loses at most maxRiskUsd
        const rawRiskNotional = maxRiskUsd / stopDistanceRatio;
        cappedByBuyingPower = rawRiskNotional > maxBuyingPowerUsd;
        targetNotional = Math.min(rawRiskNotional, maxBuyingPowerUsd);
      } else {
        targetNotional = activeWalletAvailableUsd * resolvedLeverage * pct * feeSafetyFactor;
        targetNotional = Math.min(targetNotional, maxBuyingPowerUsd);
      }

      // If tranche percentage falls below Binance minNotional ($6-$10) while total buying power can afford minNotional, bump cleanly to minNotional * 1.08
      if (targetNotional < minNotionalUsd) {
        targetNotional = Math.min(minNotionalUsd * 1.08, maxBuyingPowerUsd);
      }

      quantity = roundQtyDown(targetNotional / (safePrice * safeMult), lotSize, qtyPrecision);
      // Ensure rounding down didn't push below minNotional when 1 more lot still fits in buying power
      if (quantity * safePrice * safeMult < minNotionalUsd) {
        const bumped = roundQtyUp((minNotionalUsd * 1.02) / (safePrice * safeMult), lotSize, qtyPrecision);
        if (bumped * safePrice * safeMult <= maxBuyingPowerUsd * 1.01) {
          quantity = bumped;
        }
      }

      if (hasValidDirectionalStop && effectiveEquityUsd > 0) {
        const finalNotional = quantity * safePrice * safeMult;
        const estMaxLoss = Number((finalNotional * stopDistanceRatio).toFixed(2));
        riskBasedSizing = {
          enabled: useRiskBasedSizing,
          riskBudgetPct: Number(effectiveRiskPct.toFixed(2)),
          maxRiskUsd: Number((effectiveEquityUsd * (effectiveRiskPct / 100)).toFixed(2)),
          stopDistancePct: Number((stopDistanceRatio * 100).toFixed(2)),
          estimatedMaxLossUsd: estMaxLoss,
          equityPctAtRisk: Number(((estMaxLoss / effectiveEquityUsd) * 100).toFixed(2)),
          cappedByBuyingPower,
        };
      }
    } else {
      // Wallet doesn't even cover minNotional — still populate a clean minimum executable sample qty (around minNotional, NOT stale 0.1 BTC = $4,705!)
      const minQty = roundQtyUp((minNotionalUsd * 1.08) / (safePrice * safeMult), lotSize, qtyPrecision);
      quantity = Math.max(lotSize, minQty);
      if (hasValidDirectionalStop && effectiveEquityUsd > 0) {
        const finalNotional = quantity * safePrice * safeMult;
        const estMaxLoss = Number((finalNotional * stopDistanceRatio).toFixed(2));
        riskBasedSizing = {
          enabled: useRiskBasedSizing,
          riskBudgetPct: Number(effectiveRiskPct.toFixed(2)),
          maxRiskUsd: Number((effectiveEquityUsd * (effectiveRiskPct / 100)).toFixed(2)),
          stopDistancePct: Number((stopDistanceRatio * 100).toFixed(2)),
          estimatedMaxLossUsd: estMaxLoss,
          equityPctAtRisk: Number(((estMaxLoss / effectiveEquityUsd) * 100).toFixed(2)),
          cappedByBuyingPower: true,
        };
      }
    }
  }

  const evalRes = evaluateTicketBalance({
    wallet,
    marketType: resolvedMarketType,
    side: resolvedSide,
    futuresAction: resolvedFuturesAction,
    supportsFutures,
    quantity,
    entryPrice: safePrice,
    leverage: resolvedLeverage,
    contractMultiplier: safeMult,
    holdingQty,
    minNotionalUsd,
  });

  return {
    resolvedMarketType,
    resolvedFuturesAction,
    resolvedSide,
    resolvedLeverage,
    quantity,
    notionalUsd: evalRes.notionalUsd,
    requiredMarginUsd: evalRes.requiredMarginUsd,
    activeWalletAvailableUsd,
    autoRoutedNote,
    balanceSufficient: evalRes.sufficient,
    balanceWarning: evalRes.warning,
    switchSuggestion: evalRes.switchSuggestion,
    riskBasedSizing,
  };
}

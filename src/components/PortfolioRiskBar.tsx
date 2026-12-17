import { AlertTriangle, ShieldAlert, ShieldCheck, Layers } from 'lucide-react';
import type { PortfolioRiskSnapshot } from '../quant/types';

interface PortfolioRiskBarProps {
  snapshot: PortfolioRiskSnapshot;
  protectionModuleHealthy?: boolean;
  protectionModuleReason?: string;
  onClickProtectUnprotected?: () => void;
}

export function PortfolioRiskBar({
  snapshot,
  protectionModuleHealthy = true,
  protectionModuleReason,
  onClickProtectUnprotected,
}: PortfolioRiskBarProps) {
  const hasUnprotected = snapshot.unprotectedPositionCount > 0 || snapshot.unprotectedNotionalUsd > 1;
  const warnedSectors = snapshot.sectorConcentration.filter((s) => s.warning);

  return (
    <div
      data-testid="portfolio-risk-bar"
      className="rounded border border-[#1E2330] bg-[#0D1017] px-3.5 py-2.5 space-y-2 text-[11px]"
    >
      {!protectionModuleHealthy && (
        <div
          data-testid="protection-circuit-breaker-banner"
          className="rounded border border-rose-500/60 bg-rose-500/15 px-3 py-1.5 text-rose-200 flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0" />
            <span>
              <strong>保护单熔断已触发：</strong>
              {protectionModuleReason ?? '交易所条件保护单接口异常，已默认拦截新增依赖自动止损的杠杆开仓（仍允许减仓/平仓）。'}
            </span>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1 font-medium text-neutral-300">
            {hasUnprotected ? (
              <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            )}
            组合风险监控
          </span>

          <span className="font-mono text-neutral-400">
            持仓风险{' '}
            <strong className={snapshot.currentPositionRiskUsd > snapshot.totalEquityUsd * 0.05 ? 'text-amber-300' : 'text-neutral-200'}>
              ${snapshot.currentPositionRiskUsd.toFixed(2)}
            </strong>
          </span>

          <span className="font-mono text-neutral-400">
            挂单风险{' '}
            <strong className="text-neutral-200">${snapshot.pendingOrdersRiskUsd.toFixed(2)}</strong>
          </span>

          <span className="font-mono text-neutral-400">
            已验证止损覆盖{' '}
            <strong
              className={
                snapshot.verifiedStopCoveragePct < 99 && hasUnprotected
                  ? 'text-rose-400'
                  : 'text-emerald-400'
              }
            >
              {snapshot.verifiedStopCoveragePct.toFixed(1)}%
            </strong>
          </span>

          {hasUnprotected && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/45 text-rose-200 font-mono">
              <AlertTriangle className="h-3 w-3 text-rose-400" />
              未保护敞口 ${snapshot.unprotectedNotionalUsd.toFixed(0)} ({snapshot.unprotectedPositionCount} 仓)
              {onClickProtectUnprotected && (
                <button
                  type="button"
                  onClick={onClickProtectUnprotected}
                  className="ml-1 underline text-amber-200 hover:text-white"
                >
                  去补挂
                </button>
              )}
            </span>
          )}

          <span className="font-mono text-neutral-400">
            保证金占用{' '}
            <strong className={snapshot.marginUtilizationPct > 70 ? 'text-amber-300' : 'text-neutral-200'}>
              {snapshot.marginUtilizationPct.toFixed(1)}%
            </strong>
          </span>

          <span className="font-mono text-neutral-400">
            净敞口{' '}
            <strong className={snapshot.netExposureUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
              {snapshot.netExposureUsd >= 0 ? '+' : '-'}${Math.abs(snapshot.netExposureUsd).toFixed(0)}
            </strong>
            <span className="text-neutral-500 ml-1">
              (多 ${snapshot.netLongExposureUsd.toFixed(0)} / 空 ${snapshot.netShortExposureUsd.toFixed(0)})
            </span>
          </span>

          <span className="font-mono text-neutral-400">
            浮动盈亏{' '}
            <strong className={snapshot.dailyTotalPnlUsd >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}>
              {snapshot.dailyTotalPnlUsd >= 0 ? '+' : '-'}${Math.abs(snapshot.dailyTotalPnlUsd).toFixed(2)}
            </strong>
          </span>
        </div>

        {warnedSectors.length > 0 && (
          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-200 text-[10px]">
            <Layers className="h-3 w-3 text-amber-400" />
            <span>
              板块集中度预警：
              {warnedSectors
                .map((s) => `${s.sector} (${s.symbols.join('/')} · ${s.shareOfEquityPct}%)`)
                .join('；')}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

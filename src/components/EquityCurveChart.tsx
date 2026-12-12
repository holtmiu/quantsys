import { useEffect, useRef } from 'react';
import {
  AreaSeries,
  ColorType,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { EquityPoint } from '../quant/types';
import { useTheme } from '../theme/ThemeProvider';

interface EquityCurveChartProps {
  points: EquityPoint[];
  height?: number;
}

export function EquityCurveChart({ points, height = 220 }: EquityCurveChartProps) {
  const { theme } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const equitySeriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const benchSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const isLight = !theme.isDark;
    const palette = theme.chartPalette;
    const lineAccent = isLight ? '#0071E3' : '#0A84FF';
    const chart = createChart(el, {
      width: el.clientWidth || 600,
      height,
      layout: {
        background: { type: ColorType.Solid, color: palette.bg },
        textColor: palette.text,
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid },
      },
      rightPriceScale: {
        borderColor: palette.border,
      },
      timeScale: {
        borderColor: palette.border,
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const equitySeries = chart.addSeries(AreaSeries, {
      lineColor: lineAccent,
      topColor: isLight ? 'rgba(0, 113, 227, 0.18)' : 'rgba(10, 132, 255, 0.24)',
      bottomColor: isLight ? 'rgba(0, 113, 227, 0.01)' : 'rgba(10, 132, 255, 0.01)',
      lineWidth: 2,
    });

    const benchSeries = chart.addSeries(LineSeries, {
      color: isLight ? '#86868B' : '#6B7280',
      lineWidth: 1,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
    });

    chartRef.current = chart;
    equitySeriesRef.current = equitySeries;
    benchSeriesRef.current = benchSeries;

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        if (w > 100) {
          chart.applyOptions({ width: w, height });
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      equitySeriesRef.current = null;
      benchSeriesRef.current = null;
    };
  }, [
    height,
    theme.chartPalette.bg,
    theme.chartPalette.text,
    theme.chartPalette.grid,
    theme.chartPalette.border,
    theme.isDark,
  ]);

  useEffect(() => {
    if (!equitySeriesRef.current || !benchSeriesRef.current || points.length === 0) return;

    equitySeriesRef.current.setData(
      points.map((p) => ({ time: p.time as UTCTimestamp, value: Number(p.equity.toFixed(2)) }))
    );
    benchSeriesRef.current.setData(
      points.map((p) => ({
        time: p.time as UTCTimestamp,
        value: Number(p.benchmarkEquity.toFixed(2)),
      }))
    );
    chartRef.current?.timeScale().fitContent();
  }, [points, theme.id]);

  return (
    <div className="relative w-full" data-testid="equity-curve-chart">
      <div className="pointer-events-none absolute top-2.5 left-3 z-10 flex items-center gap-4 text-[11px] font-mono">
        <span className="text-[var(--qd-accent-text)] font-medium">策略净值曲线</span>
        <span className="text-[var(--qd-text-muted)]">虚线：买入持有基准</span>
      </div>
      <div ref={containerRef} className="w-full" style={{ height }} />
    </div>
  );
}

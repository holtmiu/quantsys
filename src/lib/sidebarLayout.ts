export type TerminalLayoutPresetId = 'balanced' | 'chart_focus' | 'order_wide';

export interface SidebarLayoutState {
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  leftWidthPx?: number;
  rightWidthPx?: number;
  chartSplitPct?: number;
  immersiveRightWidthPx?: number;
}

export const SIDEBAR_LAYOUT_STORAGE_KEY = 'quantdesk_sidebar_layout_v1';

export const LEFT_SIDEBAR_EXPANDED_PX = 258;
export const LEFT_SIDEBAR_COLLAPSED_PX = 48;
export const LEFT_SIDEBAR_MIN_PX = 196;
export const LEFT_SIDEBAR_MAX_PX = 440;

export const RIGHT_SIDEBAR_EXPANDED_PX = 332;
export const RIGHT_SIDEBAR_COLLAPSED_PX = 48;
export const RIGHT_SIDEBAR_MIN_PX = 296;
export const RIGHT_SIDEBAR_MAX_PX = 560;

export const DEFAULT_CHART_SPLIT_PCT = 60;
export const CHART_SPLIT_MIN_PCT = 34;
export const CHART_SPLIT_MAX_PCT = 82;

export const IMMERSIVE_RIGHT_DEFAULT_PX = 384;
export const IMMERSIVE_RIGHT_MIN_PX = 310;
export const IMMERSIVE_RIGHT_MAX_PX = 640;

export const DEFAULT_SIDEBAR_LAYOUT: SidebarLayoutState = {
  leftCollapsed: false,
  rightCollapsed: false,
};

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(max, Math.max(min, num)));
}

export function getEffectiveLeftWidthPx(layout: SidebarLayoutState): number {
  return clampNumber(
    layout.leftWidthPx,
    LEFT_SIDEBAR_MIN_PX,
    LEFT_SIDEBAR_MAX_PX,
    LEFT_SIDEBAR_EXPANDED_PX
  );
}

export function getEffectiveRightWidthPx(layout: SidebarLayoutState): number {
  return clampNumber(
    layout.rightWidthPx,
    RIGHT_SIDEBAR_MIN_PX,
    RIGHT_SIDEBAR_MAX_PX,
    RIGHT_SIDEBAR_EXPANDED_PX
  );
}

export function getEffectiveChartSplitPct(layout: SidebarLayoutState): number {
  return clampNumber(
    layout.chartSplitPct,
    CHART_SPLIT_MIN_PCT,
    CHART_SPLIT_MAX_PCT,
    DEFAULT_CHART_SPLIT_PCT
  );
}

export function getEffectiveImmersiveRightWidthPx(layout: SidebarLayoutState): number {
  return clampNumber(
    layout.immersiveRightWidthPx,
    IMMERSIVE_RIGHT_MIN_PX,
    IMMERSIVE_RIGHT_MAX_PX,
    IMMERSIVE_RIGHT_DEFAULT_PX
  );
}

export function normalizeSidebarLayout(raw: unknown): SidebarLayoutState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SIDEBAR_LAYOUT };
  }
  const obj = raw as Record<string, unknown>;
  const result: SidebarLayoutState = {
    leftCollapsed: Boolean(obj.leftCollapsed),
    rightCollapsed: Boolean(obj.rightCollapsed),
  };
  if (obj.leftWidthPx !== undefined && Number.isFinite(Number(obj.leftWidthPx))) {
    result.leftWidthPx = clampNumber(
      obj.leftWidthPx,
      LEFT_SIDEBAR_MIN_PX,
      LEFT_SIDEBAR_MAX_PX,
      LEFT_SIDEBAR_EXPANDED_PX
    );
  }
  if (obj.rightWidthPx !== undefined && Number.isFinite(Number(obj.rightWidthPx))) {
    result.rightWidthPx = clampNumber(
      obj.rightWidthPx,
      RIGHT_SIDEBAR_MIN_PX,
      RIGHT_SIDEBAR_MAX_PX,
      RIGHT_SIDEBAR_EXPANDED_PX
    );
  }
  if (obj.chartSplitPct !== undefined && Number.isFinite(Number(obj.chartSplitPct))) {
    result.chartSplitPct = clampNumber(
      obj.chartSplitPct,
      CHART_SPLIT_MIN_PCT,
      CHART_SPLIT_MAX_PCT,
      DEFAULT_CHART_SPLIT_PCT
    );
  }
  if (
    obj.immersiveRightWidthPx !== undefined &&
    Number.isFinite(Number(obj.immersiveRightWidthPx))
  ) {
    result.immersiveRightWidthPx = clampNumber(
      obj.immersiveRightWidthPx,
      IMMERSIVE_RIGHT_MIN_PX,
      IMMERSIVE_RIGHT_MAX_PX,
      IMMERSIVE_RIGHT_DEFAULT_PX
    );
  }
  return result;
}

export function loadSidebarLayout(): SidebarLayoutState {
  if (typeof window === 'undefined') return { ...DEFAULT_SIDEBAR_LAYOUT };
  try {
    const raw = window.localStorage.getItem(SIDEBAR_LAYOUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SIDEBAR_LAYOUT };
    return normalizeSidebarLayout(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SIDEBAR_LAYOUT };
  }
}

export function saveSidebarLayout(layout: SidebarLayoutState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      SIDEBAR_LAYOUT_STORAGE_KEY,
      JSON.stringify(normalizeSidebarLayout(layout))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function toggleSidebarSide(
  layout: SidebarLayoutState,
  side: 'left' | 'right'
): SidebarLayoutState {
  if (side === 'left') {
    return { ...layout, leftCollapsed: !layout.leftCollapsed };
  }
  return { ...layout, rightCollapsed: !layout.rightCollapsed };
}

export function applyTerminalLayoutPreset(preset: TerminalLayoutPresetId): SidebarLayoutState {
  if (preset === 'chart_focus') {
    return {
      leftCollapsed: true,
      rightCollapsed: false,
      leftWidthPx: 230,
      rightWidthPx: 316,
      chartSplitPct: 72,
      immersiveRightWidthPx: 360,
    };
  }
  if (preset === 'order_wide') {
    return {
      leftCollapsed: false,
      rightCollapsed: false,
      leftWidthPx: 230,
      rightWidthPx: 436,
      chartSplitPct: 56,
      immersiveRightWidthPx: 460,
    };
  }
  return {
    leftCollapsed: false,
    rightCollapsed: false,
    leftWidthPx: LEFT_SIDEBAR_EXPANDED_PX,
    rightWidthPx: RIGHT_SIDEBAR_EXPANDED_PX,
    chartSplitPct: DEFAULT_CHART_SPLIT_PCT,
    immersiveRightWidthPx: IMMERSIVE_RIGHT_DEFAULT_PX,
  };
}

export function isDefaultTerminalLayout(layout: SidebarLayoutState): boolean {
  return (
    !layout.leftCollapsed &&
    !layout.rightCollapsed &&
    getEffectiveLeftWidthPx(layout) === LEFT_SIDEBAR_EXPANDED_PX &&
    getEffectiveRightWidthPx(layout) === RIGHT_SIDEBAR_EXPANDED_PX &&
    getEffectiveChartSplitPct(layout) === DEFAULT_CHART_SPLIT_PCT &&
    getEffectiveImmersiveRightWidthPx(layout) === IMMERSIVE_RIGHT_DEFAULT_PX
  );
}

export function computeTerminalGridCols(layout: SidebarLayoutState): string {
  const leftPx = layout.leftCollapsed
    ? LEFT_SIDEBAR_COLLAPSED_PX
    : getEffectiveLeftWidthPx(layout);
  const rightPx = layout.rightCollapsed
    ? RIGHT_SIDEBAR_COLLAPSED_PX
    : getEffectiveRightWidthPx(layout);
  return `${leftPx}px minmax(0, 1fr) ${rightPx}px`;
}

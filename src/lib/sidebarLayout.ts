export interface SidebarLayoutState {
  leftCollapsed: boolean;
  rightCollapsed: boolean;
}

export const SIDEBAR_LAYOUT_STORAGE_KEY = 'quantdesk_sidebar_layout_v1';

export const DEFAULT_SIDEBAR_LAYOUT: SidebarLayoutState = {
  leftCollapsed: false,
  rightCollapsed: false,
};

export const LEFT_SIDEBAR_EXPANDED_PX = 258;
export const LEFT_SIDEBAR_COLLAPSED_PX = 48;
export const RIGHT_SIDEBAR_EXPANDED_PX = 332;
export const RIGHT_SIDEBAR_COLLAPSED_PX = 48;

export function normalizeSidebarLayout(raw: unknown): SidebarLayoutState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SIDEBAR_LAYOUT };
  }
  const obj = raw as Record<string, unknown>;
  return {
    leftCollapsed: Boolean(obj.leftCollapsed),
    rightCollapsed: Boolean(obj.rightCollapsed),
  };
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

export function computeTerminalGridCols(layout: SidebarLayoutState): string {
  const leftPx = layout.leftCollapsed ? LEFT_SIDEBAR_COLLAPSED_PX : LEFT_SIDEBAR_EXPANDED_PX;
  const rightPx = layout.rightCollapsed ? RIGHT_SIDEBAR_COLLAPSED_PX : RIGHT_SIDEBAR_EXPANDED_PX;
  return `${leftPx}px minmax(0, 1fr) ${rightPx}px`;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHART_SPLIT_MAX_PCT,
  CHART_SPLIT_MIN_PCT,
  DEFAULT_CHART_SPLIT_PCT,
  DEFAULT_SIDEBAR_LAYOUT,
  IMMERSIVE_RIGHT_DEFAULT_PX,
  IMMERSIVE_RIGHT_MAX_PX,
  IMMERSIVE_RIGHT_MIN_PX,
  LEFT_SIDEBAR_COLLAPSED_PX,
  LEFT_SIDEBAR_EXPANDED_PX,
  LEFT_SIDEBAR_MAX_PX,
  LEFT_SIDEBAR_MIN_PX,
  RIGHT_SIDEBAR_COLLAPSED_PX,
  RIGHT_SIDEBAR_EXPANDED_PX,
  RIGHT_SIDEBAR_MAX_PX,
  RIGHT_SIDEBAR_MIN_PX,
  applyTerminalLayoutPreset,
  computeTerminalGridCols,
  getEffectiveChartSplitPct,
  getEffectiveImmersiveRightWidthPx,
  getEffectiveLeftWidthPx,
  getEffectiveRightWidthPx,
  isDefaultTerminalLayout,
  normalizeSidebarLayout,
  toggleSidebarSide,
} from './sidebarLayout';

test('computeTerminalGridCols returns expanded 3-column widths by default', () => {
  assert.equal(
    computeTerminalGridCols(DEFAULT_SIDEBAR_LAYOUT),
    `${LEFT_SIDEBAR_EXPANDED_PX}px minmax(0, 1fr) ${RIGHT_SIDEBAR_EXPANDED_PX}px`
  );
  assert.equal(isDefaultTerminalLayout(DEFAULT_SIDEBAR_LAYOUT), true);
});

test('computeTerminalGridCols respects custom resized sidebar widths and collapses independently', () => {
  const resized = normalizeSidebarLayout({
    leftCollapsed: false,
    rightCollapsed: false,
    leftWidthPx: 320,
    rightWidthPx: 440,
  });
  assert.equal(computeTerminalGridCols(resized), '320px minmax(0, 1fr) 440px');
  assert.equal(isDefaultTerminalLayout(resized), false);

  const leftOnly = toggleSidebarSide(DEFAULT_SIDEBAR_LAYOUT, 'left');
  assert.equal(leftOnly.leftCollapsed, true);
  assert.equal(leftOnly.rightCollapsed, false);
  assert.equal(
    computeTerminalGridCols(leftOnly),
    `${LEFT_SIDEBAR_COLLAPSED_PX}px minmax(0, 1fr) ${RIGHT_SIDEBAR_EXPANDED_PX}px`
  );

  const bothCollapsed = toggleSidebarSide(leftOnly, 'right');
  assert.equal(bothCollapsed.leftCollapsed, true);
  assert.equal(bothCollapsed.rightCollapsed, true);
  assert.equal(
    computeTerminalGridCols(bothCollapsed),
    `${LEFT_SIDEBAR_COLLAPSED_PX}px minmax(0, 1fr) ${RIGHT_SIDEBAR_COLLAPSED_PX}px`
  );
});

test('normalizeSidebarLayout guards malformed persisted JSON and clamps extreme dimensions', () => {
  assert.deepEqual(normalizeSidebarLayout(null), DEFAULT_SIDEBAR_LAYOUT);
  assert.deepEqual(normalizeSidebarLayout('corrupt'), DEFAULT_SIDEBAR_LAYOUT);
  assert.deepEqual(normalizeSidebarLayout({ leftCollapsed: 1, rightCollapsed: false }), {
    leftCollapsed: true,
    rightCollapsed: false,
  });

  const clampedHigh = normalizeSidebarLayout({
    leftCollapsed: false,
    rightCollapsed: false,
    leftWidthPx: 9999,
    rightWidthPx: 9999,
    chartSplitPct: 999,
    immersiveRightWidthPx: 9999,
  });
  assert.equal(getEffectiveLeftWidthPx(clampedHigh), LEFT_SIDEBAR_MAX_PX);
  assert.equal(getEffectiveRightWidthPx(clampedHigh), RIGHT_SIDEBAR_MAX_PX);
  assert.equal(getEffectiveChartSplitPct(clampedHigh), CHART_SPLIT_MAX_PCT);
  assert.equal(getEffectiveImmersiveRightWidthPx(clampedHigh), IMMERSIVE_RIGHT_MAX_PX);

  const clampedLow = normalizeSidebarLayout({
    leftCollapsed: false,
    rightCollapsed: false,
    leftWidthPx: 10,
    rightWidthPx: 10,
    chartSplitPct: 5,
    immersiveRightWidthPx: 20,
  });
  assert.equal(getEffectiveLeftWidthPx(clampedLow), LEFT_SIDEBAR_MIN_PX);
  assert.equal(getEffectiveRightWidthPx(clampedLow), RIGHT_SIDEBAR_MIN_PX);
  assert.equal(getEffectiveChartSplitPct(clampedLow), CHART_SPLIT_MIN_PCT);
  assert.equal(getEffectiveImmersiveRightWidthPx(clampedLow), IMMERSIVE_RIGHT_MIN_PX);
});

test('applyTerminalLayoutPreset returns valid balanced, chart_focus, and order_wide ratios', () => {
  const balanced = applyTerminalLayoutPreset('balanced');
  assert.equal(isDefaultTerminalLayout(balanced), true);
  assert.equal(getEffectiveChartSplitPct(balanced), DEFAULT_CHART_SPLIT_PCT);
  assert.equal(getEffectiveImmersiveRightWidthPx(balanced), IMMERSIVE_RIGHT_DEFAULT_PX);

  const chartFocus = applyTerminalLayoutPreset('chart_focus');
  assert.equal(chartFocus.leftCollapsed, true);
  assert.ok(getEffectiveChartSplitPct(chartFocus) >= 70);

  const orderWide = applyTerminalLayoutPreset('order_wide');
  assert.equal(orderWide.leftCollapsed, false);
  assert.equal(orderWide.rightCollapsed, false);
  assert.ok(getEffectiveRightWidthPx(orderWide) >= 420);
});

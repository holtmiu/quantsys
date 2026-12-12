import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SIDEBAR_LAYOUT,
  LEFT_SIDEBAR_COLLAPSED_PX,
  LEFT_SIDEBAR_EXPANDED_PX,
  RIGHT_SIDEBAR_COLLAPSED_PX,
  RIGHT_SIDEBAR_EXPANDED_PX,
  computeTerminalGridCols,
  normalizeSidebarLayout,
  toggleSidebarSide,
} from './sidebarLayout';

test('computeTerminalGridCols returns expanded 3-column widths by default', () => {
  assert.equal(
    computeTerminalGridCols(DEFAULT_SIDEBAR_LAYOUT),
    `${LEFT_SIDEBAR_EXPANDED_PX}px minmax(0, 1fr) ${RIGHT_SIDEBAR_EXPANDED_PX}px`
  );
});

test('computeTerminalGridCols collapses left and right sidebars independently into compact rails', () => {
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

test('normalizeSidebarLayout guards malformed persisted JSON safely', () => {
  assert.deepEqual(normalizeSidebarLayout(null), DEFAULT_SIDEBAR_LAYOUT);
  assert.deepEqual(normalizeSidebarLayout('corrupt'), DEFAULT_SIDEBAR_LAYOUT);
  assert.deepEqual(normalizeSidebarLayout({ leftCollapsed: 1, rightCollapsed: false }), {
    leftCollapsed: true,
    rightCollapsed: false,
  });
});

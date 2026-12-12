import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFloatingDrag,
  applyFloatingResize,
  clampFloatingRect,
  FLOATING_AI_COLLAPSED_HEIGHT,
  FLOATING_AI_MARGIN,
  FLOATING_AI_MIN_HEIGHT,
  FLOATING_AI_MIN_WIDTH,
  getDefaultFloatingAiRect,
} from './floatingWindow.ts';

test('getDefaultFloatingAiRect returns spacious viewport-bounded rect', () => {
  const rect = getDefaultFloatingAiRect({ width: 1440, height: 900 });
  assert.ok(rect.width >= FLOATING_AI_MIN_WIDTH && rect.width <= 430);
  assert.ok(rect.height >= FLOATING_AI_MIN_HEIGHT && rect.height <= 620);
  assert.ok(rect.x >= FLOATING_AI_MARGIN);
  assert.ok(rect.x + rect.width <= 1440 - FLOATING_AI_MARGIN);
  assert.ok(rect.y >= FLOATING_AI_MARGIN);
  assert.ok(rect.y + rect.height <= 900 - FLOATING_AI_MARGIN);
});

test('applyFloatingDrag moves freely and clamps strictly within viewport', () => {
  const start = { x: 900, y: 120, width: 420, height: 580 };
  const movedLeft = applyFloatingDrag(start, -700, 50, { width: 1440, height: 900 }, false);
  assert.equal(movedLeft.x, 200);
  assert.equal(movedLeft.y, 170);

  // Dragging way off top-left clamps to margin
  const offTopLeft = applyFloatingDrag(start, -2000, -500, { width: 1440, height: 900 }, false);
  assert.equal(offTopLeft.x, FLOATING_AI_MARGIN);
  assert.equal(offTopLeft.y, FLOATING_AI_MARGIN);

  // Dragging off bottom-right while collapsed allows reaching lower edge using collapsed height
  const offBottomCollapsed = applyFloatingDrag(start, 1000, 1200, { width: 1440, height: 900 }, true);
  assert.equal(offBottomCollapsed.y, 900 - FLOATING_AI_COLLAPSED_HEIGHT - FLOATING_AI_MARGIN);
});

test('applyFloatingResize enforces min/max bounds without overflowing viewport', () => {
  const start = { x: 800, y: 100, width: 420, height: 560 };
  const grown = applyFloatingResize(start, 120, 100, { width: 1440, height: 900 });
  assert.equal(grown.width, 540);
  assert.equal(grown.height, 660);

  const shrunk = applyFloatingResize(start, -300, -400, { width: 1440, height: 900 });
  assert.equal(shrunk.width, FLOATING_AI_MIN_WIDTH);
  assert.equal(shrunk.height, FLOATING_AI_MIN_HEIGHT);

  const overflowed = applyFloatingResize(start, 1200, 1200, { width: 1440, height: 900 });
  assert.ok(overflowed.x + overflowed.width <= 1440 - FLOATING_AI_MARGIN);
  assert.ok(overflowed.y + overflowed.height <= 900 - FLOATING_AI_MARGIN);
});

test('clampFloatingRect adapts gracefully when browser window shrinks', () => {
  const big = { x: 980, y: 300, width: 430, height: 620 };
  const clamped = clampFloatingRect(big, { width: 800, height: 600 }, false);
  assert.ok(clamped.x + clamped.width <= 800 - FLOATING_AI_MARGIN);
  assert.ok(clamped.y + clamped.height <= 600 - FLOATING_AI_MARGIN);
});

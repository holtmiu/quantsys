export interface FloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export const FLOATING_AI_MIN_WIDTH = 330;
export const FLOATING_AI_MAX_WIDTH = 760;
export const FLOATING_AI_MIN_HEIGHT = 340;
export const FLOATING_AI_COLLAPSED_HEIGHT = 48;
export const FLOATING_AI_MARGIN = 10;

export function getDefaultFloatingAiRect(viewport: ViewportSize): FloatingRect {
  const safeVw = Math.max(360, Math.round(viewport.width || 1440));
  const safeVh = Math.max(420, Math.round(viewport.height || 900));

  const width = Math.min(430, Math.max(FLOATING_AI_MIN_WIDTH, safeVw - FLOATING_AI_MARGIN * 2));
  const height = Math.min(620, Math.max(FLOATING_AI_MIN_HEIGHT, safeVh - 120));

  // Position near right side but inset from the right order ticket / viewport edge so the chart remains clear
  const x = Math.max(FLOATING_AI_MARGIN, safeVw - width - 36);
  const y = Math.max(64, Math.min(safeVh - height - FLOATING_AI_MARGIN, 84));

  return clampFloatingRect({ x, y, width, height }, viewport, false);
}

export function clampFloatingRect(
  rect: FloatingRect,
  viewport: ViewportSize,
  collapsed = false
): FloatingRect {
  const safeVw = Math.max(320, Math.round(viewport.width || 1440));
  const safeVh = Math.max(320, Math.round(viewport.height || 900));

  const maxWidth = Math.min(FLOATING_AI_MAX_WIDTH, Math.max(FLOATING_AI_MIN_WIDTH, safeVw - FLOATING_AI_MARGIN * 2));
  const maxHeight = Math.max(FLOATING_AI_MIN_HEIGHT, safeVh - FLOATING_AI_MARGIN * 2);

  const width = Math.round(
    Math.min(maxWidth, Math.max(Math.min(FLOATING_AI_MIN_WIDTH, safeVw - FLOATING_AI_MARGIN * 2), rect.width))
  );
  const height = Math.round(
    Math.min(maxHeight, Math.max(Math.min(FLOATING_AI_MIN_HEIGHT, maxHeight), rect.height))
  );

  const effectiveHeight = collapsed ? FLOATING_AI_COLLAPSED_HEIGHT : height;
  const maxX = Math.max(FLOATING_AI_MARGIN, safeVw - width - FLOATING_AI_MARGIN);
  const maxY = Math.max(FLOATING_AI_MARGIN, safeVh - effectiveHeight - FLOATING_AI_MARGIN);

  const x = Math.round(Math.min(maxX, Math.max(FLOATING_AI_MARGIN, rect.x)));
  const y = Math.round(Math.min(maxY, Math.max(FLOATING_AI_MARGIN, rect.y)));

  return { x, y, width, height };
}

export function applyFloatingDrag(
  startRect: FloatingRect,
  deltaX: number,
  deltaY: number,
  viewport: ViewportSize,
  collapsed = false
): FloatingRect {
  return clampFloatingRect(
    {
      ...startRect,
      x: startRect.x + deltaX,
      y: startRect.y + deltaY,
    },
    viewport,
    collapsed
  );
}

export function applyFloatingResize(
  startRect: FloatingRect,
  deltaX: number,
  deltaY: number,
  viewport: ViewportSize
): FloatingRect {
  const safeVw = Math.max(320, Math.round(viewport.width || 1440));
  const safeVh = Math.max(320, Math.round(viewport.height || 900));

  const maxAllowedWidth = Math.min(
    FLOATING_AI_MAX_WIDTH,
    Math.max(FLOATING_AI_MIN_WIDTH, safeVw - startRect.x - FLOATING_AI_MARGIN)
  );
  const maxAllowedHeight = Math.max(
    FLOATING_AI_MIN_HEIGHT,
    safeVh - startRect.y - FLOATING_AI_MARGIN
  );

  const width = Math.round(
    Math.min(maxAllowedWidth, Math.max(FLOATING_AI_MIN_WIDTH, startRect.width + deltaX))
  );
  const height = Math.round(
    Math.min(maxAllowedHeight, Math.max(FLOATING_AI_MIN_HEIGHT, startRect.height + deltaY))
  );

  return clampFloatingRect({ ...startRect, width, height }, viewport, false);
}

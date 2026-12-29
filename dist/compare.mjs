export const MIN_COMPARE = 2;
export const MAX_COMPARE = 4;
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;
export const ZOOM_PRESETS = [1, 2, 4, 8];

export function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function fitDimensions(natW, natH, viewW, viewH) {
  if (
    !Number.isFinite(natW) ||
    !Number.isFinite(natH) ||
    !Number.isFinite(viewW) ||
    !Number.isFinite(viewH) ||
    natW <= 0 ||
    natH <= 0 ||
    viewW <= 0 ||
    viewH <= 0
  ) {
    return { width: Math.max(1, viewW || 1), height: Math.max(1, viewH || 1) };
  }
  const scale = Math.min(viewW / natW, viewH / natH);
  return { width: natW * scale, height: natH * scale };
}

export function visibleHalfExtents(zoom, fitW, fitH, viewW, viewH) {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const scaledW = Math.max(1, fitW * z);
  const scaledH = Math.max(1, fitH * z);
  return {
    halfX: Math.min(0.5, viewW / (2 * scaledW)),
    halfY: Math.min(0.5, viewH / (2 * scaledH)),
  };
}

export function clampFocus(pane, fitW, fitH, viewW, viewH) {
  const zoom = clamp(pane.zoom, MIN_ZOOM, MAX_ZOOM);
  const { halfX, halfY } = visibleHalfExtents(zoom, fitW, fitH, viewW, viewH);
  return {
    zoom,
    x: clamp(pane.x, halfX, 1 - halfX),
    y: clamp(pane.y, halfY, 1 - halfY),
  };
}

export function paneTransform(pane, natW, natH, viewW, viewH) {
  const fit = fitDimensions(natW, natH, viewW, viewH);
  const clamped = clampFocus(pane, fit.width, fit.height, viewW, viewH);
  const tx = (0.5 - clamped.x) * fit.width * clamped.zoom;
  const ty = (0.5 - clamped.y) * fit.height * clamped.zoom;
  return {
    ...clamped,
    fitWidth: fit.width,
    fitHeight: fit.height,
    tx,
    ty,
    css: `translate(${tx.toFixed(2)}px, ${ty.toFixed(2)}px) scale(${clamped.zoom.toFixed(4)})`,
  };
}

export function visibleSourceRect(pane, natW, natH, viewW, viewH) {
  const fit = fitDimensions(natW, natH, viewW, viewH);
  const clamped = clampFocus(pane, fit.width, fit.height, viewW, viewH);
  const { halfX, halfY } = visibleHalfExtents(
    clamped.zoom,
    fit.width,
    fit.height,
    viewW,
    viewH,
  );
  const left = clamp(clamped.x - halfX, 0, 1);
  const top = clamp(clamped.y - halfY, 0, 1);
  const widthFrac = clamp(halfX * 2, 0, 1);
  const heightFrac = clamp(halfY * 2, 0, 1);
  return {
    sx: left * natW,
    sy: top * natH,
    sw: Math.min(natW - left * natW, widthFrac * natW),
    sh: Math.min(natH - top * natH, heightFrac * natH),
  };
}

export function nativeZoomFor(natW, natH, viewW, viewH) {
  const fit = fitDimensions(natW, natH, viewW, viewH);
  if (!fit.width || !natW) return 1;
  return clamp(natW / fit.width, MIN_ZOOM, MAX_ZOOM);
}

export function createCompareState(count) {
  const n = Math.max(1, Math.min(MAX_COMPARE, Number(count) || 2));
  return {
    locked: true,
    panes: Array.from({ length: n }, () => ({ zoom: 1, x: 0.5, y: 0.5 })),
  };
}

export function resetCompareState(state) {
  return {
    ...state,
    panes: state.panes.map(() => ({ zoom: 1, x: 0.5, y: 0.5 })),
  };
}

export function panCompareState(state, index, dx, dy, metrics) {
  const sourceMetric = metrics[index];
  if (!sourceMetric) return state;
  const srcPane = state.panes[index];
  if (!srcPane) return state;
  const fit = fitDimensions(
    sourceMetric.natW,
    sourceMetric.natH,
    sourceMetric.viewW,
    sourceMetric.viewH,
  );
  const deltaX = -dx / Math.max(1, fit.width * srcPane.zoom);
  const deltaY = -dy / Math.max(1, fit.height * srcPane.zoom);
  return {
    ...state,
    panes: state.panes.map((pane, i) => {
      if (!state.locked && i !== index) return pane;
      const m = metrics[i] || sourceMetric;
      const mFit = fitDimensions(m.natW, m.natH, m.viewW, m.viewH);
      return clampFocus(
        { zoom: pane.zoom, x: pane.x + deltaX, y: pane.y + deltaY },
        mFit.width,
        mFit.height,
        m.viewW,
        m.viewH,
      );
    }),
  };
}

export function zoomCompareState(
  state,
  index,
  nextZoom,
  metrics,
  pointerOffset = { ox: 0, oy: 0 },
) {
  const targetZoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
  const sourceMetric = metrics[index] || metrics[0];
  if (!sourceMetric) return state;
  const srcPane = state.panes[index] || state.panes[0];
  if (!srcPane) return state;
  const fit = fitDimensions(
    sourceMetric.natW,
    sourceMetric.natH,
    sourceMetric.viewW,
    sourceMetric.viewH,
  );
  const ox = Number(pointerOffset?.ox) || 0;
  const oy = Number(pointerOffset?.oy) || 0;
  const shiftX =
    ox * (1 / Math.max(1, fit.width * srcPane.zoom) - 1 / Math.max(1, fit.width * targetZoom));
  const shiftY =
    oy * (1 / Math.max(1, fit.height * srcPane.zoom) - 1 / Math.max(1, fit.height * targetZoom));
  return {
    ...state,
    panes: state.panes.map((pane, i) => {
      if (!state.locked && i !== index) return pane;
      const m = metrics[i] || sourceMetric;
      const mFit = fitDimensions(m.natW, m.natH, m.viewW, m.viewH);
      return clampFocus(
        {
          zoom: targetZoom,
          x: targetZoom <= 1.0001 ? 0.5 : pane.x + shiftX,
          y: targetZoom <= 1.0001 ? 0.5 : pane.y + shiftY,
        },
        mFit.width,
        mFit.height,
        m.viewW,
        m.viewH,
      );
    }),
  };
}

export function compareLabel(index) {
  return String.fromCharCode(65 + index);
}

export function compareSheetLayout(count, tileW = 640, tileH = 640, headerH = 44, gap = 16, pad = 16) {
  const n = Math.max(MIN_COMPARE, Math.min(MAX_COMPARE, count));
  const cols = n === 3 ? 3 : 2;
  const rows = Math.ceil(n / cols);
  const cellW = tileW;
  const cellH = tileH + headerH;
  const width = pad * 2 + cols * cellW + (cols - 1) * gap;
  const height = pad * 2 + rows * cellH + (rows - 1) * gap;
  const cells = [];
  for (let i = 0; i < n; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cellW + gap);
    const y = pad + row * (cellH + gap);
    cells.push({
      index: i,
      label: compareLabel(i),
      x,
      y,
      headerHeight: headerH,
      imageX: x,
      imageY: y + headerH,
      imageW: tileW,
      imageH: tileH,
    });
  }
  return { cols, rows, width, height, cells };
}

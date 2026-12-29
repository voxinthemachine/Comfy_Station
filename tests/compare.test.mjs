import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  compareLabel,
  compareSheetLayout,
  createCompareState,
  fitDimensions,
  nativeZoomFor,
  panCompareState,
  paneTransform,
  resetCompareState,
  visibleSourceRect,
  zoomCompareState,
} from "../dist/compare.mjs";
import { compareMetadata } from "../dist/recipe.mjs";

test("compare viewport math aligns identical normalized regions across different resolutions", () => {
  const metrics = [
    { natW: 832, natH: 1216, viewW: 416, viewH: 608 },
    { natW: 1664, natH: 2432, viewW: 416, viewH: 608 },
  ];
  let state = createCompareState(2);
  assert.equal(state.locked, true);
  assert.equal(state.panes.length, 2);

  // Zoom both panes to 4x and pan toward upper-left corner
  state = zoomCompareState(state, 0, 4, metrics, { ox: 0, oy: 0 });
  assert.equal(state.panes[0].zoom, 4);
  assert.equal(state.panes[1].zoom, 4);

  // Drag right (+1000px) and down (+1200px) moves focal point toward (0,0), clamped cleanly to edge
  state = panCompareState(state, 0, 1000, 1200, metrics);
  assert.equal(state.panes[0].x, 0.125);
  assert.equal(state.panes[0].y, 0.125);
  assert.equal(state.panes[1].x, 0.125);
  assert.equal(state.panes[1].y, 0.125);

  // Visible crop covers exact top-left quarter in both 1x and 2x upscaled images
  const cropA = visibleSourceRect(state.panes[0], 832, 1216, 416, 608);
  const cropB = visibleSourceRect(state.panes[1], 1664, 2432, 416, 608);
  assert.equal(Math.round(cropA.sx), 0);
  assert.equal(Math.round(cropA.sy), 0);
  assert.equal(Math.round(cropA.sw), 208);
  assert.equal(Math.round(cropA.sh), 304);
  assert.equal(Math.round(cropB.sw), 416);
  assert.equal(Math.round(cropB.sh), 608);

  // Pane transform places left/top edge flush with viewport edge
  const tf = paneTransform(state.panes[0], 832, 1216, 416, 608);
  assert.equal(Math.round(tf.tx), 624); // (0.5 - 0.125) * 416 * 4
  assert.equal(Math.round(tf.ty), 912);
});

test("cursor-centered wheel zoom preserves point under cursor and unlock isolates one pane", () => {
  const metrics = [
    { natW: 1000, natH: 1000, viewW: 500, viewH: 500 },
    { natW: 1000, natH: 1000, viewW: 500, viewH: 500 },
    { natW: 1000, natH: 1000, viewW: 500, viewH: 500 },
  ];
  let state = createCompareState(3);
  // Pointer 100px right of center (imgX = 0.5 + 100/500 = 0.70)
  state = zoomCompareState(state, 0, 2, metrics, { ox: 100, oy: 0 });
  // After zooming to 2x, focal x shifts so 0.70 stays at +100px: x = 0.70 - 100/(500*2) = 0.60
  assert.ok(Math.abs(state.panes[0].x - 0.6) < 1e-6);
  assert.ok(Math.abs(state.panes[2].x - 0.6) < 1e-6);

  // Unlocking lets pane 1 pan independently without moving pane 0 or 2
  state = { ...state, locked: false };
  state = panCompareState(state, 1, -100, 0, metrics);
  assert.ok(Math.abs(state.panes[1].x - 0.7) < 1e-6);
  assert.ok(Math.abs(state.panes[0].x - 0.6) < 1e-6);
  assert.ok(Math.abs(state.panes[2].x - 0.6) < 1e-6);

  // Re-locking preserves the manual alignment offset while panning together
  state = { ...state, locked: true };
  state = panCompareState(state, 0, 50, 0, metrics);
  assert.ok(Math.abs(state.panes[0].x - 0.55) < 1e-6);
  assert.ok(Math.abs(state.panes[1].x - 0.65) < 1e-6);

  // Reset restores all panes to Fit (1x) centered
  state = resetCompareState(state);
  for (const pane of state.panes) {
    assert.deepEqual(pane, { zoom: MIN_ZOOM, x: 0.5, y: 0.5 });
  }
  assert.equal(nativeZoomFor(1664, 2432, 416, 608), 4);
  assert.equal(nativeZoomFor(8000, 8000, 400, 400), MAX_ZOOM);
  assert.deepEqual(fitDimensions(800, 1200, 600, 600), { width: 400, height: 600 });
});

test("compareMetadata supports 2, 3, and 4 images and sheet layout produces valid tiles", () => {
  const base = {
    models: ["m.safetensors"],
    seed: "12345678901234567890",
    steps: 30,
    cfg: 4,
    sampler_name: "euler",
    scheduler: "simple",
    denoise: 1,
    width: 832,
    height: 1216,
    positive: "sunlit courtyard",
    negative: "blurry",
  };
  const diff3 = compareMetadata(
    base,
    { ...base, seed: "12345678901234567891" },
    { ...base, cfg: 5, width: 1664, height: 2432 },
  );
  assert.deepEqual(diff3.changed, ["Seed", "CFG", "Width", "Height"]);
  assert.deepEqual(diff3.missing, []);

  const diffMissing = compareMetadata(base, { ...base, seed: undefined }, base);
  assert.deepEqual(diffMissing.missing, ["Seed"]);

  const l2 = compareSheetLayout(2, 400, 500);
  assert.equal(l2.cols, 2);
  assert.equal(l2.rows, 1);
  assert.equal(l2.cells.map((c) => c.label).join(""), "AB");

  const l3 = compareSheetLayout(3, 400, 500);
  assert.equal(l3.cols, 3);
  assert.equal(l3.rows, 1);
  assert.equal(l3.cells.map((c) => c.label).join(""), "ABC");

  const l4 = compareSheetLayout(4, 400, 500);
  assert.equal(l4.cols, 2);
  assert.equal(l4.rows, 2);
  assert.equal(l4.cells.map((c) => c.label).join(""), "ABCD");
  assert.equal(compareLabel(3), "D");
});

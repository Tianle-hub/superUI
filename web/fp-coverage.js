"use strict";

(() => {
  const $ = id => document.getElementById(id);

  const COLORS = {
    fp: "#1d6fa5",
    fpMean: "#0e4d7a",
    abc: "#e07016",
    abcMean: "#b54b00",
    start: "#16a34a",
    end: "#dc2626",
    hi: "#0f172a",
    grid: "#e3eae5",
    axis: "#879b90",
    text: "#4e6258",
    ink: "#192925",
  };

  let data = null;
  let loading = null;
  let hoveredKey = null;
  let pinnedKey = "none";

  // 3D orbit state
  let az = -0.82;
  let elev = 0.44;
  let zoom = 1.0;
  let drag = null;
  let dragMoved = false;

  // Hit-test caches for pointer interaction (array of { x, y, key, kind, tr })
  const hitCaches = new Map();

  const isVisible = () =>
    !$("distribution-coverage").hidden && !$("fp-coverage-panel").hidden;

  function epKey(tr) {
    return `${tr.dataset}:${tr.id}`;
  }

  function el(tag, cls = "", text = "") {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null && text !== "") node.textContent = String(text);
    return node;
  }

  function prepCanvas(canvas) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return null;
    const ratio = window.devicePixelRatio || 1;
    const tw = Math.round(w * ratio);
    const th = Math.round(h * ratio);
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.font = "11px ui-monospace, monospace";
    return { ctx, w, h };
  }

  function niceTicks(minV, maxV, maxCount = 5) {
    const span = Math.max(1e-6, maxV - minV);
    const rawStep = span / Math.max(2, maxCount - 1);
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const norm = rawStep / mag;
    let step;
    if (norm <= 1.2) step = 1 * mag;
    else if (norm <= 2.2) step = 2 * mag;
    else if (norm <= 3.5) step = 2.5 * mag;
    else if (norm <= 6.0) step = 5 * mag;
    else step = 10 * mag;
    const start = Math.ceil(minV / step - 1e-9) * step;
    const ticks = [];
    for (let v = start; v <= maxV + step * 1e-6; v += step) {
      ticks.push(Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(6)));
    }
    return ticks;
  }

  function getFilteredTrajs() {
    if (!data) return { fp: [], abc: [], all: [] };
    const splitMode = $("fp-cov-split").value;
    const abcMode = $("fp-cov-abc").value;

    let fp = [];
    if (splitMode !== "none") {
      fp = splitMode === "all"
        ? data.fp_trajectories
        : data.fp_trajectories.filter(t => t.split === splitMode);
    }

    let abc = [];
    if (abcMode !== "none") {
      if (abcMode === "all") abc = data.abc_in_domain_trajectories;
      else if (abcMode === "top25") abc = data.abc_in_domain_trajectories.filter(t => t.datamil_rank !== null && t.datamil_rank <= 25);
      else if (abcMode === "top50") abc = data.abc_in_domain_trajectories.filter(t => t.datamil_rank !== null && t.datamil_rank <= 50);
    }

    return { fp, abc, all: [...fp, ...abc] };
  }

  function getActiveHighlightKey() {
    if (hoveredKey) return hoveredKey;
    if (pinnedKey && pinnedKey !== "none") return pinnedKey;
    return null;
  }

  function findByKey(key) {
    if (!data || !key || key === "none") return null;
    const [ds, idStr] = key.split(":");
    const id = Number(idStr);
    const list = ds === "fp_validation" ? data.fp_trajectories : data.abc_in_domain_trajectories;
    return list.find(t => t.id === id) || null;
  }

  function getGlobalBounds() {
    const sFp = data.summary.fp_validation;
    const sAbc = data.summary.abc_in_domain;
    const xyzMin = [0, 1, 2].map(i => Math.min(sFp.xyz_min[i], sAbc.xyz_min[i]));
    const xyzMax = [0, 1, 2].map(i => Math.max(sFp.xyz_max[i], sAbc.xyz_max[i]));
    const padXyz = [0, 1, 2].map(i => Math.max(0.015, (xyzMax[i] - xyzMin[i]) * 0.06));
    const rpyMin = [0, 1, 2].map(i => Math.min(sFp.rpy_min_deg[i], sAbc.rpy_min_deg[i]));
    const rpyMax = [0, 1, 2].map(i => Math.max(sFp.rpy_max_deg[i], sAbc.rpy_max_deg[i]));
    const padRpy = [0, 1, 2].map(i => Math.max(4, (rpyMax[i] - rpyMin[i]) * 0.08));
    const maxDur = Math.max(sFp.duration_s.max, sAbc.duration_s.max);
    return {
      xyzMin: xyzMin.map((v, i) => v - padXyz[i]),
      xyzMax: xyzMax.map((v, i) => v + padXyz[i]),
      rawXyzMin: xyzMin,
      rawXyzMax: xyzMax,
      rpyMin: rpyMin.map((v, i) => v - padRpy[i]),
      rpyMax: rpyMax.map((v, i) => v + padRpy[i]),
      maxDur,
    };
  }

  function drawMarkerDot(ctx, x, y, color, radius = 3.6, ringColor = "#ffffff", ringWidth = 1.1) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    if (ringWidth > 0) {
      ctx.lineWidth = ringWidth;
      ctx.strokeStyle = ringColor;
      ctx.stroke();
    }
  }

  function updateHoverNote() {
    const note = $("fp-cov-hover-note");
    if (!note || !data) return;
    const key = getActiveHighlightKey();
    const tr = findByKey(key);
    if (!tr) {
      const { fp, abc } = getFilteredTrajs();
      note.textContent =
        `Showing ${fp.length} FP_validation_test-v1 trajectories (blue) and ${abc.length} abc-v1 in_domain_counter trajectories (orange). ` +
        `Green dots = start points, red dots = end points. Hover or click any start/end dot to inspect an episode across all charts.`;
      return;
    }
    const dsLabel = tr.dataset === "fp_validation"
      ? `FP_validation_test-v1 · ep ${tr.id} (${tr.split})`
      : `abc-v1 in_domain_counter · ep ${tr.id}` + (tr.datamil_rank ? ` (DataMIL rank #${tr.datamil_rank}/100)` : "");
    const rMins = [0, 1, 2].map(k => Math.min(...tr.rpy_deg.map(p => p[k])));
    const rMaxs = [0, 1, 2].map(k => Math.max(...tr.rpy_deg.map(p => p[k])));
    const fmt3 = a => `(${a[0].toFixed(3)}, ${a[1].toFixed(3)}, ${a[2].toFixed(3)}) m`;
    note.textContent =
      `${dsLabel} · ${tr.steps} frames (${tr.duration_s.toFixed(1)} s) · disp ${tr.right_disp_m.toFixed(3)} m · ` +
      `Start ${fmt3(tr.start_xyz)} → End ${fmt3(tr.end_xyz)} · ` +
      `RPY [${rMins[0].toFixed(1)}..${rMaxs[0].toFixed(1)}°, ${rMins[1].toFixed(1)}..${rMaxs[1].toFixed(1)}°, ${rMins[2].toFixed(1)}..${rMaxs[2].toFixed(1)}°]`;
  }

  // ==================== 1. INTERACTIVE 3D XYZ PLOT ====================
  function draw3D() {
    if (!data || !isVisible()) return;
    const canvas = $("fp-cov-xyz3d");
    const surf = prepCanvas(canvas);
    if (!surf) return;
    const { ctx, w, h } = surf;
    const { fp, abc } = getFilteredTrajs();
    const bounds = getGlobalBounds();
    const markersMode = $("fp-cov-markers").value;
    const hiKey = getActiveHighlightKey();

    const lo = bounds.xyzMin;
    const hi = bounds.xyzMax;
    const center = [0, 1, 2].map(i => 0.5 * (lo[i] + hi[i]));
    const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 0.05);
    const scale = Math.min(w * 0.62, h * 0.72) * zoom;
    const cx = w * 0.5;
    const cy = h * 0.52;

    const cAz = Math.cos(az), sAz = Math.sin(az);
    const cEl = Math.cos(elev), sEl = Math.sin(elev);

    function project(p) {
      const nx = (p[0] - center[0]) / span;
      const ny = (p[1] - center[1]) / span;
      const nz = (p[2] - center[2]) / span;
      const u = nx * cAz - ny * sAz;
      const depthHoriz = nx * sAz + ny * cAz;
      const v = nz * cEl + depthHoriz * sEl;
      const depth = depthHoriz * cEl - nz * sEl;
      return [cx + u * scale, cy - v * scale, depth];
    }

    // Draw subtle 3D bounding box wireframe & bottom-plane metric grid
    const corners = [
      [lo[0], lo[1], lo[2]], [hi[0], lo[1], lo[2]], [hi[0], hi[1], lo[2]], [lo[0], hi[1], lo[2]],
      [lo[0], lo[1], hi[2]], [hi[0], lo[1], hi[2]], [hi[0], hi[1], hi[2]], [lo[0], hi[1], hi[2]],
    ];
    const pCorners = corners.map(project);

    // Subtle floor fill on z = lo[2]
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pCorners[0][0], pCorners[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(pCorners[i][0], pCorners[i][1]);
    ctx.closePath();
    ctx.fillStyle = "rgba(232, 240, 236, 0.35)";
    ctx.fill();

    // Floor grid lines at nice X and Y ticks
    const xTicks = niceTicks(bounds.rawXyzMin[0], bounds.rawXyzMax[0], 5);
    const yTicks = niceTicks(bounds.rawXyzMin[1], bounds.rawXyzMax[1], 5);
    const zTicks = niceTicks(bounds.rawXyzMin[2], bounds.rawXyzMax[2], 4);

    ctx.strokeStyle = "#dce6e0";
    ctx.lineWidth = 1;
    for (const xv of xTicks) {
      const a = project([xv, lo[1], lo[2]]);
      const b = project([xv, hi[1], lo[2]]);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    }
    for (const yv of yTicks) {
      const a = project([lo[0], yv, lo[2]]);
      const b = project([hi[0], yv, lo[2]]);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    }

    // Wireframe box edges
    const edges = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    ctx.strokeStyle = "#b8c8bf";
    ctx.lineWidth = 1;
    for (const [i, j] of edges) {
      ctx.beginPath();
      ctx.moveTo(pCorners[i][0], pCorners[i][1]);
      ctx.lineTo(pCorners[j][0], pCorners[j][1]);
      ctx.stroke();
    }

    // Axis tick labels along bottom-front / side edges
    ctx.fillStyle = COLORS.text;
    ctx.font = "10.5px ui-monospace, monospace";
    ctx.textAlign = "center";
    for (const xv of xTicks) {
      const p = project([xv, lo[1], lo[2]]);
      ctx.fillText(xv.toFixed(2), p[0], p[1] + 13);
    }
    const xMid = project([0.5 * (lo[0] + hi[0]), lo[1], lo[2]]);
    ctx.font = "600 11px Inter, Segoe UI, sans-serif";
    ctx.fillStyle = "#264e6e";
    ctx.fillText("X (m)", xMid[0], xMid[1] + 27);

    ctx.font = "10.5px ui-monospace, monospace";
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = "left";
    for (const yv of yTicks) {
      const p = project([hi[0], yv, lo[2]]);
      ctx.fillText(yv.toFixed(2), p[0] + 6, p[1] + 4);
    }
    const yMid = project([hi[0], 0.5 * (lo[1] + hi[1]), lo[2]]);
    ctx.font = "600 11px Inter, Segoe UI, sans-serif";
    ctx.fillStyle = "#8a5228";
    ctx.fillText("Y (m)", yMid[0] + 38, yMid[1] + 4);

    ctx.font = "10.5px ui-monospace, monospace";
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = "right";
    for (const zv of zTicks) {
      const p = project([lo[0], lo[1], zv]);
      ctx.fillText(zv.toFixed(2), p[0] - 6, p[1] + 4);
    }
    const zMid = project([lo[0], lo[1], 0.5 * (lo[2] + hi[2])]);
    ctx.font = "600 11px Inter, Segoe UI, sans-serif";
    ctx.fillStyle = "#2b6b49";
    ctx.fillText("Z (m)", zMid[0] - 38, zMid[1] + 4);
    ctx.restore();

    // Draw trajectory polylines (FP blue first, then abc orange so fewer abc trajectories remain clear)
    function drawTrajList(list, color, alpha, width) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = hiKey ? alpha * 0.45 : alpha;
      ctx.lineWidth = width;
      for (const tr of list) {
        if (hiKey && epKey(tr) === hiKey) continue;
        const pts = tr.xyz;
        if (!pts.length) continue;
        ctx.beginPath();
        const p0 = project(pts[0]);
        ctx.moveTo(p0[0], p0[1]);
        for (let i = 1; i < pts.length; i++) {
          const pi = project(pts[i]);
          ctx.lineTo(pi[0], pi[1]);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    drawTrajList(fp, COLORS.fp, 0.34, 1.1);
    drawTrajList(abc, COLORS.abc, 0.55, 1.35);

    // Collect start/end dots and depth-sort back-to-front
    const dotItems = [];
    const hits = [];
    const includeStart = markersMode === "both" || markersMode === "start";
    const includeEnd = markersMode === "both" || markersMode === "end";

    for (const list of [fp, abc]) {
      for (const tr of list) {
        const key = epKey(tr);
        const isHi = hiKey === key;
        if (includeStart) {
          const p = project(tr.start_xyz);
          dotItems.push({ x: p[0], y: p[1], depth: p[2], color: COLORS.start, isHi, kind: "start", key, tr });
          hits.push({ x: p[0], y: p[1], key, kind: "start", tr });
        }
        if (includeEnd) {
          const p = project(tr.end_xyz);
          dotItems.push({ x: p[0], y: p[1], depth: p[2], color: COLORS.end, isHi, kind: "end", key, tr });
          hits.push({ x: p[0], y: p[1], key, kind: "end", tr });
        }
      }
    }
    hitCaches.set(canvas.id, hits);

    // Draw non-highlighted start/end dots sorted by depth (smaller depth = further back)
    dotItems.sort((a, b) => a.depth - b.depth);
    ctx.save();
    for (const d of dotItems) {
      if (d.isHi) continue;
      ctx.globalAlpha = hiKey ? 0.35 : 0.92;
      drawMarkerDot(ctx, d.x, d.y, d.color, 3.6, "#ffffff", 0.9);
    }
    ctx.restore();

    // Draw highlighted episode on top
    const hiTr = findByKey(hiKey);
    if (hiTr) {
      const pts = hiTr.xyz.map(project);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4.8;
      ctx.stroke();
      ctx.strokeStyle = COLORS.hi;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      const ps = project(hiTr.start_xyz);
      const pe = project(hiTr.end_xyz);
      drawMarkerDot(ctx, ps[0], ps[1], COLORS.start, 6.2, "#ffffff", 2.0);
      drawMarkerDot(ctx, pe[0], pe[1], COLORS.end, 6.2, "#ffffff", 2.0);
      ctx.restore();
    }

    // Mini orientation triad in bottom-left corner
    const triadOrigin = [38, h - 36];
    const unitAxes = [
      ["X", [1, 0, 0], "#317ba7"],
      ["Y", [0, 1, 0], "#bd7141"],
      ["Z", [0, 0, 1], "#3d8259"],
    ];
    ctx.save();
    ctx.font = "600 10.5px ui-monospace, monospace";
    for (const [lbl, vec, col] of unitAxes) {
      const u = vec[0] * cAz - vec[1] * sAz;
      const dh = vec[0] * sAz + vec[1] * cAz;
      const v = vec[2] * cEl + dh * sEl;
      const ex = triadOrigin[0] + u * 24;
      const ey = triadOrigin[1] - v * 24;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(triadOrigin[0], triadOrigin[1]);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.textAlign = "center";
      ctx.fillText(lbl, ex + u * 8, ey - v * 8 + 3);
    }
    ctx.restore();
  }

  // ==================== 2. 2D PROJECTIONS (XY, XZ, YZ) ====================
  function drawProjection(canvasId, ix, iy, xLabel, yLabel) {
    if (!data || !isVisible()) return;
    const canvas = $(canvasId);
    const surf = prepCanvas(canvas);
    if (!surf) return;
    const { ctx, w, h } = surf;
    const { fp, abc } = getFilteredTrajs();
    const bounds = getGlobalBounds();
    const markersMode = $("fp-cov-markers").value;
    const hiKey = getActiveHighlightKey();

    const left = 54;
    const right = w - 18;
    const top = 16;
    const bottom = h - 38;
    const plotW = Math.max(20, right - left);
    const plotH = Math.max(20, bottom - top);

    const xMin = bounds.xyzMin[ix], xMax = bounds.xyzMax[ix];
    const yMin = bounds.xyzMin[iy], yMax = bounds.xyzMax[iy];
    const dataW = Math.max(1e-4, xMax - xMin);
    const dataH = Math.max(1e-4, yMax - yMin);

    // Equal metric scale centered inside plot box
    const pxPerM = Math.min(plotW / dataW, plotH / dataH);
    const xCx = 0.5 * (xMin + xMax);
    const yCy = 0.5 * (yMin + yMax);
    const boxCx = left + plotW * 0.5;
    const boxCy = top + plotH * 0.5;

    const toX = v => boxCx + (v - xCx) * pxPerM;
    const toY = v => boxCy - (v - yCy) * pxPerM;

    const visXMin = xCx - (plotW * 0.5) / pxPerM;
    const visXMax = xCx + (plotW * 0.5) / pxPerM;
    const visYMin = yCy - (plotH * 0.5) / pxPerM;
    const visYMax = yCy + (plotH * 0.5) / pxPerM;

    // Grid & ticks
    const xTicks = niceTicks(visXMin, visXMax, 5);
    const yTicks = niceTicks(visYMin, visYMax, 5);
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = COLORS.text;
    ctx.font = "10.5px ui-monospace, monospace";

    ctx.textAlign = "center";
    for (const xv of xTicks) {
      const px = toX(xv);
      if (px < left - 1 || px > right + 1) continue;
      ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, bottom); ctx.stroke();
      ctx.fillText(xv.toFixed(2), px, bottom + 14);
    }
    ctx.textAlign = "right";
    for (const yv of yTicks) {
      const py = toY(yv);
      if (py < top - 1 || py > bottom + 1) continue;
      ctx.beginPath(); ctx.moveTo(left, py); ctx.lineTo(right, py); ctx.stroke();
      ctx.fillText(yv.toFixed(2), left - 6, py + 3.5);
    }

    // Axis titles
    ctx.fillStyle = COLORS.ink;
    ctx.font = "600 11px Inter, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(xLabel, left + plotW * 0.5, h - 6);
    ctx.save();
    ctx.translate(14, top + plotH * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(yLabel, 0, 0);
    ctx.restore();

    // Clip to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, plotW, plotH);
    ctx.clip();

    function drawList(list, color, alpha, width) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = hiKey ? alpha * 0.45 : alpha;
      ctx.lineWidth = width;
      for (const tr of list) {
        if (hiKey && epKey(tr) === hiKey) continue;
        const pts = tr.xyz;
        if (!pts.length) continue;
        ctx.beginPath();
        ctx.moveTo(toX(pts[0][ix]), toY(pts[0][iy]));
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(toX(pts[i][ix]), toY(pts[i][iy]));
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    drawList(fp, COLORS.fp, 0.35, 1.05);
    drawList(abc, COLORS.abc, 0.55, 1.3);

    // Start & end markers + hit cache
    const includeStart = markersMode === "both" || markersMode === "start";
    const includeEnd = markersMode === "both" || markersMode === "end";
    const hits = [];

    ctx.save();
    ctx.globalAlpha = hiKey ? 0.35 : 0.92;
    for (const list of [fp, abc]) {
      for (const tr of list) {
        const key = epKey(tr);
        if (includeStart) {
          const sx = toX(tr.start_xyz[ix]), sy = toY(tr.start_xyz[iy]);
          hits.push({ x: sx, y: sy, key, kind: "start", tr });
          if (hiKey !== key) drawMarkerDot(ctx, sx, sy, COLORS.start, 3.2, "#ffffff", 0.8);
        }
        if (includeEnd) {
          const ex = toX(tr.end_xyz[ix]), ey = toY(tr.end_xyz[iy]);
          hits.push({ x: ex, y: ey, key, kind: "end", tr });
          if (hiKey !== key) drawMarkerDot(ctx, ex, ey, COLORS.end, 3.2, "#ffffff", 0.8);
        }
      }
    }
    ctx.restore();
    hitCaches.set(canvasId, hits);

    // Highlighted trajectory
    const hiTr = findByKey(hiKey);
    if (hiTr) {
      const pts = hiTr.xyz;
      ctx.beginPath();
      ctx.moveTo(toX(pts[0][ix]), toY(pts[0][iy]));
      for (let i = 1; i < pts.length; i++) ctx.lineTo(toX(pts[i][ix]), toY(pts[i][iy]));
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 4.4;
      ctx.stroke();
      ctx.strokeStyle = COLORS.hi;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      drawMarkerDot(ctx, toX(hiTr.start_xyz[ix]), toY(hiTr.start_xyz[iy]), COLORS.start, 5.5, "#ffffff", 1.8);
      drawMarkerDot(ctx, toX(hiTr.end_xyz[ix]), toY(hiTr.end_xyz[iy]), COLORS.end, 5.5, "#ffffff", 1.8);
    }

    ctx.restore();
    ctx.strokeStyle = COLORS.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(left, top, plotW, plotH);
  }

  // ==================== 3. STACKED TIME-SERIES (XYZ & RPY) ====================
  function computeGroupMean(list, field, dimIdx, normalized, maxSteps) {
    if (!list.length) return [];
    if (normalized) {
      const nBins = 60;
      const pts = [];
      for (let b = 0; b <= nBins; b++) {
        const frac = b / nBins;
        let sum = 0, cnt = 0;
        for (const tr of list) {
          const arr = tr[field];
          if (!arr.length) continue;
          const fIdx = frac * (arr.length - 1);
          const lo = Math.floor(fIdx);
          const hi = Math.min(arr.length - 1, lo + 1);
          const w = fIdx - lo;
          sum += arr[lo][dimIdx] * (1 - w) + arr[hi][dimIdx] * w;
          cnt++;
        }
        if (cnt > 0) pts.push([frac, sum / cnt]);
      }
      return pts;
    } else {
      const minActive = Math.min(5, list.length);
      const pts = [];
      for (let step = 0; step < maxSteps; step++) {
        let sum = 0, cnt = 0;
        for (const tr of list) {
          if (step < tr[field].length) {
            sum += tr[field][step][dimIdx];
            cnt++;
          }
        }
        if (cnt >= minActive) pts.push([step / data.fps, sum / cnt]);
      }
      return pts;
    }
  }

  function drawStackedTimeSeries(canvasId, field, dimLabels, mins, maxs, unitFmt, zeroLine = false) {
    if (!data || !isVisible()) return;
    const canvas = $(canvasId);
    const surf = prepCanvas(canvas);
    if (!surf) return;
    const { ctx, w, h } = surf;
    const { fp, abc } = getFilteredTrajs();
    const bounds = getGlobalBounds();
    const normalized = $("fp-cov-time-axis").value === "normalized";
    const hiKey = getActiveHighlightKey();

    const left = 58;
    const right = w - 18;
    const topPad = 14;
    const bottomPad = 34;
    const gap = 16;
    const plotW = Math.max(20, right - left);
    const bandH = Math.max(36, (h - topPad - bottomPad - gap * 2) / 3);

    const xMax = normalized ? 1.0 : Math.ceil(bounds.maxDur);
    const maxSteps = Math.ceil(bounds.maxDur * data.fps) + 1;
    const xAt = val => left + Math.max(0, Math.min(1, val / xMax)) * plotW;
    const xTicks = normalized
      ? [0, 0.25, 0.5, 0.75, 1.0]
      : niceTicks(0, xMax, 6);

    for (let d = 0; d < 3; d++) {
      const yTop = topPad + d * (bandH + gap);
      const yBot = yTop + bandH;
      const yMin = mins[d];
      const yMax = maxs[d];
      const yAt = v => yBot - ((v - yMin) / Math.max(1e-6, yMax - yMin)) * bandH;

      // Horizontal ticks & grid
      const yTicks = niceTicks(yMin, yMax, 4);
      ctx.font = "10.5px ui-monospace, monospace";
      for (const yv of yTicks) {
        const py = yAt(yv);
        if (py < yTop - 1 || py > yBot + 1) continue;
        ctx.strokeStyle = COLORS.grid;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(left, py); ctx.lineTo(right, py); ctx.stroke();
        ctx.fillStyle = COLORS.text;
        ctx.textAlign = "right";
        ctx.fillText(unitFmt(yv), left - 6, py + 3.5);
      }

      // Vertical time grid
      for (const xv of xTicks) {
        const px = xAt(xv);
        ctx.strokeStyle = "#edf2ee";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, yTop); ctx.lineTo(px, yBot); ctx.stroke();
      }

      // Optional 0° reference line for RPY
      if (zeroLine && yMin < 0 && yMax > 0) {
        const pz = yAt(0);
        ctx.save();
        ctx.strokeStyle = "#95a89d";
        ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(left, pz); ctx.lineTo(right, pz); ctx.stroke();
        ctx.restore();
      }

      // Clip trajectories to subplot
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, yTop, plotW, bandH);
      ctx.clip();

      function drawGroup(list, color, alpha, width) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = hiKey ? alpha * 0.4 : alpha;
        ctx.lineWidth = width;
        for (const tr of list) {
          if (hiKey && epKey(tr) === hiKey) continue;
          const arr = tr[field];
          const n = arr.length;
          if (n < 2) continue;
          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const xv = normalized ? i / (n - 1) : i / data.fps;
            const px = xAt(xv);
            const py = yAt(arr[i][d]);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      drawGroup(fp, COLORS.fp, 0.24, 0.95);
      drawGroup(abc, COLORS.abc, 0.36, 1.1);

      // Bold mean curves for each visible dataset
      function drawMean(list, color) {
        const meanPts = computeGroupMean(list, field, d, normalized, maxSteps);
        if (meanPts.length < 2) return;
        ctx.save();
        ctx.beginPath();
        meanPts.forEach(([xv, yv], i) => {
          const px = xAt(xv), py = yAt(yv);
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        ctx.strokeStyle = "#ffffff";
        ctx.globalAlpha = hiKey ? 0.5 : 0.9;
        ctx.lineWidth = 4.0;
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.globalAlpha = hiKey ? 0.55 : 0.95;
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.restore();
      }

      drawMean(fp, COLORS.fpMean);
      drawMean(abc, COLORS.abcMean);

      // Highlighted episode curve + start/end markers
      const hiTr = findByKey(hiKey);
      if (hiTr) {
        const arr = hiTr[field];
        const n = arr.length;
        if (n >= 2) {
          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const xv = normalized ? i / (n - 1) : i / data.fps;
            const px = xAt(xv), py = yAt(arr[i][d]);
            if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          }
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 4.4;
          ctx.stroke();
          ctx.strokeStyle = COLORS.hi;
          ctx.lineWidth = 2.4;
          ctx.stroke();
          const x0 = xAt(0), y0 = yAt(arr[0][d]);
          const x1 = xAt(normalized ? 1 : (n - 1) / data.fps), y1 = yAt(arr[n - 1][d]);
          drawMarkerDot(ctx, x0, y0, COLORS.start, 4.4, "#ffffff", 1.5);
          drawMarkerDot(ctx, x1, y1, COLORS.end, 4.4, "#ffffff", 1.5);
        }
      }

      ctx.restore();

      // Subplot border and band label
      ctx.strokeStyle = COLORS.axis;
      ctx.lineWidth = 1;
      ctx.strokeRect(left, yTop, plotW, bandH);

      ctx.save();
      ctx.fillStyle = "rgba(255,255,255,0.88)";
      ctx.fillRect(left + 6, yTop + 5, 68, 17);
      ctx.fillStyle = COLORS.ink;
      ctx.font = "600 11px Inter, Segoe UI, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(dimLabels[d], left + 10, yTop + 17);
      ctx.restore();

      // X-axis ticks on bottom band
      if (d === 2) {
        ctx.fillStyle = COLORS.text;
        ctx.font = "10.5px ui-monospace, monospace";
        ctx.textAlign = "center";
        for (const xv of xTicks) {
          const px = xAt(xv);
          const lbl = normalized ? `${Math.round(xv * 100)}%` : `${xv.toFixed(0)}s`;
          ctx.fillText(lbl, px, yBot + 15);
        }
        ctx.fillStyle = COLORS.ink;
        ctx.font = "600 11px Inter, Segoe UI, sans-serif";
        ctx.fillText(normalized ? "Episode progress (%)" : "Time (s, 10 fps)", left + plotW * 0.5, h - 4);
      }
    }
  }

  function redrawAll() {
    if (!data || !isVisible()) return;
    const bounds = getGlobalBounds();
    draw3D();
    drawProjection("fp-cov-xy", 0, 1, "X (m)", "Y (m)");
    drawProjection("fp-cov-xz", 0, 2, "X (m)", "Z (m)");
    drawProjection("fp-cov-yz", 1, 2, "Y (m)", "Z (m)");
    drawStackedTimeSeries(
      "fp-cov-time-xyz", "xyz", ["X (m)", "Y (m)", "Z (m)"],
      bounds.xyzMin, bounds.xyzMax, v => v.toFixed(2), false
    );
    drawStackedTimeSeries(
      "fp-cov-time-rpy", "rpy_deg", ["Roll (°)", "Pitch (°)", "Yaw (°)"],
      bounds.rpyMin, bounds.rpyMax, v => `${v.toFixed(0)}°`, true
    );
    updateHoverNote();
  }

  // ==================== KPIs, SELECTOR & SUMMARY TABLE ====================
  function renderStaticMeta() {
    const sFp = data.summary.fp_validation;
    const sAbc = data.summary.abc_in_domain;
    const gap = data.summary.coverage_gap;
    const audit = data.fp_scene_audit;

    // Populate KPI strip
    const kpiRoot = $("fp-cov-kpis");
    kpiRoot.replaceChildren();
    const cards = [
      {
        label: "FP_validation_test-v1 (Target)",
        value: `${sFp.n_episodes} eps`,
        sub: `${sFp.n_frames.toLocaleString()} frames · 100% in_domain_counter · ${audit.left_grip_active_episodes} L-grip`,
      },
      {
        label: "abc-v1 in_domain_counter (Source)",
        value: `${sAbc.n_episodes} eps`,
        sub: `${sAbc.n_frames.toLocaleString()} frames · median dur ${sAbc.duration_s.median.toFixed(1)}s vs FP ${sFp.duration_s.median.toFixed(1)}s`,
      },
      {
        label: "3D Workspace Coverage (FP → abc)",
        value: `${(gap.fp_points_in_abc_bbox_frac * 100).toFixed(1)}% in bbox`,
        sub: `Median NN ${(gap.fp_to_abc_point_nn_m.median * 100).toFixed(2)} cm · ${(gap.fp_to_abc_point_nn_m.within_5cm_frac * 100).toFixed(1)}% within 5 cm`,
      },
      {
        label: "Start / End Nearest-Neighbor",
        value: `${(gap.fp_to_abc_start_nn_m.median * 100).toFixed(1)} / ${(gap.fp_to_abc_end_nn_m.median * 100).toFixed(1)} cm`,
        sub: `p95 start ${(gap.fp_to_abc_start_nn_m.p95 * 100).toFixed(1)} cm · p95 end ${(gap.fp_to_abc_end_nn_m.p95 * 100).toFixed(1)} cm`,
      },
    ];
    for (const c of cards) {
      const box = el("div", "mt-kpi");
      box.append(el("span", "mt-kpi-label", c.label), el("strong", "mt-kpi-value", c.value), el("small", "mt-kpi-sub", c.sub));
      kpiRoot.append(box);
    }

    // Populate episode highlight selector
    const sel = $("fp-cov-highlight");
    sel.replaceChildren(new Option("None (overlay all)", "none"));
    const grpFp = document.createElement("optgroup");
    grpFp.label = `FP_validation_test-v1 (${data.fp_trajectories.length} eps)`;
    for (const tr of data.fp_trajectories) {
      grpFp.append(new Option(`FP ep ${tr.id} (${tr.split}, ${tr.duration_s.toFixed(1)}s)`, epKey(tr)));
    }
    const grpAbc = document.createElement("optgroup");
    grpAbc.label = `abc-v1 in_domain_counter (${data.abc_in_domain_trajectories.length} eps)`;
    for (const tr of data.abc_in_domain_trajectories) {
      const rk = tr.datamil_rank ? `, DataMIL #${tr.datamil_rank}` : "";
      grpAbc.append(new Option(`abc ep ${tr.id} (${tr.duration_s.toFixed(1)}s${rk})`, epKey(tr)));
    }
    sel.append(grpFp, grpAbc);

    // Populate coverage comparison table
    const tbody = $("fp-cov-summary-tbody");
    tbody.replaceChildren();
    const fmtRange = (a, b, unit, d = 3) => `[${a.toFixed(d)}, ${b.toFixed(d)}] ${unit}`;
    const rows = [
      [
        "Position X",
        `${fmtRange(sFp.xyz_min[0], sFp.xyz_max[0], "m")} (span ${sFp.xyz_span[0].toFixed(3)} m)`,
        `${fmtRange(sAbc.xyz_min[0], sAbc.xyz_max[0], "m")} (span ${sAbc.xyz_span[0].toFixed(3)} m)`,
        `FP extends ${((sFp.xyz_max[0] - sAbc.xyz_max[0]) * 100).toFixed(1)} cm further +X, ${((sAbc.xyz_min[0] - sFp.xyz_min[0]) * 100).toFixed(1)} cm −X`,
      ],
      [
        "Position Y",
        `${fmtRange(sFp.xyz_min[1], sFp.xyz_max[1], "m")} (span ${sFp.xyz_span[1].toFixed(3)} m)`,
        `${fmtRange(sAbc.xyz_min[1], sAbc.xyz_max[1], "m")} (span ${sAbc.xyz_span[1].toFixed(3)} m)`,
        `FP extends ${((sFp.xyz_max[1] - sAbc.xyz_max[1]) * 100).toFixed(1)} cm +Y, ${((sAbc.xyz_min[1] - sFp.xyz_min[1]) * 100).toFixed(1)} cm −Y`,
      ],
      [
        "Position Z",
        `${fmtRange(sFp.xyz_min[2], sFp.xyz_max[2], "m")} (span ${sFp.xyz_span[2].toFixed(3)} m)`,
        `${fmtRange(sAbc.xyz_min[2], sAbc.xyz_max[2], "m")} (span ${sAbc.xyz_span[2].toFixed(3)} m)`,
        `Nearly identical vertical envelope (Δ span ${((sFp.xyz_span[2] - sAbc.xyz_span[2]) * 100).toFixed(1)} cm)`,
      ],
      [
        "Start Point XYZ (Green)",
        `X ${fmtRange(sFp.start_xyz_min[0], sFp.start_xyz_max[0], "m", 2)} · Y ${fmtRange(sFp.start_xyz_min[1], sFp.start_xyz_max[1], "m", 2)}`,
        `X ${fmtRange(sAbc.start_xyz_min[0], sAbc.start_xyz_max[0], "m", 2)} · Y ${fmtRange(sAbc.start_xyz_min[1], sAbc.start_xyz_max[1], "m", 2)}`,
        `FP→abc start NN: median ${(gap.fp_to_abc_start_nn_m.median * 100).toFixed(1)} cm, max ${(gap.fp_to_abc_start_nn_m.max * 100).toFixed(1)} cm`,
      ],
      [
        "End Point XYZ (Red)",
        `X ${fmtRange(sFp.end_xyz_min[0], sFp.end_xyz_max[0], "m", 2)} · Z ${fmtRange(sFp.end_xyz_min[2], sFp.end_xyz_max[2], "m", 2)}`,
        `X ${fmtRange(sAbc.end_xyz_min[0], sAbc.end_xyz_max[0], "m", 2)} · Z ${fmtRange(sAbc.end_xyz_min[2], sAbc.end_xyz_max[2], "m", 2)}`,
        `FP→abc end NN: median ${(gap.fp_to_abc_end_nn_m.median * 100).toFixed(1)} cm, max ${(gap.fp_to_abc_end_nn_m.max * 100).toFixed(1)} cm`,
      ],
      [
        "Orientation Roll (X)",
        `${fmtRange(sFp.rpy_min_deg[0], sFp.rpy_max_deg[0], "°", 1)} (p5–95: ${sFp.rpy_p05_deg[0]}..${sFp.rpy_p95_deg[0]}°)`,
        `${fmtRange(sAbc.rpy_min_deg[0], sAbc.rpy_max_deg[0], "°", 1)} (p5–95: ${sAbc.rpy_p05_deg[0]}..${sAbc.rpy_p95_deg[0]}°)`,
        "FP has wider roll extremes (+14.4° / −11.9°); core p5–95 closely aligned",
      ],
      [
        "Orientation Pitch (Y)",
        `${fmtRange(sFp.rpy_min_deg[1], sFp.rpy_max_deg[1], "°", 1)} (p5–95: ${sFp.rpy_p05_deg[1]}..${sFp.rpy_p95_deg[1]}°)`,
        `${fmtRange(sAbc.rpy_min_deg[1], sAbc.rpy_max_deg[1], "°", 1)} (p5–95: ${sAbc.rpy_p05_deg[1]}..${sAbc.rpy_p95_deg[1]}°)`,
        "Core p5–95 matches within ~0.3°; abc reaches slightly higher +pitch",
      ],
      [
        "Orientation Yaw (Z)",
        `${fmtRange(sFp.rpy_min_deg[2], sFp.rpy_max_deg[2], "°", 1)} (p5–95: ${sFp.rpy_p05_deg[2]}..${sFp.rpy_p95_deg[2]}°)`,
        `${fmtRange(sAbc.rpy_min_deg[2], sAbc.rpy_max_deg[2], "°", 1)} (p5–95: ${sAbc.rpy_p05_deg[2]}..${sAbc.rpy_p95_deg[2]}°)`,
        "Nearly identical yaw coverage across full range (no ±180° wraps)",
      ],
      [
        "Episode Duration & Disp",
        `${sFp.duration_s.min.toFixed(1)}–${sFp.duration_s.max.toFixed(1)} s (med ${sFp.duration_s.median.toFixed(1)} s) · disp ${sFp.right_disp_m.median.toFixed(3)} m`,
        `${sAbc.duration_s.min.toFixed(1)}–${sAbc.duration_s.max.toFixed(1)} s (med ${sAbc.duration_s.median.toFixed(1)} s) · disp ${sAbc.right_disp_m.median.toFixed(3)} m`,
        "Matched 10 fps temporal pacing and reach amplitude",
      ],
    ];
    for (const r of rows) {
      const tr = document.createElement("tr");
      r.forEach((cell, idx) => {
        const td = document.createElement(idx === 0 ? "th" : "td");
        if (idx === 0) td.scope = "row";
        td.textContent = cell;
        tr.append(td);
      });
      tbody.append(tr);
    }
  }

  // ==================== INTERACTION WIRING ====================
  function nearestHit(canvas, clientX, clientY, radiusPx = 11) {
    const hits = hitCaches.get(canvas.id);
    if (!hits || !hits.length) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best = null;
    let bestD2 = radiusPx * radiusPx;
    for (const h of hits) {
      const dx = h.x - x;
      const dy = h.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= bestD2) {
        bestD2 = d2;
        best = h;
      }
    }
    return best;
  }

  function wire3DInteractions() {
    const c3d = $("fp-cov-xyz3d");
    c3d.addEventListener("pointerdown", e => {
      drag = [e.clientX, e.clientY];
      dragMoved = false;
      c3d.setPointerCapture(e.pointerId);
    });
    c3d.addEventListener("pointermove", e => {
      if (drag) {
        const dx = e.clientX - drag[0];
        const dy = e.clientY - drag[1];
        if (Math.hypot(dx, dy) > 2) dragMoved = true;
        az += dx * 0.009;
        elev = Math.max(-1.52, Math.min(1.52, elev + dy * 0.009));
        drag = [e.clientX, e.clientY];
        draw3D();
        return;
      }
      const hit = nearestHit(c3d, e.clientX, e.clientY, 10);
      const nextKey = hit ? hit.key : null;
      if (nextKey !== hoveredKey) {
        hoveredKey = nextKey;
        redrawAll();
      }
    });
    c3d.addEventListener("pointerup", e => {
      if (drag && !dragMoved) {
        const hit = nearestHit(c3d, e.clientX, e.clientY, 12);
        if (hit) {
          pinnedKey = pinnedKey === hit.key ? "none" : hit.key;
          $("fp-cov-highlight").value = pinnedKey;
          redrawAll();
        }
      }
      drag = null;
    });
    c3d.addEventListener("lostpointercapture", () => { drag = null; });
    c3d.addEventListener("pointerleave", () => {
      if (hoveredKey !== null) {
        hoveredKey = null;
        redrawAll();
      }
    });
    c3d.addEventListener("wheel", e => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0012);
      zoom = Math.max(0.55, Math.min(2.8, zoom * factor));
      draw3D();
    }, { passive: false });

    // Camera preset buttons
    document.querySelectorAll("[data-fp-view]").forEach(btn => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.fpView;
        if (mode === "iso" || mode === "reset") { az = -0.82; elev = 0.44; zoom = 1.0; }
        else if (mode === "xy") { az = 0.0; elev = Math.PI / 2 - 0.001; }
        else if (mode === "xz") { az = 0.0; elev = 0.0; }
        else if (mode === "yz") { az = -Math.PI / 2; elev = 0.0; }
        draw3D();
      });
    });

    // Hover/click on 2D projection canvases too
    for (const cid of ["fp-cov-xy", "fp-cov-xz", "fp-cov-yz"]) {
      const c = $(cid);
      c.addEventListener("pointermove", e => {
        const hit = nearestHit(c, e.clientX, e.clientY, 10);
        const nextKey = hit ? hit.key : null;
        if (nextKey !== hoveredKey) {
          hoveredKey = nextKey;
          redrawAll();
        }
      });
      c.addEventListener("pointerleave", () => {
        if (hoveredKey !== null) {
          hoveredKey = null;
          redrawAll();
        }
      });
      c.addEventListener("click", e => {
        const hit = nearestHit(c, e.clientX, e.clientY, 12);
        if (hit) {
          pinnedKey = pinnedKey === hit.key ? "none" : hit.key;
          $("fp-cov-highlight").value = pinnedKey;
          redrawAll();
        }
      });
    }
  }

  function wireControls() {
    for (const id of ["fp-cov-split", "fp-cov-abc", "fp-cov-markers", "fp-cov-time-axis"]) {
      $(id).addEventListener("change", redrawAll);
    }
    $("fp-cov-highlight").addEventListener("change", e => {
      pinnedKey = e.target.value;
      redrawAll();
    });
  }

  async function ensureLoaded(force = false) {
    if (data && !force) {
      requestAnimationFrame(redrawAll);
      return;
    }
    if (loading && !force) return loading;
    const status = $("fp-cov-status");
    status.hidden = false;
    status.textContent = "Loading FP_validation_test-v1 trajectory coverage…";
    $("fp-cov-body").hidden = true;
    loading = fetch("/api/coverage/alphabot2/fp_validation")
      .then(async res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(payload => {
        data = payload;
        status.hidden = true;
        $("fp-cov-body").hidden = false;
        renderStaticMeta();
        requestAnimationFrame(redrawAll);
      })
      .catch(err => {
        status.hidden = false;
        status.textContent = `Failed to load FP_validation_test-v1 coverage: ${err.message}`;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  wire3DInteractions();
  wireControls();

  window.addEventListener("demoscope-view-change", e => {
    if (e.detail?.fpCov) ensureLoaded(false);
  });

  const panel = $("fp-coverage-panel");
  if (panel) {
    new ResizeObserver(() => {
      if (data && isVisible()) redrawAll();
    }).observe(panel);
  }

  window.demoScopeFpValidation = {
    refresh() {
      data = null;
      loading = null;
      if (isVisible()) ensureLoaded(true);
    },
    redraw: redrawAll,
  };
})();

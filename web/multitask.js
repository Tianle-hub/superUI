"use strict";

(() => {
  const $ = id => document.getElementById(id);

  function el(tag, cls = "", text = "") {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null && text !== "") node.textContent = String(text);
    return node;
  }

  function setOptions(selectId, entries, preferred) {
    const sel = $(selectId);
    const prev = preferred !== undefined ? preferred : sel.value;
    sel.replaceChildren(...entries.map(([val, label]) => new Option(label, String(val))));
    if (entries.some(([val]) => String(val) === String(prev))) {
      sel.value = String(prev);
    }
  }

  function fmtPct(v, digits = 1) {
    if (v === null || v === undefined || !Number.isFinite(v)) return "—";
    return (100 * v).toFixed(digits) + "%";
  }

  function fmtDelta(v, digits = 1) {
    if (v === null || v === undefined || !Number.isFinite(v)) return { text: "—", cls: "flat" };
    const pts = 100 * v;
    if (Math.abs(pts) < 0.05) return { text: "0.0", cls: "flat" };
    return {
      text: (pts > 0 ? "+" : "−") + Math.abs(pts).toFixed(digits),
      cls: pts > 0 ? "pos" : "neg",
    };
  }

  function fmtStep(step) {
    if (step === null || step === undefined) return "";
    return step >= 1000 ? (step / 1000).toFixed(step % 1000 === 0 ? 0 : 1) + "k" : String(step);
  }

  function fmtMse(v) {
    if (v === null || v === undefined || !Number.isFinite(v)) return "";
    return "val " + v.toFixed(4);
  }

  function axisNumber(value) {
    return Number(value.toPrecision(4)).toString();
  }

  function scoreText(n) {
    if (n === null || n === undefined || !Number.isFinite(n)) return "Unavailable";
    const m = Math.abs(n);
    return (m > 0 && m < 0.001) || m >= 1e5 ? n.toExponential(3) : n.toFixed(5);
  }

  function pickCheckpoint(summary, rule, stageIndex = 2) {
    if (!summary || !summary.checkpoints) return null;
    if (rule === "peak") return summary.peak;
    if (rule === "val") return summary.val_selected;
    if (rule === "stage") {
      const steps = summary.steps || [];
      if (!steps.length) return null;
      const idx = Math.max(0, Math.min(steps.length - 1, Number(stageIndex)));
      return summary.checkpoints[String(steps[idx])] || null;
    }
    if (summary.checkpoints[String(rule)]) {
      return summary.checkpoints[String(rule)];
    }
    const stageMap = { "8000": 0, "16000": 1, "32000": 2 };
    if (String(rule) in stageMap && summary.steps && summary.steps.length) {
      const idx = Math.min(stageMap[String(rule)], summary.steps.length - 1);
      return summary.checkpoints[String(summary.steps[idx])] || null;
    }
    return summary.peak;
  }

  function makeSrCell(ckpt, { highlight = false, showSub = true, digits = 1 } = {}) {
    const td = document.createElement("td");
    td.className = "mt-cell-sr" + (highlight ? " best" : "");
    if (!ckpt || !Number.isFinite(ckpt.mean_success_rate)) {
      td.textContent = "—";
      return td;
    }
    const share = (100 * ckpt.mean_success_rate).toFixed(1) + "%";
    td.append(el("strong", "", fmtPct(ckpt.mean_success_rate, digits)));
    const bar = el("div", "mix-outcome-bar");
    bar.style.setProperty("--success-share", share);
    bar.setAttribute("aria-hidden", "true");
    td.append(bar);
    if (showSub) {
      const parts = [];
      if (ckpt.step !== undefined && ckpt.step !== null) parts.push("@" + fmtStep(ckpt.step));
      if (ckpt.mean_validation_loss !== null && ckpt.mean_validation_loss !== undefined) {
        parts.push(fmtMse(ckpt.mean_validation_loss));
      }
      if (parts.length) td.append(el("span", "mt-cell-sub", parts.join(" · ")));
    }
    return td;
  }

  function makeTaskSrCell(sr, { highlight = false } = {}) {
    const td = document.createElement("td");
    td.className = "mt-cell-sr" + (highlight ? " best" : "");
    if (sr === null || sr === undefined || !Number.isFinite(sr)) {
      td.textContent = "—";
      return td;
    }
    const share = (100 * sr).toFixed(1) + "%";
    td.append(el("strong", "", fmtPct(sr, 0)));
    const bar = el("div", "mix-outcome-bar");
    bar.style.setProperty("--success-share", share);
    bar.setAttribute("aria-hidden", "true");
    td.append(bar);
    return td;
  }

  function makeDeltaCell(delta, note = "") {
    const td = document.createElement("td");
    const d = fmtDelta(delta);
    td.append(el("span", "mt-delta " + d.cls, d.text));
    if (note && d.text !== "—") td.append(el("span", "mt-cell-sub", note));
    return td;
  }

  // ==================== SHARED STATE ====================
  const mtPlots = createPlots({
    trajectoryId: "mt-traj",
    signalId: "mt-signal",
    viewId: "mt-projection",
    containerSelector: "#mt-inspector-workspace .inspection",
  });

  let overview = null;
  let focusedBaseBasket = "s1_small";

  // Influence inspector state
  const influenceCache = new Map();
  let infData = null;
  let infRowsAll = [];
  let infBins = [];
  let activeBin = null;
  let infMatches = [];
  let infShown = 0;
  const pageSize = 25;
  let activeRow = null;
  let activeEpisode = null;
  let epStep = 0;
  let epPending = 0;
  let epAnim = null;
  let frameSeq = null;
  let framePlaying = false;
  let frameLastTs = 0;
  let frameFloatStep = 0;
  const video = $("mt-video");
  const frameImg = $("mt-frameImg");

  const isMtInspectorVisible = () => !$("inspector").hidden && !$("mt-inspector-body").hidden;
  const isMtBaseVisible = () => !$("distribution-coverage").hidden && !$("mt-base-panel").hidden;
  const isMtMixVisible = () => !$("distribution-coverage").hidden && !$("mt-mix-panel").hidden;

  const PRIMARY_6 = new Set(["s1_small", "s2_medium", "s3_large", "d1_small", "d1_medium", "d1_large"]);

  function matchesCohort(bkey, cohort) {
    if (cohort === "primary6") return PRIMARY_6.has(bkey);
    if (cohort === "remaining10") return !PRIMARY_6.has(bkey);
    return true;
  }

  function renderActiveView() {
    if (!overview) return;
    if (isMtBaseVisible()) {
      renderBaseSection();
      requestAnimationFrame(() => renderBaseCurves(focusedBaseBasket));
    }
    if (isMtMixVisible()) {
      renderMixSection();
      requestAnimationFrame(() =>
        renderMixCharts($("mt-mix-basket").value, $("mt-mix-version").value, $("mt-mix-rule").value)
      );
    }
    if (isMtInspectorVisible()) {
      ensureInfluenceLoaded();
      requestAnimationFrame(() => mtPlots.redraw());
    }
  }

  window.addEventListener("demoscope-view-change", () => {
    if (!isMtInspectorVisible()) stopPlayback();
    renderActiveView();
  });

  // ==================== CANVAS HELPERS ====================
  function prepCanvas(canvas) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return null;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = "11px ui-monospace, monospace";
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    return { ctx, w, h };
  }

  function drawLineChart(canvas, { series, xLabels, yMin, yMax, yFmt, hLines = [] }) {
    const surf = prepCanvas(canvas);
    if (!surf) return;
    const { ctx, w, h } = surf;
    const left = 52;
    const right = w - 20;
    const top = 18;
    const bottom = h - 34;
    const plotW = Math.max(10, right - left);
    const plotH = Math.max(10, bottom - top);

    const xAt = idx =>
      xLabels.length <= 1 ? left + plotW / 2 : left + (idx / (xLabels.length - 1)) * plotW;
    const yAt = val => bottom - ((val - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

    ctx.strokeStyle = "#dce5df";
    ctx.fillStyle = "#556961";
    ctx.textAlign = "right";
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const v = yMin + ((yMax - yMin) * i) / ticks;
      const py = yAt(v);
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.fillText(yFmt(v), left - 7, py + 4);
    }

    ctx.textAlign = "center";
    xLabels.forEach((lbl, i) => {
      const px = xAt(i);
      ctx.beginPath();
      ctx.moveTo(px, top);
      ctx.lineTo(px, bottom);
      ctx.strokeStyle = "#edf2ee";
      ctx.stroke();
      ctx.fillStyle = "#556961";
      ctx.fillText(lbl, px, bottom + 18);
    });

    ctx.strokeStyle = "#8b9f94";
    ctx.strokeRect(left, top, plotW, plotH);

    for (const ref of hLines) {
      if (ref.value === null || ref.value === undefined || !Number.isFinite(ref.value)) continue;
      const py = yAt(ref.value);
      ctx.save();
      ctx.strokeStyle = ref.color;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = ref.color;
      ctx.textAlign = "right";
      ctx.fillText(ref.label, right - 4, Math.max(top + 11, py - 4));
      ctx.restore();
    }

    for (const s of series) {
      const pts = s.points
        .map(p => (p.y !== null && p.y !== undefined && Number.isFinite(p.y) ? { x: xAt(p.xi), y: yAt(p.y) } : null))
        .filter(Boolean);
      if (!pts.length) continue;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 2.2;
      if (s.dashed) ctx.setLineDash([5, 3]);
      ctx.beginPath();
      pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      ctx.setLineDash([]);
      for (const p of pts) {
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawStackedCompChart(canvas, budgets, diagMap) {
    const surf = prepCanvas(canvas);
    if (!surf) return;
    const { ctx, w, h } = surf;
    const left = 48;
    const right = w - 20;
    const top = 18;
    const bottom = h - 34;
    const plotW = Math.max(10, right - left);
    const plotH = Math.max(10, bottom - top);

    ctx.strokeStyle = "#dce5df";
    ctx.fillStyle = "#556961";
    ctx.textAlign = "right";
    for (let i = 0; i <= 4; i++) {
      const frac = i / 4;
      const py = bottom - frac * plotH;
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.fillText(Math.round(frac * 100) + "%", left - 7, py + 4);
    }
    ctx.strokeStyle = "#8b9f94";
    ctx.strokeRect(left, top, plotW, plotH);

    const slot = plotW / budgets.length;
    const barW = Math.min(64, slot * 0.56);
    budgets.forEach((k, i) => {
      const cx = left + slot * (i + 0.5);
      const bx = cx - barW / 2;
      const d = diagMap ? diagMap[String(k)] : null;
      ctx.fillStyle = "#556961";
      ctx.textAlign = "center";
      ctx.fillText("K=" + k, cx, bottom + 18);
      if (!d) return;
      const total = Math.max(1, d.budget || k);
      const segs = [
        { count: d.n_target_task_demo || 0, color: "#17694d" },
        { count: d.n_other_task_demo || 0, color: "#317ba7" },
        { count: d.n_autonomous || 0, color: "#de7e26" },
      ];
      let yCursor = bottom;
      for (const seg of segs) {
        const sh = (seg.count / total) * plotH;
        if (sh > 0.5) {
          ctx.fillStyle = seg.color;
          ctx.fillRect(bx, yCursor - sh, barW, sh);
          if (sh >= 16) {
            ctx.fillStyle = "#fff";
            ctx.textAlign = "center";
            ctx.fillText(Math.round((100 * seg.count) / total) + "%", cx, yCursor - sh / 2 + 4);
          }
          yCursor -= sh;
        }
      }
    });
  }

  // ==================== BASE POLICY ROLLOUT (MULTI-TASK) ====================
  const BASE_VARIANTS = [
    { key: "target_only_5", label: "Target-Only (5)", color: "#8c9ea7", dashed: true },
    { key: "demos_only", label: "Target Demos (75)", color: "#317ba7" },
    { key: "demos_plus_auto", label: "Target Mixed (75+80)", color: "#de7e26" },
    { key: "cotrain_demos_only", label: "Co-Train Clean (MT50)", color: "#17694d" },
    { key: "cotrain_demos_plus_auto", label: "Co-Train Mixed (MT50)", color: "#b5482e", dashed: true },
  ];

  function filteredBaseBaskets() {
    if (!overview) return [];
    const cohort = $("mt-base-cohort").value;
    const grp = $("mt-base-group").value;
    const sz = $("mt-base-size").value;
    return overview.baskets.filter(
      b =>
        matchesCohort(b.key, cohort) &&
        (grp === "all" || b.group === grp) &&
        (sz === "all" || b.size === sz)
    );
  }

  function filteredMixBaskets() {
    if (!overview) return [];
    const cohort = $("mt-mix-cohort").value;
    return overview.baskets.filter(b => matchesCohort(b.key, cohort));
  }

  function renderBaseSection() {
    if (!overview) return;
    $("mt-base-subtitle").textContent =
      `ActionDiT 2×2 Baselines (75 demos/task) & Scarce 5-Demo Base · ${overview.baskets.length} MetaWorld Baskets · 50 rollouts/task`;
    const rule = $("mt-base-rule").value;
    $("mt-base-stage-label").hidden = rule !== "stage";
    const stage = Number($("mt-base-stage").value);

    const baskets = filteredBaseBaskets();
    const baseData = overview.base_rollouts;
    const status = $("mt-base-status");
    if (!overview.sources.verify_2x2.available) {
      status.hidden = false;
      status.textContent =
        "ActionDiT 2×2 baseline summary.json was not found locally. Check --exp-dir or click Sync server.";
    } else {
      status.hidden = true;
    }

    const basketEntries = [
      ...baskets.map(b => [b.key, `${b.label} · ${b.tasks.length} tasks (${b.groupLabel})`]),
      ["__all__", `All ${baskets.length} matching baskets (expand all)`],
    ];
    if (!baskets.some(b => b.key === focusedBaseBasket) && baskets.length) {
      focusedBaseBasket = baskets[0].key;
    }
    const prevSel = $("mt-base-basket").value;
    const keepSel = prevSel === "__all__" ? "__all__" : focusedBaseBasket;
    setOptions("mt-base-basket", basketEntries, keepSel);

    const meanOf = vkey => {
      const vals = baskets
        .map(b => pickCheckpoint(baseData[b.key]?.[vkey], rule, stage)?.mean_success_rate)
        .filter(v => Number.isFinite(v));
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    };
    const mTgt5 = meanOf("target_only_5");
    const mDemos = meanOf("demos_only");
    const mMix = meanOf("demos_plus_auto");
    const mCoClean = meanOf("cotrain_demos_only");
    const mCoMix = meanOf("cotrain_demos_plus_auto");

    const kpis = [
      {
        label: "Target Demos Only (75/task)",
        val: fmtPct(mDemos),
        sub: `${baskets.length} basket mean · clean target baseline`,
      },
      {
        label: "MT50 Clean Co-Train (75/task)",
        val: fmtPct(mCoClean),
        sub:
          mCoClean !== null && mDemos !== null
            ? `Co-train gain ${fmtDelta(mCoClean - mDemos).text} pts vs target demos`
            : "All 50 tasks clean demos",
      },
      {
        label: "Mixed-Quality Drop (target / MT50)",
        val: mMix !== null && mDemos !== null ? `${fmtDelta(mMix - mDemos).text} pts` : "—",
        sub:
          mCoMix !== null
            ? `Target mixed ${fmtPct(mMix)} · MT50 mixed ${fmtPct(mCoMix)}`
            : "Headroom for DataMIL curation",
      },
      {
        label: "Scarce Target-Only (5 demos/task)",
        val: fmtPct(mTgt5),
        sub: overview.sources.datamil_v2.available || overview.sources.datamil_v1.available
          ? "Starting anchor base for DataMIL"
          : "Sync server to load target_only_5",
      },
    ];
    $("mt-base-kpis").replaceChildren(
      ...kpis.map(k => {
        const card = el("div", "mt-kpi");
        card.append(el("span", "", k.label), el("strong", "", k.val), el("small", "", k.sub));
        return card;
      })
    );

    const tbody = $("mt-base-matrix-rows");
    const rowNodes = [];
    for (const b of baskets) {
      const tr = document.createElement("tr");
      tr.className = "clickable" + (b.key === focusedBaseBasket ? " active-row" : "");
      tr.onclick = () => {
        focusedBaseBasket = b.key;
        if ($("mt-base-basket").value !== "__all__") $("mt-base-basket").value = b.key;
        renderBaseSection();
      };

      const nameTd = document.createElement("th");
      nameTd.scope = "row";
      nameTd.append(el("span", "mt-task-name", b.key), el("span", "mt-task-note", b.family));
      tr.append(nameTd);

      const metaTd = document.createElement("td");
      metaTd.append(
        el("span", "mt-pill " + b.group, b.groupLabel),
        document.createTextNode(" "),
        el("span", "mt-pill", b.sizeLabel)
      );
      if (!PRIMARY_6.has(b.key)) {
        metaTd.append(document.createTextNode(" "), el("span", "mt-pill new10", "New 10"));
      }
      tr.append(metaTd);

      const cTgt5 = pickCheckpoint(baseData[b.key]?.target_only_5, rule, stage);
      const cDemos = pickCheckpoint(baseData[b.key]?.demos_only, rule, stage);
      const cMix = pickCheckpoint(baseData[b.key]?.demos_plus_auto, rule, stage);
      const cCoClean = pickCheckpoint(baseData[b.key]?.cotrain_demos_only, rule, stage);
      const cCoMix = pickCheckpoint(baseData[b.key]?.cotrain_demos_plus_auto, rule, stage);

      const bestVal = Math.max(
        ...[cTgt5, cDemos, cMix, cCoClean, cCoMix].map(c => (c ? c.mean_success_rate : -1))
      );

      tr.append(
        makeSrCell(cTgt5, { highlight: cTgt5 && cTgt5.mean_success_rate === bestVal }),
        makeSrCell(cDemos, { highlight: cDemos && cDemos.mean_success_rate === bestVal }),
        makeSrCell(cMix, { highlight: cMix && cMix.mean_success_rate === bestVal }),
        makeSrCell(cCoClean, { highlight: cCoClean && cCoClean.mean_success_rate === bestVal }),
        makeSrCell(cCoMix, { highlight: cCoMix && cCoMix.mean_success_rate === bestVal }),
        makeDeltaCell(cMix && cDemos ? cMix.mean_success_rate - cDemos.mean_success_rate : null)
      );
      rowNodes.push(tr);
    }

    if (baskets.length > 1) {
      const trMean = el("tr", "summary-row");
      const th = document.createElement("th");
      th.scope = "row";
      th.textContent = `Mean (${baskets.length} baskets)`;
      trMean.append(th, el("td", "", "Macro average"));
      for (const mVal of [mTgt5, mDemos, mMix, mCoClean, mCoMix]) {
        trMean.append(
          makeSrCell(mVal !== null ? { mean_success_rate: mVal } : null, { showSub: false })
        );
      }
      trMean.append(makeDeltaCell(mMix !== null && mDemos !== null ? mMix - mDemos : null));
      rowNodes.push(trMean);
    }
    tbody.replaceChildren(...rowNodes);

    renderBaseCurves(focusedBaseBasket);

    const targetBaskets =
      $("mt-base-basket").value === "__all__"
        ? baskets
        : baskets.filter(b => b.key === $("mt-base-basket").value);
    renderBasePerTask(targetBaskets, rule, stage);
  }

  function renderBaseCurves(bkey) {
    const basket = overview.baskets.find(b => b.key === bkey);
    const wrap = $("mt-base-curves-wrap");
    if (!basket) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    const bData = overview.base_rollouts[bkey] || {};
    $("mt-base-sr-curve-title").textContent = `Checkpoint Rollout SR · ${basket.key}`;
    $("mt-base-val-curve-title").textContent = `Held-Out Validation MSE · ${basket.key}`;
    $("mt-base-sr-curve-meta").textContent = `${basket.groupLabel} · ${basket.tasks.length} tasks (${basket.family})`;

    const allSteps = Array.from(
      new Set(BASE_VARIANTS.flatMap(v => bData[v.key]?.steps || []))
    ).sort((a, b) => a - b);

    if (!allSteps.length) return;
    const xLabels = allSteps.map(fmtStep);
    const stepIdx = new Map(allSteps.map((s, i) => [s, i]));

    const srSeries = [];
    const valSeries = [];
    let valMin = Infinity;
    let valMax = -Infinity;

    for (const v of BASE_VARIANTS) {
      const sum = bData[v.key];
      if (!sum) continue;
      const srPts = [];
      const valPts = [];
      for (const s of sum.steps) {
        const ck = sum.checkpoints[String(s)];
        const xi = stepIdx.get(s);
        if (ck) {
          srPts.push({ xi, y: ck.mean_success_rate });
          if (ck.mean_validation_loss !== null && Number.isFinite(ck.mean_validation_loss)) {
            valPts.push({ xi, y: ck.mean_validation_loss });
            valMin = Math.min(valMin, ck.mean_validation_loss);
            valMax = Math.max(valMax, ck.mean_validation_loss);
          }
        }
      }
      srSeries.push({ color: v.color, dashed: v.dashed, points: srPts });
      valSeries.push({ color: v.color, dashed: v.dashed, points: valPts });
    }

    drawLineChart($("mt-base-sr-canvas"), {
      series: srSeries,
      xLabels,
      yMin: 0,
      yMax: 1,
      yFmt: v => Math.round(v * 100) + "%",
    });

    const vLo = Number.isFinite(valMin) ? Math.max(0, Math.floor((valMin - 0.01) * 20) / 20) : 0;
    const vHi = Number.isFinite(valMax) ? Math.ceil((valMax + 0.01) * 20) / 20 : 0.3;
    drawLineChart($("mt-base-val-canvas"), {
      series: valSeries,
      xLabels,
      yMin: vLo,
      yMax: Math.max(vLo + 0.05, vHi),
      yFmt: v => v.toFixed(2),
    });

    $("mt-base-curve-legend").replaceChildren(
      ...BASE_VARIANTS.map(v => {
        const item = el("span", "coverage-key", v.label);
        const sw = el("i");
        sw.style.background = v.color;
        item.prepend(sw);
        return item;
      })
    );
    $("mt-base-curve-note").textContent =
      "Target-only runs evaluate at 8k/16k/32k (2k/4k/8k for target_only_5); co-train runs evaluate at 16k/32k/64k (50% target batch fraction matches target-sample budget).";
  }

  function renderBasePerTask(baskets, rule, stage) {
    const container = $("mt-base-pertask-container");
    const cards = baskets.map(b => {
      const bData = overview.base_rollouts[b.key] || {};
      const ck = {
        target_only_5: pickCheckpoint(bData.target_only_5, rule, stage),
        demos_only: pickCheckpoint(bData.demos_only, rule, stage),
        demos_plus_auto: pickCheckpoint(bData.demos_plus_auto, rule, stage),
        cotrain_demos_only: pickCheckpoint(bData.cotrain_demos_only, rule, stage),
        cotrain_demos_plus_auto: pickCheckpoint(bData.cotrain_demos_plus_auto, rule, stage),
      };

      const section = el("section", "panel mix-overview mt-table-panel mt-pertask-card");
      const head = el("div", "pane-head");
      const jump = el("button", "mt-inline-action", "Inspect Stage-1 influence →");
      jump.type = "button";
      jump.onclick = () => window.demoScopeNav?.openMultiTaskInspector(b.key);
      head.append(
        el("h2", "", `Per-Task Success Rates · ${b.key} (${b.tasks.length} ${b.groupLabel} tasks — ${b.family})`),
        jump
      );
      section.append(head);

      const wrap = el("div", "mix-comparison-table");
      const table = el("table", "mt-data-table");
      const thead = document.createElement("thead");
      const htr = document.createElement("tr");
      const cols = [
        "Task",
        `Target-Only 5 ${ck.target_only_5 ? "(@" + fmtStep(ck.target_only_5.step) + ")" : ""}`,
        `Target Demos 75 ${ck.demos_only ? "(@" + fmtStep(ck.demos_only.step) + ")" : ""}`,
        `Target Mixed ${ck.demos_plus_auto ? "(@" + fmtStep(ck.demos_plus_auto.step) + ")" : ""}`,
        `Co-Train Clean ${ck.cotrain_demos_only ? "(@" + fmtStep(ck.cotrain_demos_only.step) + ")" : ""}`,
        `Co-Train Mixed ${ck.cotrain_demos_plus_auto ? "(@" + fmtStep(ck.cotrain_demos_plus_auto.step) + ")" : ""}`,
        "Quality Gap",
        "Co-Train Δ",
      ];
      cols.forEach(c => {
        const th = el("th", "", c);
        th.scope = "col";
        htr.append(th);
      });
      thead.append(htr);

      const tbody = document.createElement("tbody");
      for (const task of b.tasks) {
        const tr = document.createElement("tr");
        const th = el("th", "mt-task-name", task);
        th.scope = "row";
        tr.append(th);

        const s5 = ck.target_only_5?.per_task_success_rate?.[task];
        const sD = ck.demos_only?.per_task_success_rate?.[task];
        const sM = ck.demos_plus_auto?.per_task_success_rate?.[task];
        const sCD = ck.cotrain_demos_only?.per_task_success_rate?.[task];
        const sCM = ck.cotrain_demos_plus_auto?.per_task_success_rate?.[task];
        const best = Math.max(...[s5, sD, sM, sCD, sCM].map(x => (Number.isFinite(x) ? x : -1)));

        tr.append(
          makeTaskSrCell(s5, { highlight: Number.isFinite(s5) && s5 === best }),
          makeTaskSrCell(sD, { highlight: Number.isFinite(sD) && sD === best }),
          makeTaskSrCell(sM, { highlight: Number.isFinite(sM) && sM === best }),
          makeTaskSrCell(sCD, { highlight: Number.isFinite(sCD) && sCD === best }),
          makeTaskSrCell(sCM, { highlight: Number.isFinite(sCM) && sCM === best }),
          makeDeltaCell(Number.isFinite(sM) && Number.isFinite(sD) ? sM - sD : null),
          makeDeltaCell(Number.isFinite(sCD) && Number.isFinite(sD) ? sCD - sD : null)
        );
        tbody.append(tr);
      }

      const trMean = el("tr", "summary-row");
      const thM = el("th", "", "Basket Mean");
      thM.scope = "row";
      trMean.append(thM);
      for (const key of ["target_only_5", "demos_only", "demos_plus_auto", "cotrain_demos_only", "cotrain_demos_plus_auto"]) {
        trMean.append(makeSrCell(ck[key], { showSub: false }));
      }
      trMean.append(
        makeDeltaCell(
          ck.demos_plus_auto && ck.demos_only
            ? ck.demos_plus_auto.mean_success_rate - ck.demos_only.mean_success_rate
            : null
        ),
        makeDeltaCell(
          ck.cotrain_demos_only && ck.demos_only
            ? ck.cotrain_demos_only.mean_success_rate - ck.demos_only.mean_success_rate
            : null
        )
      );
      tbody.append(trMean);

      table.append(thead, tbody);
      wrap.append(table);
      section.append(wrap);
      return section;
    });
    container.replaceChildren(...cards);
  }

  // ==================== MIX POLICY ROLLOUT (MULTI-TASK) ====================
  function renderMixSection() {
    if (!overview) return;
    const bSel = $("mt-mix-basket").value;
    const kSel = $("mt-mix-budget").value;
    const verSel = $("mt-mix-version").value;
    const rule = $("mt-mix-rule").value;

    const status = $("mt-mix-status");
    const missing = [];
    if (!overview.sources.datamil_v1.available) missing.push("datamil_baseline_v1");
    if (!overview.sources.datamil_v2.available) missing.push("datamil_v2");
    if (missing.length) {
      status.hidden = false;
      status.textContent =
        `Missing ${missing.join(" & ")} report.json locally. ` +
        (overview.server
          ? `Click "Sync server" to fetch from ${overview.server}.`
          : "Restart without --offline (with --server clear-majores) to sync.");
    } else {
      status.hidden = true;
    }

    if (bSel === "__all__") {
      renderMixAllBaskets(kSel, verSel, rule);
    } else {
      renderMixSingleBasket(bSel, kSel, verSel, rule);
    }
  }

  function diagSummaryText(diag) {
    if (!diag) return "—";
    return `Demo ${diag.n_demo}/${diag.budget} (${(100 * diag.demo_fraction).toFixed(1)}%) · Tgt ${diag.n_target_task_demo} · Other ${diag.n_other_task_demo} · Auto ${diag.n_autonomous}`;
  }

  function renderMixAllBaskets(kSel, verSel, rule) {
    const kActive = kSel === "all" ? "825" : kSel;
    const showV1 = verSel === "both" || verSel === "v1";
    const showV2 = verSel === "both" || verSel === "v2";
    const singleVer = showV1 !== showV2;
    const budgets = overview.budgets;
    const baskets = filteredMixBaskets();
    const nBaskets = baskets.length;
    const cohortLabel =
      $("mt-mix-cohort").value === "remaining10"
        ? `Newly Run ${nBaskets} Baskets (incl. MT10)`
        : $("mt-mix-cohort").value === "primary6"
          ? `Primary ${nBaskets} Baskets`
          : `All ${nBaskets} Baskets`;

    $("mt-mix-overview-title").textContent =
      kSel === "all"
        ? `${cohortLabel} · Co-Training Summary (Best DataMIL K* vs. Controls)`
        : `${cohortLabel} · Co-Training Summary (Top-${kActive} DataMIL vs. Controls)`;
    $("mt-mix-overview-meta").textContent = "Click any basket row to inspect per-task breakdown";
    $("mt-mix-overview-note").textContent =
      `Compares scarce target-only base (5 demos/task), unfiltered all-data co-train (all 50 tasks · 75 demos + 80 auto), random 825 co-train, and DataMIL curated Top-K co-training across ${nBaskets} baskets. DataMIL v2 covers all 16 baskets (Primary 6 + Newly run 10 including MT10); v1 ran on the primary 6 baskets.`;

    const cols = ["Basket", "Target-Only (5)", "All-Data Mixed (50t)"];
    if (showV1) cols.push("Random 825 (v1)");
    if (showV2) cols.push("Random 825 (v2)");
    if (showV1) cols.push(kSel === "all" ? "Best DataMIL v1" : `DataMIL K=${kActive} (v1)`);
    if (showV2) cols.push(kSel === "all" ? "Best DataMIL v2" : `DataMIL K=${kActive} (v2)`);
    if (showV1 && showV2) cols.push("Δ v2 − v1");
    if (singleVer) cols.push("Δ vs Target-5", "Δ vs Random-825");
    cols.push("All-Data Clean Oracle");

    const htr = document.createElement("tr");
    cols.forEach(c => {
      const th = el("th", "", c);
      th.scope = "col";
      htr.append(th);
    });
    $("mt-mix-overview-head").replaceChildren(htr);

    const bestK = (suite, ruleArg) => {
      let best = null;
      let bestKey = null;
      for (const k of budgets) {
        const c = pickCheckpoint(suite?.budgets?.[String(k)], ruleArg);
        if (c && (!best || c.mean_success_rate > best.mean_success_rate)) {
          best = c;
          bestKey = k;
        }
      }
      return best ? { ...best, chosenK: bestKey } : null;
    };

    const pickDM = (suite, ruleArg) =>
      kSel === "all" ? bestK(suite, ruleArg) : pickCheckpoint(suite?.budgets?.[kActive], ruleArg);

    const accum = {
      tgt5: [],
      allMix: [],
      rnd1: [],
      rnd2: [],
      dm1: [],
      dm2: [],
      pairedDelta: [],
      dTgt: [],
      dRnd: [],
      allClean: [],
    };
    const slotExDoor = { tgt5: [], rnd1: [], rnd2: [], dm1: [], dm2: [], pairedDelta: [], dTgt: [], dRnd: [] };

    const rows = [];
    for (const b of baskets) {
      const m = overview.mix_rollouts[b.key];
      const cTgt5 = pickCheckpoint(m.target_only_5, rule);
      const cAllMix = pickCheckpoint(m.all_data_mixed, rule);
      const cAllClean = pickCheckpoint(m.all_data_clean, rule);
      const cRnd1 = pickCheckpoint(m.v1?.random_825, rule);
      const cRnd2 = pickCheckpoint(m.v2?.random_825, rule);
      const cDm1 = pickDM(m.v1, rule);
      const cDm2 = pickDM(m.v2, rule);
      const cActiveDm = showV2 ? cDm2 : cDm1;
      const cActiveRnd = showV2 ? cRnd2 : cRnd1;

      if (cTgt5) accum.tgt5.push(cTgt5.mean_success_rate);
      if (cAllMix) accum.allMix.push(cAllMix.mean_success_rate);
      if (cRnd1) accum.rnd1.push(cRnd1.mean_success_rate);
      if (cRnd2) accum.rnd2.push(cRnd2.mean_success_rate);
      if (cDm1) accum.dm1.push(cDm1.mean_success_rate);
      if (cDm2) accum.dm2.push(cDm2.mean_success_rate);
      if (cDm1 && cDm2) accum.pairedDelta.push(cDm2.mean_success_rate - cDm1.mean_success_rate);
      if (cActiveDm && cTgt5) accum.dTgt.push(cActiveDm.mean_success_rate - cTgt5.mean_success_rate);
      if (cActiveDm && cActiveRnd) accum.dRnd.push(cActiveDm.mean_success_rate - cActiveRnd.mean_success_rate);
      if (cAllClean) accum.allClean.push(cAllClean.mean_success_rate);

      for (const t of b.tasks) {
        if (t === "door-open") continue;
        const vT = cTgt5?.per_task_success_rate?.[t];
        const vR1 = cRnd1?.per_task_success_rate?.[t];
        const vR2 = cRnd2?.per_task_success_rate?.[t];
        const vD1 = cDm1?.per_task_success_rate?.[t];
        const vD2 = cDm2?.per_task_success_rate?.[t];
        const vAD = showV2 ? vD2 : vD1;
        const vAR = showV2 ? vR2 : vR1;
        if (Number.isFinite(vT)) slotExDoor.tgt5.push(vT);
        if (Number.isFinite(vR1)) slotExDoor.rnd1.push(vR1);
        if (Number.isFinite(vR2)) slotExDoor.rnd2.push(vR2);
        if (Number.isFinite(vD1)) slotExDoor.dm1.push(vD1);
        if (Number.isFinite(vD2)) slotExDoor.dm2.push(vD2);
        if (Number.isFinite(vD1) && Number.isFinite(vD2)) slotExDoor.pairedDelta.push(vD2 - vD1);
        if (Number.isFinite(vAD) && Number.isFinite(vT)) slotExDoor.dTgt.push(vAD - vT);
        if (Number.isFinite(vAD) && Number.isFinite(vAR)) slotExDoor.dRnd.push(vAD - vAR);
      }

      const scarceVals = [cTgt5, showV1 ? cRnd1 : null, showV2 ? cRnd2 : null, showV1 ? cDm1 : null, showV2 ? cDm2 : null]
        .filter(Boolean)
        .map(c => c.mean_success_rate);
      const bestScarce = scarceVals.length ? Math.max(...scarceVals) : -1;

      const tr = el("tr", "clickable");
      tr.onclick = () => {
        $("mt-mix-basket").value = b.key;
        renderMixSection();
      };
      const th = document.createElement("th");
      th.scope = "row";
      const note = el("span", "mt-task-note", `${b.groupLabel} · ${b.tasks.length} tasks`);
      th.append(el("span", "mt-task-name", b.key));
      if (!PRIMARY_6.has(b.key)) {
        th.append(document.createTextNode(" "), el("span", "mt-pill new10", "New 10"));
      }
      th.append(note);
      tr.append(th);

      tr.append(
        makeSrCell(cTgt5, { highlight: cTgt5 && cTgt5.mean_success_rate === bestScarce }),
        makeSrCell(cAllMix)
      );
      if (showV1) tr.append(makeSrCell(cRnd1, { highlight: cRnd1 && cRnd1.mean_success_rate === bestScarce }));
      if (showV2) tr.append(makeSrCell(cRnd2, { highlight: cRnd2 && cRnd2.mean_success_rate === bestScarce }));

      const makeDmCell = c => {
        const td = makeSrCell(c, { highlight: c && c.mean_success_rate === bestScarce });
        if (c && c.chosenK) td.append(el("span", "mt-cell-sub", "best K=" + c.chosenK));
        return td;
      };
      if (showV1) tr.append(makeDmCell(cDm1));
      if (showV2) tr.append(makeDmCell(cDm2));
      if (showV1 && showV2) {
        tr.append(makeDeltaCell(cDm1 && cDm2 ? cDm2.mean_success_rate - cDm1.mean_success_rate : null));
      }
      if (singleVer) {
        tr.append(
          makeDeltaCell(cActiveDm && cTgt5 ? cActiveDm.mean_success_rate - cTgt5.mean_success_rate : null),
          makeDeltaCell(cActiveDm && cActiveRnd ? cActiveDm.mean_success_rate - cActiveRnd.mean_success_rate : null)
        );
      }
      tr.append(makeSrCell(cAllClean));
      rows.push(tr);
    }

    const avg = arr => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
    const appendSummaryRow = (label, vals) => {
      const tr = el("tr", "summary-row");
      const th = el("th", "", label);
      th.scope = "row";
      tr.append(th);
      for (const v of vals) {
        if (v && v.isDelta) tr.append(makeDeltaCell(v.val, v.note || ""));
        else tr.append(makeSrCell(v !== null ? { mean_success_rate: v } : null, { showSub: false }));
      }
      rows.push(tr);
    };

    const mVals = [avg(accum.tgt5), avg(accum.allMix)];
    if (showV1) mVals.push(avg(accum.rnd1));
    if (showV2) mVals.push(avg(accum.rnd2));
    if (showV1) mVals.push(avg(accum.dm1));
    if (showV2) mVals.push(avg(accum.dm2));
    if (showV1 && showV2) {
      mVals.push({
        isDelta: true,
        val: avg(accum.pairedDelta),
        note: accum.pairedDelta.length ? `${accum.pairedDelta.length} paired` : "",
      });
    }
    if (singleVer) {
      mVals.push({ isDelta: true, val: avg(accum.dTgt) }, { isDelta: true, val: avg(accum.dRnd) });
    }
    mVals.push(avg(accum.allClean));
    appendSummaryRow(`Mean (${nBaskets} baskets)`, mVals);

    const exVals = [avg(slotExDoor.tgt5), null];
    if (showV1) exVals.push(avg(slotExDoor.rnd1));
    if (showV2) exVals.push(avg(slotExDoor.rnd2));
    if (showV1) exVals.push(avg(slotExDoor.dm1));
    if (showV2) exVals.push(avg(slotExDoor.dm2));
    if (showV1 && showV2) {
      exVals.push({
        isDelta: true,
        val: avg(slotExDoor.pairedDelta),
        note: slotExDoor.pairedDelta.length ? `${slotExDoor.pairedDelta.length} paired` : "",
      });
    }
    if (singleVer) {
      exVals.push({ isDelta: true, val: avg(slotExDoor.dTgt) }, { isDelta: true, val: avg(slotExDoor.dRnd) });
    }
    exVals.push(null);
    appendSummaryRow(`Mean ex door-open (${(showV2 ? slotExDoor.dm2 : slotExDoor.dm1).length || slotExDoor.tgt5.length} slots)`, exVals);

    $("mt-mix-overview-rows").replaceChildren(...rows);

    renderMixCharts("__all__", verSel, rule);

    const noteCard = el("section", "panel mix-overview mt-table-panel mt-pertask-card");
    const head = el("div", "pane-head");
    head.append(
      el("h2", "", "Per-Task Breakdown"),
      el("span", "", "Select a specific basket above (or click a basket row) to inspect every task in that basket")
    );
    noteCard.append(head);
    $("mt-mix-pertask-container").replaceChildren(noteCard);
  }

  function renderMixSingleBasket(bkey, kSel, verSel, rule) {
    const basket = overview.baskets.find(b => b.key === bkey);
    if (!basket) return;
    const m = overview.mix_rollouts[bkey];
    const hasV1 = Boolean(m.v1?.random_825 || Object.values(m.v1?.budgets || {}).some(Boolean));
    const showV1 = (verSel === "both" || verSel === "v1") && hasV1;
    const showV2 = verSel === "both" || verSel === "v2" || !hasV1;
    const budgetsToShow = kSel === "all" ? overview.budgets : [Number(kSel)];

    $("mt-mix-overview-title").textContent =
      `Co-Training Comparison · ${basket.key} (${basket.tasks.length} ${basket.groupLabel} tasks)`;
    $("mt-mix-overview-meta").textContent = basket.family;
    $("mt-mix-overview-note").textContent =
      `5 scarce target demos/task (${5 * basket.tasks.length} total target anchors) compared against full 50-task mixed co-training, uniform random-825 selection, and DataMIL Top-K curated selection.`;

    const cols = [
      "Training data",
      "Source trajs",
      "Target demos",
      "Mean success",
      "Δ vs Target-5",
      "Δ vs Random-825",
      "Source composition",
    ];
    const htr = document.createElement("tr");
    cols.forEach(c => {
      const th = el("th", "", c);
      th.scope = "col";
      htr.append(th);
    });
    $("mt-mix-overview-head").replaceChildren(htr);

    const cTgt5 = pickCheckpoint(m.target_only_5, rule);
    const cAllMix = pickCheckpoint(m.all_data_mixed, rule);
    const cAllClean = pickCheckpoint(m.all_data_clean, rule);
    const cRnd1 = pickCheckpoint(m.v1?.random_825, rule);
    const cRnd2 = pickCheckpoint(m.v2?.random_825, rule);
    const refRnd = (showV2 ? cRnd2 : cRnd1) || cRnd2 || cRnd1;
    const nTgt5 = 5 * basket.tasks.length;
    const nTgt75 = 75 * basket.tasks.length;
    const diagMap = m.v2?.budget_diagnostics || m.v1?.budget_diagnostics || {};

    const items = [
      {
        label: "Target-only base (5 demos/task)",
        source: "0",
        target: `${nTgt5} (5/task)`,
        ckpt: cTgt5,
        comp: "Anchor demos only (no auxiliary data)",
        scarce: true,
      },
      {
        label: "All-data co-train · Mixed (all 50 tasks)",
        source: "~7,750 (50t)",
        target: `${nTgt75} (75/task)`,
        ckpt: cAllMix,
        comp: "All 50 tasks: 75 demos + 80 autonomous/task (~74% auto steps)",
      },
    ];
    if (showV1) {
      items.push({
        label: "Random pick · 825 source (v1: trans-uniform, a=0.25)",
        source: "825",
        target: `${nTgt5} (5/task)`,
        ckpt: cRnd1,
        comp: "Uniform random draw from full 50-task mixed prior pool",
        scarce: true,
      });
    }
    if (showV2) {
      items.push({
        label: "Random pick · 825 source (v2: traj-uniform, a=0.10)",
        source: "825",
        target: `${nTgt5} (5/task)`,
        ckpt: cRnd2,
        comp: "Uniform random draw · trajectory-uniform Stage-2 sampler",
        scarce: true,
      });
    }
    for (const k of budgetsToShow) {
      const d = diagMap[String(k)];
      if (showV1) {
        items.push({
          label: `DataMIL · Top ${k} (v1: trans-uniform, a=0.25)`,
          source: String(k),
          target: `${nTgt5} (5/task)`,
          ckpt: pickCheckpoint(m.v1?.budgets?.[String(k)], rule),
          comp: diagSummaryText(d),
          scarce: true,
        });
      }
      if (showV2) {
        items.push({
          label: `DataMIL · Top ${k} (v2: traj-uniform, a=0.10)`,
          source: String(k),
          target: `${nTgt5} (5/task)`,
          ckpt: pickCheckpoint(m.v2?.budgets?.[String(k)], rule),
          comp: diagSummaryText(d),
          scarce: true,
        });
      }
    }
    items.push({
      label: "All-data co-train · Clean oracle (all 50 tasks)",
      source: "3,750 clean",
      target: `${nTgt75} (75/task)`,
      ckpt: cAllClean,
      comp: "Reference ceiling: clean scripted demos only across all 50 tasks",
      oracle: true,
    });

    const bestScarce = Math.max(
      ...items.filter(it => it.scarce && it.ckpt).map(it => it.ckpt.mean_success_rate),
      -1
    );

    $("mt-mix-overview-rows").replaceChildren(
      ...items.map(it => {
        const tr = el("tr", it.oracle ? "oracle-row" : "");
        const th = el("th", "", it.label);
        th.scope = "row";
        tr.append(
          th,
          el("td", "", it.source),
          el("td", "", it.target),
          makeSrCell(it.ckpt, { highlight: it.scarce && it.ckpt && it.ckpt.mean_success_rate === bestScarce }),
          makeDeltaCell(it.ckpt && cTgt5 ? it.ckpt.mean_success_rate - cTgt5.mean_success_rate : null),
          makeDeltaCell(it.ckpt && refRnd ? it.ckpt.mean_success_rate - refRnd.mean_success_rate : null),
          el("td", "mt-cell-sub", it.comp)
        );
        return tr;
      })
    );

    renderMixCharts(bkey, verSel, rule);
    renderMixPerTask(basket, kSel, verSel, rule);
  }

  function renderMixCharts(bkey, verSel, rule) {
    const budgets = overview.budgets;
    const xLabels = budgets.map(k => "K=" + k);
    const showV1 = verSel === "both" || verSel === "v1";
    const showV2 = verSel === "both" || verSel === "v2";
    const activeBaskets = filteredMixBaskets();
    const nBaskets = activeBaskets.length;

    const avgOrSingle = fn => {
      if (bkey !== "__all__") return fn(overview.mix_rollouts[bkey]);
      const vals = activeBaskets.map(b => fn(overview.mix_rollouts[b.key])).filter(Number.isFinite);
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    };

    const series = [];
    const legend = [];
    if (showV1) {
      const pts1 = budgets.map((k, xi) => ({
        xi,
        y: avgOrSingle(m => pickCheckpoint(m.v1?.budgets?.[String(k)], rule)?.mean_success_rate),
      }));
      if (pts1.some(p => Number.isFinite(p.y))) {
        series.push({ color: "#317ba7", width: 2.3, points: pts1 });
        legend.push([bkey === "__all__" ? "DataMIL v1 (primary 6)" : "DataMIL v1 (trans-uniform)", "#317ba7"]);
      }
    }
    if (showV2) {
      const pts2 = budgets.map((k, xi) => ({
        xi,
        y: avgOrSingle(m => pickCheckpoint(m.v2?.budgets?.[String(k)], rule)?.mean_success_rate),
      }));
      if (pts2.some(p => Number.isFinite(p.y))) {
        series.push({ color: "#17694d", width: 2.6, points: pts2 });
        legend.push([bkey === "__all__" ? `DataMIL v2 (all ${nBaskets})` : "DataMIL v2 (traj-uniform)", "#17694d"]);
      }
    }

    const vTgt5 = avgOrSingle(m => pickCheckpoint(m.target_only_5, rule)?.mean_success_rate);
    const vRnd = avgOrSingle(m =>
      pickCheckpoint((showV2 ? m.v2 : m.v1)?.random_825 || m.v2?.random_825 || m.v1?.random_825, rule)?.mean_success_rate
    );
    const vAllMix = avgOrSingle(m => pickCheckpoint(m.all_data_mixed, rule)?.mean_success_rate);
    const vAllClean = avgOrSingle(m => pickCheckpoint(m.all_data_clean, rule)?.mean_success_rate);

    $("mt-mix-sweep-title").textContent =
      bkey === "__all__"
        ? `${nBaskets}-Basket Mean SR vs. Top-K Budget`
        : `Success Rate vs. Top-K Budget · ${bkey}`;

    drawLineChart($("mt-mix-sweep-canvas"), {
      series,
      xLabels,
      yMin: 0,
      yMax: 1,
      yFmt: v => Math.round(v * 100) + "%",
      hLines: [
        { value: vAllClean, color: "#6b5aaa", label: "All-data clean " + fmtPct(vAllClean) },
        { value: vAllMix, color: "#b5482e", label: "All-data mixed " + fmtPct(vAllMix) },
        { value: vTgt5, color: "#5d6b61", label: "Target-5 " + fmtPct(vTgt5) },
        { value: vRnd, color: "#de7e26", label: "Random-825 " + fmtPct(vRnd) },
      ],
    });

    $("mt-mix-sweep-legend").replaceChildren(
      ...legend.map(([label, color]) => {
        const item = el("span", "coverage-key", label);
        const sw = el("i");
        sw.style.background = color;
        item.prepend(sw);
        return item;
      })
    );

    let diagMap = {};
    if (bkey !== "__all__") {
      const m = overview.mix_rollouts[bkey];
      diagMap = m.v2?.budget_diagnostics || m.v1?.budget_diagnostics || {};
      $("mt-mix-comp-title").textContent = `Selected Top-K Source Composition · ${bkey}`;
    } else {
      $("mt-mix-comp-title").textContent = `Selected Top-K Source Composition · ${nBaskets}-Basket Mean`;
      for (const k of budgets) {
        const list = activeBaskets
          .map(b => (overview.mix_rollouts[b.key].v2?.budget_diagnostics || overview.mix_rollouts[b.key].v1?.budget_diagnostics || {})[String(k)])
          .filter(Boolean);
        if (list.length) {
          diagMap[String(k)] = {
            budget: k,
            n_target_task_demo: list.reduce((s, d) => s + d.n_target_task_demo, 0) / list.length,
            n_other_task_demo: list.reduce((s, d) => s + d.n_other_task_demo, 0) / list.length,
            n_autonomous: list.reduce((s, d) => s + d.n_autonomous, 0) / list.length,
          };
        }
      }
    }
    drawStackedCompChart($("mt-mix-comp-canvas"), budgets, diagMap);
  }

  function renderMixPerTask(basket, kSel, verSel, rule) {
    const m = overview.mix_rollouts[basket.key];
    const hasV1 = Boolean(m.v1?.random_825 || Object.values(m.v1?.budgets || {}).some(Boolean));
    const showV1 = (verSel === "both" || verSel === "v1") && hasV1;
    const showV2 = verSel === "both" || verSel === "v2" || !hasV1;

    const columns = [
      { label: "Target-Only 5", ck: pickCheckpoint(m.target_only_5, rule), scarce: true },
      { label: "All-Data Mixed", ck: pickCheckpoint(m.all_data_mixed, rule), scarce: false },
    ];
    if (showV1) columns.push({ label: "Random 825 (v1)", ck: pickCheckpoint(m.v1?.random_825, rule), scarce: true });
    if (showV2) columns.push({ label: "Random 825 (v2)", ck: pickCheckpoint(m.v2?.random_825, rule), scarce: true });

    if (kSel === "all") {
      const suite = showV2 ? m.v2 : m.v1;
      const tag = showV2 ? "v2" : "v1";
      for (const k of overview.budgets) {
        columns.push({
          label: `DataMIL K=${k} (${tag})`,
          ck: pickCheckpoint(suite?.budgets?.[String(k)], rule),
          scarce: true,
        });
      }
    } else {
      if (showV1) {
        columns.push({
          label: `DataMIL K=${kSel} (v1)`,
          ck: pickCheckpoint(m.v1?.budgets?.[kSel], rule),
          scarce: true,
        });
      }
      if (showV2) {
        columns.push({
          label: `DataMIL K=${kSel} (v2)`,
          ck: pickCheckpoint(m.v2?.budgets?.[kSel], rule),
          scarce: true,
        });
      }
    }
    columns.push({ label: "All-Data Clean", ck: pickCheckpoint(m.all_data_clean, rule), scarce: false });

    const section = el("section", "panel mix-overview mt-table-panel mt-pertask-card");
    const head = el("div", "pane-head");
    const jump = el("button", "mt-inline-action", "Inspect Stage-1 influence →");
    jump.type = "button";
    jump.onclick = () => window.demoScopeNav?.openMultiTaskInspector(basket.key);
    head.append(
      el("h2", "", `Per-Task Success Rates · ${basket.key} (${basket.tasks.length} tasks)`),
      jump
    );
    section.append(head);

    const wrap = el("div", "mix-comparison-table");
    const table = el("table", "mt-data-table");
    const thead = document.createElement("thead");
    const htr = document.createElement("tr");
    const th0 = el("th", "", "Task");
    th0.scope = "col";
    htr.append(th0);
    for (const c of columns) {
      const th = el("th", "", c.label + (c.ck ? " (@" + fmtStep(c.ck.step) + ")" : ""));
      th.scope = "col";
      htr.append(th);
    }
    thead.append(htr);

    const tbody = document.createElement("tbody");
    for (const task of basket.tasks) {
      const tr = document.createElement("tr");
      const th = el("th", "mt-task-name", task);
      th.scope = "row";
      tr.append(th);

      const vals = columns.map(c => c.ck?.per_task_success_rate?.[task]);
      const bestScarce = Math.max(
        ...columns.map((c, i) => (c.scarce && Number.isFinite(vals[i]) ? vals[i] : -1))
      );
      columns.forEach((c, i) => {
        tr.append(makeTaskSrCell(vals[i], { highlight: c.scarce && Number.isFinite(vals[i]) && vals[i] === bestScarce }));
      });
      tbody.append(tr);
    }

    const trMean = el("tr", "summary-row");
    const thMean = el("th", "", "Basket Mean");
    thMean.scope = "row";
    trMean.append(thMean);
    const bestMean = Math.max(
      ...columns.map(c => (c.scarce && c.ck ? c.ck.mean_success_rate : -1))
    );
    for (const c of columns) {
      trMean.append(
        makeSrCell(c.ck, {
          showSub: false,
          highlight: c.scarce && c.ck && c.ck.mean_success_rate === bestMean,
        })
      );
    }
    tbody.append(trMean);

    if (basket.tasks.includes("door-open") && basket.tasks.length > 1) {
      const trEx = el("tr", "summary-row");
      const thEx = el("th", "", "Mean (ex door-open)");
      thEx.scope = "row";
      trEx.append(thEx);
      const otherTasks = basket.tasks.filter(t => t !== "door-open");
      for (const c of columns) {
        const vals = otherTasks.map(t => c.ck?.per_task_success_rate?.[t]).filter(Number.isFinite);
        const avgVal = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
        trEx.append(makeSrCell(avgVal !== null ? { mean_success_rate: avgVal } : null, { showSub: false }));
      }
      tbody.append(trEx);
    }

    table.append(thead, tbody);
    wrap.append(table);
    section.append(wrap);
    $("mt-mix-pertask-container").replaceChildren(section);
  }

  // ==================== INFLUENCE FUNCTION INSPECTOR (MULTI-TASK) ====================
  function showErr(msg) {
    $("mt-error").textContent = msg || "";
    $("mt-error").hidden = !msg;
  }

  async function ensureInfluenceLoaded(forceRefresh = false) {
    if (!overview) return;
    const bkey = $("mt-inf-basket").value || overview.baskets[0].key;
    if (!forceRefresh && influenceCache.has(bkey)) {
      infData = influenceCache.get(bkey);
      populateInfluenceSelectors();
      return;
    }
    $("mt-context").textContent = `Loading DataMIL Stage-1 ranking for ${bkey}…`;
    showErr("");
    try {
      const url = forceRefresh ? `/api/multitask/influence/${bkey}/refresh` : `/api/multitask/influence/${bkey}`;
      const res = await fetch(url);
      if (!res.ok) throw Error(`Could not load influence ranking for ${bkey}.`);
      const data = await res.json();
      influenceCache.set(bkey, data);
      infData = data;
      populateInfluenceSelectors();
    } catch (ex) {
      showErr(ex.message);
      $("mt-context").textContent = "Influence ranking unavailable";
    }
  }

  function populateInfluenceSelectors() {
    if (!infData || !infData.available) {
      showErr(infData?.error || "Stage-1 ranking data is unavailable for this basket.");
      $("mt-context").textContent = "Influence ranking unavailable";
      $("mt-rows").replaceChildren();
      $("mt-count").textContent = "0";
      return;
    }
    showErr("");
    const basket = overview.baskets.find(b => b.key === infData.basket);
    const proxyEntries = [
      ["overall", `Overall (all ${infData.target_tasks.length} proxy tasks)`],
      ...infData.target_tasks.map(t => [
        t,
        infData.per_proxy_task[t] ? `Proxy: ${t}` : `Proxy: ${t} (not scored yet)`,
      ]),
    ];
    setOptions("mt-inf-proxy", proxyEntries, $("mt-inf-proxy").value || "overall");

    const budgetEntries = [
      ...infData.budgets.map(k => [String(k), `Top ${k}`]),
      [String(infData.n_candidates), `All ${infData.n_candidates.toLocaleString()} candidates`],
    ];
    setOptions("mt-inf-budget", budgetEntries, $("mt-inf-budget").value || "825");

    applyInfluenceView(basket);
  }

  function applyInfluenceView(basket) {
    if (!infData || !infData.available) return;
    basket = basket || overview.baskets.find(b => b.key === infData.basket);
    const proxyChoice = $("mt-inf-proxy").value || "overall";
    const notice = $("mt-inf-notice");

    let activeRanking = infData.overall;
    let proxyLabel = `Overall (${infData.target_tasks.length} proxy tasks)`;

    if (proxyChoice !== "overall") {
      if (infData.per_proxy_task[proxyChoice]) {
        activeRanking = infData.per_proxy_task[proxyChoice];
        proxyLabel = `Proxy task: ${proxyChoice}`;
        notice.hidden = true;
      } else {
        notice.hidden = false;
        notice.className = "mt-notice";
        notice.replaceChildren(
          document.createTextNode(
            `Per-proxy-task attribution for "${proxyChoice}" was not saved in this basket's Stage-1 run (which summed all ${infData.target_tasks.length} proxy tasks into one overall score). ` +
              `Showing the Overall basket ranking below. To compute exact per-proxy-task scores for ${infData.basket}, run:`
          ),
          document.createElement("br"),
          el("code", "", infData.per_proxy_command)
        );
      }
    } else {
      notice.hidden = true;
    }

    $("mt-context").textContent =
      `${basket.label} (${basket.groupLabel} · ${basket.tasks.length} tasks) / DataMIL ${infData.rounds} rounds / ${proxyLabel}`;

    const cands = infData.candidates;
    const scores = activeRanking.scores;
    infRowsAll = activeRanking.ranked_ids.map((candId, rankIdx) => {
      const [task, quality, isTarget, file] = cands[candId];
      return {
        id: candId,
        rank: rankIdx + 1,
        score: scores[candId],
        task,
        quality,
        isTarget,
        file,
        proxyLabel,
      };
    });

    const budgetN = Number($("mt-inf-budget").value) || 825;
    const scope = $("mt-inf-scope").value;
    const scoped = sliceScopedRows(budgetN, scope);

    const tasks = [...new Set(scoped.map(r => r.task))].sort();
    setOptions("mt-taskFilter", [["", `All source tasks (${tasks.length})`], ...tasks.map(t => [t, t])], $("mt-taskFilter").value);
    const labels = [...new Set(scoped.map(r => r.quality))].sort();
    setOptions("mt-quality", [["", "All labels"], ...labels.map(s => [s, s])], $("mt-quality").value);

    activeBin = null;
    buildBins(scoped);
    renderInfluenceList(activeRow?.id);
  }

  function sliceScopedRows(budgetN, scope) {
    let list = infRowsAll.slice(0, budgetN);
    if (scope === "target") list = list.filter(r => r.isTarget);
    else if (scope === "other") list = list.filter(r => !r.isTarget);
    return list;
  }

  function currentScopedRows() {
    return sliceScopedRows(Number($("mt-inf-budget").value) || 825, $("mt-inf-scope").value);
  }

  function buildBins(rows) {
    if (!rows.length) {
      infBins = [];
      $("mt-bars").replaceChildren();
      $("mt-minScore").textContent = "—";
      $("mt-maxScore").textContent = "—";
      $("mt-histMetric").textContent = "";
      return;
    }
    const scores = rows.map(r => r.score);
    const min = Math.min(...scores);
    const max = Math.max(...scores);
    const magnitudes = scores.filter(s => s !== 0).map(Math.abs).sort((a, b) => a - b);
    const scale = magnitudes[Math.floor(magnitudes.length * 0.1)] || 1;
    const signedLog = $("mt-influence-scale").value === "signed-log";
    const transform = x => (signedLog ? Math.sign(x) * Math.log1p(Math.abs(x) / scale) : x);
    const inverse = y => (signedLog ? Math.sign(y) * scale * Math.expm1(Math.abs(y)) : y);
    const left = transform(min);
    const right = transform(max);
    const count = min === max ? 1 : 32;
    const edges = Array.from({ length: count }, (_, i) => inverse(left + ((right - left) * i) / count));
    edges[0] = min;
    const bars = $("mt-bars");
    bars.classList.toggle("crosses-zero", left < 0 && right > 0);
    if (left < 0 && right > 0) {
      bars.style.setProperty("--zero-at", (100 * -left) / (right - left) + "%");
    }
    edges.push(max);
    infBins = edges.slice(0, -1).map((start, i) => ({
      start,
      end: edges[i + 1],
      last: i === count - 1,
      items: [],
    }));
    $("mt-minScore").textContent = axisNumber(min);
    $("mt-maxScore").textContent = axisNumber(max);
    $("mt-histMetric").textContent = signedLog ? "Signed log" : "Original numbers";
    $("mt-histMetric").title = signedLog
      ? "Metagradient · signed log scale, crossover at " + axisNumber(scale)
      : "Metagradient · original numbers (linear)";
  }

  function binLabel(bin) {
    if (bin.start === bin.end) return "Score = " + axisNumber(bin.start);
    const upper = bin.last ? " ≤ " : " < ";
    return axisNumber(bin.start) + " ≤ score" + upper + axisNumber(bin.end);
  }

  function pickBin(index) {
    activeBin = index === activeBin ? null : index;
    renderInfluenceList(activeRow?.id);
    const focusIndex = index ?? infBins.findIndex(b => b.items.length);
    $("mt-bars").children[focusIndex]?.focus({ preventScroll: true });
  }

  function drawBars(items) {
    if (!infBins.length) return;
    for (const bin of infBins) bin.items = [];
    for (const item of items) {
      const bin = infBins.find(b => item.score < b.end || b.last);
      if (bin) bin.items.push(item);
    }
    const peak = Math.max(1, ...infBins.map(b => b.items.length));
    const status =
      activeBin === null ? "Choose a bar to inspect its demos." : binLabel(infBins[activeBin]);
    const buttons = infBins.map((bin, index) => {
      const n = bin.items.length;
      const button = el("button", "hist-bar");
      button.type = "button";
      button.disabled = n === 0 && index !== activeBin;
      button.setAttribute("aria-pressed", String(index === activeBin));
      button.title = binLabel(bin) + " · " + n + (n === 1 ? " demo" : " demos");
      button.setAttribute("aria-label", button.title);
      button.onpointerenter = button.onfocus = () => {
        $("mt-binStatus").textContent = button.title;
      };
      button.onpointerleave = button.onblur = () => {
        $("mt-binStatus").textContent = status;
      };
      const fill = el("span", "bar-fill");
      fill.style.height = (n / peak) * 90 + "%";
      if (n) fill.style.minHeight = "2px";
      button.append(fill);
      button.onclick = () => pickBin(index);
      return button;
    });
    $("mt-bars").replaceChildren(...buttons);
    $("mt-clearBin").hidden = activeBin === null;
    $("mt-binStatus").textContent = status;
  }

  function renderTaskStrip(items) {
    const counts = new Map();
    for (const r of items) {
      const entry = counts.get(r.task) || { task: r.task, demo: 0, auto: 0, isTarget: r.isTarget };
      if (r.quality === "demonstration") entry.demo++;
      else entry.auto++;
      counts.set(r.task, entry);
    }
    const sorted = [...counts.values()]
      .sort((a, b) => b.demo + b.auto - (a.demo + a.auto))
      .slice(0, 12);
    const total = Math.max(1, items.length);
    const selectedTask = $("mt-taskFilter").value;
    const totalDemos = items.filter(r => r.quality === "demonstration").length;
    const totalTgt = items.filter(r => r.isTarget).length;
    $("mt-inf-task-strip-meta").textContent =
      `${totalDemos}/${items.length} demo (${((100 * totalDemos) / total).toFixed(1)}%) · ${totalTgt} in target basket · click a task to filter`;

    $("mt-inf-task-bars").replaceChildren(
      ...sorted.map(entry => {
        const n = entry.demo + entry.auto;
        const btn = el("button", "mt-task-chip");
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(selectedTask === entry.task));
        btn.onclick = () => {
          $("mt-taskFilter").value = selectedTask === entry.task ? "" : entry.task;
          activeBin = null;
          buildBins(currentScopedRows());
          renderInfluenceList(activeRow?.id);
        };
        const hd = el("div", "mt-task-chip-head");
        hd.append(
          el("strong", entry.isTarget ? "is-target" : "", entry.task),
          el("span", "", `${n} (${((100 * n) / total).toFixed(1)}%)`)
        );
        const bar = el("div", "mt-task-chip-bar");
        const sD = el("div", "seg-demo");
        sD.style.width = ((100 * entry.demo) / n).toFixed(1) + "%";
        const sA = el("div", "seg-auto");
        sA.style.width = ((100 * entry.auto) / n).toFixed(1) + "%";
        bar.append(sD, sA);
        btn.append(
          hd,
          bar,
          el(
            "div",
            "mt-task-chip-sub",
            `${entry.demo} demo · ${entry.auto} auto` + (entry.isTarget ? " · target task" : "")
          )
        );
        return btn;
      })
    );
  }

  function renderInfluenceList(preferredId) {
    const search = $("mt-search").value.trim().toLowerCase();
    const taskSel = $("mt-taskFilter").value;
    const qualSel = $("mt-quality").value;
    const scoped = currentScopedRows();

    const stripBase = scoped.filter(
      r =>
        (!qualSel || r.quality === qualSel) &&
        (!search || ("demo_" + r.id).includes(search) || r.file.toLowerCase().includes(search))
    );
    renderTaskStrip(stripBase);

    const items = stripBase.filter(r => !taskSel || r.task === taskSel);
    drawBars(items);
    infMatches = activeBin === null || !infBins[activeBin] ? items : infBins[activeBin].items;

    $("mt-count").textContent = infMatches.length.toLocaleString();
    $("mt-rows").replaceChildren();
    $("mt-rows").scrollTop = 0;
    infShown = 0;
    appendInfluenceRows(pageSize);
    if (!infMatches.length) {
      $("mt-rows").append(el("p", "empty", "No matching demonstrations."));
    }
    const next = infMatches.slice(0, infShown).find(r => r.id === preferredId) || infMatches[0] || null;
    if (next !== activeRow) selectDemo(next);
  }

  function appendInfluenceRows(limit) {
    const page = infMatches.slice(infShown, infShown + limit);
    const buttons = page.map(r => {
      const btn = el("button", "demo-row has-task");
      btn.type = "button";
      btn.dataset.id = r.id;
      btn.classList.toggle("active", r === activeRow);
      btn.setAttribute("aria-pressed", String(r === activeRow));
      btn.append(
        el("span", "demo-num", String(r.rank).padStart(2, "0")),
        el("span", "demo-id", "demo_" + r.id),
        el("span", "tag " + r.quality, r.quality === "demonstration" ? "demo" : "auto"),
        el("span", "task-label" + (r.isTarget ? " is-target" : ""), r.task)
      );
      btn.onclick = () => selectDemo(r);
      return btn;
    });
    $("mt-rows").append(...buttons);
    infShown += page.length;
    $("mt-pages").hidden = false;
    $("mt-shown").textContent = `${infShown.toLocaleString()} of ${infMatches.length.toLocaleString()} shown`;
    $("mt-more").hidden = infShown >= infMatches.length;
    return buttons[0];
  }

  function setTransportEnabled(on) {
    for (const id of ["mt-play", "mt-back", "mt-next", "mt-scrub", "mt-rate"]) $(id).disabled = !on;
  }

  function showFrameForStep(stepIdx) {
    if (!frameSeq || !frameSeq.frames || !frameSeq.frames.length) return;
    const stride = frameSeq.stride || 8;
    const idx = Math.max(0, Math.min(frameSeq.frames.length - 1, Math.floor(stepIdx / stride)));
    frameImg.src = frameSeq.frames[idx];
  }

  function setPlayButton(playing) {
    $("mt-play").textContent = playing ? "Ⅱ" : "▶";
    $("mt-play").setAttribute("aria-label", playing ? "Pause replay" : "Play replay");
  }

  function stopPlayback() {
    framePlaying = false;
    video.pause();
    cancelAnimationFrame(epAnim);
    setPlayButton(false);
  }

  function paintStep(i) {
    if (!activeEpisode || !activeEpisode.path?.length) return;
    epStep = Math.max(0, Math.min(activeEpisode.path.length - 1, i));
    $("mt-scrub").value = epStep;
    $("mt-frame").textContent = `Step ${epStep} / ${activeEpisode.path.length - 1}`;
    $("mt-time").textContent = (epStep / 80).toFixed(2) + " s";
    mtPlots.setFrame(epStep);
    if (frameSeq) showFrameForStep(epStep);
  }

  async function loadFrameSequence(basket, candId, ticket) {
    video.hidden = true;
    frameImg.hidden = true;
    $("mt-videoMessage").textContent = "Reconstructing camera replay…";
    $("mt-videoMessage").hidden = false;
    try {
      const res = await fetch(`/api/multitask/frames/${basket}/${candId}`);
      if (!res.ok) throw Error("Camera replay unavailable");
      const seq = await res.json();
      if (ticket !== epPending) return;
      frameSeq = seq;
      if (activeEpisode && Number.isFinite(seq.max_ee_error_m)) {
        activeEpisode.max_ee_error_m = seq.max_ee_error_m;
      }
      frameImg.hidden = false;
      $("mt-videoMessage").hidden = true;
      showFrameForStep(epStep);
    } catch {
      if (ticket === epPending) {
        $("mt-videoMessage").textContent = "Camera replay unavailable";
        $("mt-videoMessage").hidden = false;
      }
    }
  }

  async function selectDemo(next) {
    const ticket = ++epPending;
    stopPlayback();
    frameSeq = null;
    frameImg.hidden = true;
    frameImg.removeAttribute("src");
    video.hidden = false;
    video.removeAttribute("src");
    video.load();
    activeRow = next;
    activeEpisode = null;
    epStep = 0;
    $("mt-videoMessage").hidden = true;
    setTransportEnabled(false);
    mtPlots.setPath([]);
    $("mt-scrub").value = 0;
    $("mt-frame").textContent = "Step —";
    $("mt-time").textContent = "0.00 s";

    document.querySelectorAll("#mt-rows .demo-row").forEach(b => {
      const on = next && Number(b.dataset.id) === next.id;
      b.classList.toggle("active", Boolean(on));
      b.setAttribute("aria-pressed", String(Boolean(on)));
    });

    $("mt-title").textContent = next ? `demo_${next.id}` : "Select a demonstration";
    $("mt-badge").hidden = !next;
    for (const id of ["mt-rank", "mt-score", "mt-roleOutcome", "mt-steps"]) $(id).textContent = "—";
    $("mt-coverage").textContent = "";
    $("mt-fileHint").textContent = "";
    if (!next) return;

    $("mt-badge").className = "tag " + next.quality;
    $("mt-badge").textContent = `${next.task} · ${next.quality}`;
    $("mt-rank").textContent = "#" + next.rank;
    $("mt-score").textContent = scoreText(next.score);
    $("mt-coverage").textContent = `${infData.rounds} rounds · ${next.proxyLabel}`;
    $("mt-roleOutcome").textContent = next.isTarget ? "Target-basket task" : "Auxiliary MT50 task";
    $("mt-fileHint").textContent = next.file.replace(/^prior\//, "");

    video.playbackRate = parseFloat($("mt-rate").value);
    try {
      const res = await fetch(`/api/multitask/episode/${infData.basket}/${next.id}`);
      if (!res.ok) throw Error("Local MetaWorld HDF5 trajectory could not be loaded.");
      const data = await res.json();
      if (ticket !== epPending) return;
      activeEpisode = data;
      $("mt-steps").textContent = String(data.steps);
      const outcomeStr =
        data.success === true ? "Success" : data.success === false ? "Failure" : "Unknown";
      $("mt-roleOutcome").textContent =
        (next.isTarget ? "Target task · " : "Auxiliary · ") + outcomeStr;
      mtPlots.setPath(data.path);
      $("mt-scrub").max = Math.max(0, data.path.length - 1);
      paintStep(0);
      setTransportEnabled(true);
      if (data.video_mode === "mp4") {
        $("mt-videoMessage").textContent = "Reconstructing camera replay…";
        $("mt-videoMessage").hidden = Boolean(data.cached);
        video.hidden = false;
        video.src = `/api/multitask/video/${infData.basket}/${next.id}`;
      } else {
        loadFrameSequence(infData.basket, next.id, ticket);
      }
    } catch (ex) {
      if (ticket === epPending) {
        $("mt-videoMessage").textContent = ex.message;
        $("mt-videoMessage").hidden = false;
      }
    }
  }

  function seek(n) {
    if (!activeEpisode) return;
    stopPlayback();
    paintStep(n);
    if (!frameSeq && !video.hidden && Number.isFinite(video.duration)) {
      video.currentTime = epStep / 80;
    }
  }

  function tickVideo() {
    if (!activeEpisode || video.paused) return;
    paintStep(Math.floor(video.currentTime * 80 + 1e-6));
    epAnim = requestAnimationFrame(tickVideo);
  }

  function tickFrames(ts) {
    if (!activeEpisode || !framePlaying) return;
    const rate = parseFloat($("mt-rate").value) || 1;
    const dt = Math.max(0, (ts - frameLastTs) / 1000);
    frameLastTs = ts;
    frameFloatStep += dt * 80 * rate;
    const last = activeEpisode.path.length - 1;
    if (frameFloatStep >= last) {
      paintStep(last);
      stopPlayback();
      return;
    }
    paintStep(Math.floor(frameFloatStep));
    epAnim = requestAnimationFrame(tickFrames);
  }

  async function togglePlay() {
    if (!activeEpisode) return;
    if (frameSeq || video.hidden) {
      if (framePlaying) {
        stopPlayback();
      } else {
        if (epStep >= activeEpisode.path.length - 1) paintStep(0);
        framePlaying = true;
        frameFloatStep = epStep;
        frameLastTs = performance.now();
        setPlayButton(true);
        epAnim = requestAnimationFrame(tickFrames);
      }
      return;
    }
    if (video.paused) {
      if (epStep === activeEpisode.path.length - 1 || video.ended) seek(0);
      const ticket = epPending;
      try {
        await video.play();
      } catch (ex) {
        if (ticket === epPending && ex.name !== "AbortError") {
          showErr("Camera playback failed: " + ex.message);
        }
      }
    } else {
      video.pause();
    }
  }

  video.onloadeddata = () => {
    $("mt-videoMessage").hidden = true;
  };
  video.onplay = () => {
    setPlayButton(true);
    cancelAnimationFrame(epAnim);
    tickVideo();
  };
  video.onpause = () => {
    if (!framePlaying) setPlayButton(false);
    cancelAnimationFrame(epAnim);
  };
  video.onended = () => {
    if (activeEpisode) paintStep(activeEpisode.path.length - 1);
  };
  video.onerror = () => {
    if (video.getAttribute("src") && activeRow && infData && !frameSeq) {
      loadFrameSequence(infData.basket, activeRow.id, epPending);
    }
  };

  $("mt-play").onclick = togglePlay;
  $("mt-back").onclick = () => seek(epStep - 1);
  $("mt-next").onclick = () => seek(epStep + 1);
  $("mt-rate").onchange = () => {
    video.playbackRate = parseFloat($("mt-rate").value);
  };
  $("mt-scrub").oninput = () => seek(Number($("mt-scrub").value));
  mtPlots.onSeek(seek);

  $("mt-inf-basket").onchange = () => {
    $("mt-taskFilter").value = "";
    $("mt-quality").value = "";
    $("mt-search").value = "";
    $("mt-inf-proxy").value = "overall";
    ensureInfluenceLoaded();
  };
  $("mt-inf-proxy").onchange = () => applyInfluenceView();
  $("mt-inf-budget").onchange = () => applyInfluenceView();
  $("mt-inf-scope").onchange = () => applyInfluenceView();
  $("mt-taskFilter").onchange = () => {
    activeBin = null;
    buildBins(currentScopedRows());
    renderInfluenceList(activeRow?.id);
  };
  $("mt-quality").onchange = () => {
    activeBin = null;
    buildBins(currentScopedRows());
    renderInfluenceList(activeRow?.id);
  };
  $("mt-search").oninput = () => {
    activeBin = null;
    buildBins(currentScopedRows());
    renderInfluenceList(activeRow?.id);
  };
  $("mt-influence-scale").onchange = () => {
    activeBin = null;
    buildBins(currentScopedRows());
    renderInfluenceList(activeRow?.id);
  };
  $("mt-clearBin").onclick = () => pickBin(null);
  $("mt-more").onclick = () => {
    const firstNew = appendInfluenceRows(pageSize);
    if (firstNew) {
      $("mt-rows").scrollTop = firstNew.offsetTop;
      firstNew.focus({ preventScroll: true });
    }
  };

  for (const id of ["mt-base-cohort", "mt-base-group", "mt-base-size", "mt-base-rule", "mt-base-stage", "mt-base-basket"]) {
    $(id).onchange = () => {
      if (id === "mt-base-basket" && $("mt-base-basket").value !== "__all__") {
        focusedBaseBasket = $("mt-base-basket").value;
      }
      renderBaseSection();
    };
  }
  for (const id of ["mt-mix-basket", "mt-mix-cohort", "mt-mix-budget", "mt-mix-version", "mt-mix-rule"]) {
    $(id).onchange = () => {
      if (id === "mt-mix-cohort") $("mt-mix-basket").value = "__all__";
      renderMixSection();
    };
  }

  // ==================== DIALOGS & GLOBAL SYNC ====================
  function openDetailsDialog(mode = "run") {
    const facts = [];
    if (mode === "proxy") {
      $("dialogTitle").textContent = "Overall vs. Per-Proxy-Task Influence";
      facts.push(
        [
          "Overall basket ranking",
          "Each source trajectory is scored by its mean directional derivative on the equal-weighted basket proxy loss (5 held-out proxy demos per target task, 50 Algorithm 2 rounds). More negative = estimated to lower overall basket loss more.",
        ],
        [
          "Per-proxy-task ranking",
          "By linearity of VJP/JVP, differentiating each individual target task's proxy loss separately through the same 100-step unrolled graph produces exact per-proxy-task scores whose average equals the overall score.",
        ],
        [
          "Signed log vs. Original numbers",
          "Use Signed log to inspect wide-dynamic-range metagradient tails symmetrically around zero, or switch to Original numbers for linear score spacing.",
        ]
      );
    } else {
      $("dialogTitle").textContent = "Multi-Task Experiment Details";
      const src = overview?.sources || {};
      facts.push(
        [
          "Policy architecture",
          "Entity-Tokenized ActionDiT (3.47M params, width=192, depth=4, heads=4, HORIZON=8, EXECUTE=4, 10 DDIM steps, Option B canonical MT50 obs stats).",
        ],
        [
          "2×2 ActionDiT Baselines",
          src.verify_2x2?.available
            ? `Loaded (${src.verify_2x2.source}) · 75 target demos/task, 10 held-out val demos/task, 50 rollouts/task.`
            : "Unavailable locally.",
        ],
        [
          "DataMIL v1 (Primary 6 baskets)",
          src.datamil_v1?.available
            ? `Loaded (${src.datamil_v1.source}) · 50 rounds, 5 target anchors/task, ${src.datamil_v1.source_sampling}, anchor fraction ${src.datamil_v1.anchor_fraction}.`
            : "Unavailable (click Sync server).",
        ],
        [
          "DataMIL v2 (All 16 baskets)",
          src.datamil_v2?.available
            ? `Loaded (${src.datamil_v2.source}) · ${src.datamil_v2.source_sampling}, anchor fraction ${src.datamil_v2.anchor_fraction}.`
            : "Unavailable (click Sync server).",
        ],
        [
          "Local MetaWorld HDF5 pool",
          src.metaworld_data_local
            ? "Available for 80 Hz EE trajectory plots and on-demand 10 fps camera replays."
            : "Not found under --metaworld-data-dir.",
        ]
      );
      if (activeRow) {
        facts.push(
          ["Selected demo", `demo_${activeRow.id} · ${activeRow.file}`],
          ["Metagradient score", scoreText(activeRow.score)]
        );
      }
      if (Number.isFinite(activeEpisode?.max_ee_error_m)) {
        facts.push(["Maximum reconstructed hand error", activeEpisode.max_ee_error_m.toFixed(3) + " m"]);
      }
    }
    $("metadata").replaceChildren(...facts.flatMap(([k, v]) => [el("dt", "", k), el("dd", "", v)]));
    $("dialog").showModal();
  }

  $("mt-inf-proxy-info").onclick = () => openDetailsDialog("proxy");

  $("syncBtn").onclick = async () => {
    const btn = $("syncBtn");
    btn.disabled = true;
    btn.textContent = "Syncing…";
    try {
      const res = await fetch("/api/sync");
      if (res.ok) {
        const payload = await res.json();
        if (payload.multitask) overview = payload.multitask;
        influenceCache.clear();
        await window.demoScopeSingle?.refreshAll();
        window.demoScopeNav?.refreshActiveMetaWorld();
        window.demoScopeDoorOpen?.refresh();
        renderActiveView();
        if (isMtInspectorVisible()) await ensureInfluenceLoaded(true);
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "Sync server";
    }
  };

  document.addEventListener("keydown", e => {
    if ($("dialog").open || !isMtInspectorVisible() || !activeEpisode) return;
    if (/INPUT|SELECT|BUTTON/.test(e.target.tagName)) return;
    if (e.code === "Space") {
      e.preventDefault();
      togglePlay();
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      seek(epStep - 1);
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      seek(epStep + 1);
    }
  });

  const resizeObs = new ResizeObserver(() => {
    if (!overview) return;
    if (isMtBaseVisible()) renderBaseCurves(focusedBaseBasket);
    if (isMtMixVisible()) {
      renderMixCharts($("mt-mix-basket").value, $("mt-mix-version").value, $("mt-mix-rule").value);
    }
  });
  for (const node of [document.querySelector("main"), $("mt-base-panel"), $("mt-mix-panel")]) {
    if (node) resizeObs.observe(node);
  }

  window.demoScopeMultiTask = {
    stopPlayback,
    openDetails: openDetailsDialog,
    selectBasket(basketKey) {
      if (basketKey && overview?.baskets?.some(b => b.key === basketKey)) {
        $("mt-inf-basket").value = basketKey;
        $("mt-taskFilter").value = "";
        $("mt-quality").value = "";
        $("mt-search").value = "";
        $("mt-inf-proxy").value = "overall";
        ensureInfluenceLoaded();
      }
    },
  };

  // ==================== BOOTSTRAP ====================
  (async () => {
    setTransportEnabled(false);
    try {
      const [statusRes, overviewRes] = await Promise.all([
        fetch("/api/status").catch(() => null),
        fetch("/api/multitask/overview"),
      ]);
      if (statusRes && statusRes.ok) {
        const st = await statusRes.json();
        $("syncBtn").hidden = !st.server;
      }
      if (!overviewRes.ok) throw Error("Failed to load /api/multitask/overview");
      overview = await overviewRes.json();
      if (overview.server) $("syncBtn").hidden = false;

      const basketOpts = overview.baskets.map(b => [
        b.key,
        `${b.label} (${b.tasks.length} · ${b.groupLabel}) — ${b.family}`,
      ]);
      setOptions("mt-inf-basket", basketOpts, "s1_small");
      setOptions("mt-mix-basket", [["__all__", `All ${overview.baskets.length} baskets (summary)`], ...basketOpts], "__all__");
      renderActiveView();
    } catch (ex) {
      $("mt-base-status").hidden = false;
      $("mt-base-status").textContent = "Failed to initialize Multi-Task MetaWorld view: " + ex.message;
    }
  })();
})();

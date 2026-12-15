"use strict";

(() => {
  const $ = id => document.getElementById(id);

  function el(tag, cls = "", text = "") {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null && text !== "") node.textContent = String(text);
    return node;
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
      text: (pts > 0 ? "+" : "−") + Math.abs(pts).toFixed(digits) + " pts",
      cls: pts > 0 ? "pos" : "neg",
    };
  }

  const GROUP_COLORS = {
    clean_demo: "#17694d",
    near_miss: "#be303c",
    long_zero: "#de7e26",
    short_fail: "#5b6f8c",
    auto_success: "#2d7d9a",
  };

  const GROUP_ORDER = ["near_miss", "long_zero", "short_fail", "clean_demo", "auto_success"];

  const doorPlots = createPlots({
    trajectoryId: "mw-door-traj",
    signalId: "mw-door-signal",
    viewId: "mw-door-projection",
    containerSelector: "#mw-door-replay-workspace .inspection",
  });

  let covData = null;
  let covLoading = null;
  let activeGroup = "near_miss";
  let activeMeta = null;
  let activeEpisode = null;
  let epStep = 0;
  let epPending = 0;
  let epAnim = null;
  let frameSeq = null;
  let framePlaying = false;
  let frameLastTs = 0;
  let frameFloatStep = 0;

  const video = $("mw-door-video");
  const frameImg = $("mw-door-frameImg");
  const isVisible = () =>
    !$("distribution-coverage").hidden && !$("mw-door-coverage-panel").hidden;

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

  // ==================== CHARTS ====================
  function drawDisplacementChart() {
    if (!covData || !isVisible()) return;
    const canvas = $("mw-door-disp-canvas");
    const surf = prepCanvas(canvas);
    if (!surf) return;
    const { ctx, w, h } = surf;
    const left = 52;
    const right = w - 20;
    const top = 18;
    const bottom = h - 34;
    const plotW = Math.max(10, right - left);
    const plotH = Math.max(10, bottom - top);

    const normalized = $("mw-door-xaxis").value === "normalized";
    const xMax = normalized ? 1.0 : 490;
    const yMax = 0.66;
    const [bandLo, bandHi] = covData.band_m;

    const xAt = (step, totalSteps) => {
      const frac = normalized ? step / Math.max(1, totalSteps - 1) : step / xMax;
      return left + Math.max(0, Math.min(1, frac)) * plotW;
    };
    const yAt = d => bottom - (Math.max(0, Math.min(yMax, d)) / yMax) * plotH;

    // Shaded bottleneck band [0.20, 0.42] m
    const yBandTop = yAt(bandHi);
    const yBandBot = yAt(bandLo);
    ctx.fillStyle = "rgba(190, 48, 60, 0.11)";
    ctx.fillRect(left, yBandTop, plotW, yBandBot - yBandTop);
    ctx.strokeStyle = "rgba(190, 48, 60, 0.35)";
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(left, yBandTop);
    ctx.lineTo(right, yBandTop);
    ctx.moveTo(left, yBandBot);
    ctx.lineTo(right, yBandBot);
    ctx.stroke();
    ctx.setLineDash([]);

    // Demo success reference line (~0.495 m)
    const yDemo = yAt(covData.demo_mean_disp_m);
    ctx.strokeStyle = "rgba(23, 105, 77, 0.45)";
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(left, yDemo);
    ctx.lineTo(right, yDemo);
    ctx.stroke();
    ctx.setLineDash([]);

    // Grid & axes
    ctx.strokeStyle = "#e3eae5";
    ctx.fillStyle = "#556961";
    ctx.textAlign = "right";
    for (let d = 0; d <= 0.601; d += 0.1) {
      const py = yAt(d);
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.fillText(d.toFixed(1) + "m", left - 6, py + 4);
    }

    ctx.textAlign = "center";
    const xTicks = normalized ? [0, 0.25, 0.5, 0.75, 1.0] : [0, 100, 200, 300, 400, 485];
    for (const xv of xTicks) {
      const px = left + (xv / xMax) * plotW;
      ctx.strokeStyle = "#edf2ee";
      ctx.beginPath();
      ctx.moveTo(px, top);
      ctx.lineTo(px, bottom);
      ctx.stroke();
      ctx.fillStyle = "#556961";
      ctx.fillText(normalized ? Math.round(xv * 100) + "%" : String(xv), px, bottom + 17);
    }

    // Labels for shaded band and demo target
    ctx.textAlign = "right";
    ctx.fillStyle = "#9b1c26";
    ctx.fillText("Stall bottleneck [0.20, 0.42] m", right - 5, yBandTop + 13);
    ctx.fillStyle = "#17694d";
    ctx.fillText(`Demo success (~${covData.demo_mean_disp_m.toFixed(2)} m)`, right - 5, yDemo - 4);

    // Draw background trajectories by group (subsample clean demos & long_zero slightly for clarity)
    const drawGroupLines = (gkey, maxCount, alpha, width, dashed = false) => {
      const items = covData.trajectories.filter(t => t.group === gkey).slice(0, maxCount);
      ctx.save();
      ctx.strokeStyle = GROUP_COLORS[gkey];
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width;
      if (dashed) ctx.setLineDash([4, 3]);
      for (const tr of items) {
        if (activeMeta && tr.id === activeMeta.id) continue;
        const pts = tr.disp_curve;
        if (!pts || pts.length < 2) continue;
        ctx.beginPath();
        pts.forEach(([s, d], idx) => {
          const px = xAt(s, tr.steps);
          const py = yAt(d);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      }
      ctx.restore();
    };

    drawGroupLines("short_fail", 20, 0.35, 1.3);
    drawGroupLines("long_zero", 29, 0.25, 1.1);
    drawGroupLines("clean_demo", 30, 0.28, 1.2);
    drawGroupLines("auto_success", 3, 0.45, 1.3, true);
    drawGroupLines("near_miss", 8, 0.65, 1.7);

    // Highlight active selected trajectory & synchronized playhead dot!
    if (activeMeta) {
      const curve = activeEpisode?.disp
        ? activeEpisode.disp.map((d, i) => [i, d])
        : activeMeta.disp_curve;
      if (curve && curve.length >= 2) {
        ctx.save();
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 4.6;
        ctx.beginPath();
        curve.forEach(([s, d], idx) => {
          const px = xAt(s, activeMeta.steps);
          const py = yAt(d);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();

        ctx.strokeStyle = GROUP_COLORS[activeMeta.group] || "#17694d";
        ctx.lineWidth = 2.8;
        ctx.beginPath();
        curve.forEach(([s, d], idx) => {
          const px = xAt(s, activeMeta.steps);
          const py = yAt(d);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();

        if (activeEpisode?.disp && activeEpisode.disp.length) {
          const idx = Math.max(0, Math.min(activeEpisode.disp.length - 1, epStep));
          const curD = activeEpisode.disp[idx];
          const px = xAt(idx, activeMeta.steps);
          const py = yAt(curD);
          ctx.fillStyle = "#fff";
          ctx.beginPath();
          ctx.arc(px, py, 5.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = GROUP_COLORS[activeMeta.group] || "#17694d";
          ctx.lineWidth = 2.6;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    ctx.strokeStyle = "#8b9f94";
    ctx.strokeRect(left, top, plotW, plotH);
  }

  function drawSamplingChart() {
    if (!covData || !isVisible()) return;
    const canvas = $("mw-door-sampling-canvas");
    const surf = prepCanvas(canvas);
    if (!surf) return;
    const { ctx, w, h } = surf;

    const groups = ["clean_demo", "near_miss", "long_zero", "short_fail"]
      .map(k => covData.groups.find(g => g.key === k))
      .filter(Boolean);
    const shortNames = {
      clean_demo: "Clean Demo\n(89.6 st)",
      near_miss: "Near-Miss\n(485 st)",
      long_zero: "Long Zero\n(485 st)",
      short_fail: "Short Fail\n(15 st)",
    };

    const midX = Math.floor(w * 0.48);
    // ---- Left half: % of trajectory steps inside [0.20, 0.42] m bottleneck ----
    const lLeft = 44, lRight = midX - 18, top = 26, bottom = h - 40;
    const lW = Math.max(40, lRight - lLeft);
    const plotH = Math.max(40, bottom - top);

    ctx.fillStyle = "#192925";
    ctx.font = "600 11px Inter, Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("% of trajectory in [0.20, 0.42] m", lLeft, 15);

    ctx.font = "10.5px ui-monospace, monospace";
    for (let p = 0; p <= 100; p += 25) {
      const py = bottom - (p / 100) * plotH;
      ctx.strokeStyle = "#e3eae5";
      ctx.beginPath();
      ctx.moveTo(lLeft, py);
      ctx.lineTo(lRight, py);
      ctx.stroke();
      ctx.fillStyle = "#556961";
      ctx.textAlign = "right";
      ctx.fillText(p + "%", lLeft - 5, py + 4);
    }
    ctx.strokeStyle = "#8b9f94";
    ctx.strokeRect(lLeft, top, lW, plotH);

    const slotL = lW / groups.length;
    const barWL = Math.min(34, slotL * 0.54);
    groups.forEach((g, i) => {
      const cx = lLeft + slotL * (i + 0.5);
      const frac = g.mean_frac_in_band;
      const bh = Math.max(2, frac * plotH);
      ctx.fillStyle = g.key === "near_miss" ? "#be303c" : g.color;
      ctx.fillRect(cx - barWL / 2, bottom - bh, barWL, bh);
      ctx.fillStyle = "#192925";
      ctx.textAlign = "center";
      ctx.fillText((frac * 100).toFixed(1) + "%", cx, bottom - bh - 5);
      const lines = shortNames[g.key].split("\n");
      ctx.fillStyle = "#556961";
      ctx.fillText(lines[0], cx, bottom + 14);
      ctx.fillText(lines[1], cx, bottom + 26);
    });

    // ---- Right half: v1 (transition_uniform) vs v2 (trajectory_uniform) relative weight vs demo ----
    const rLeft = midX + 34, rRight = w - 16;
    const rW = Math.max(40, rRight - rLeft);
    const maxWeight = 6.0;

    ctx.fillStyle = "#192925";
    ctx.font = "600 11px Inter, Segoe UI, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Weight / traj vs. Clean Demo (v1 vs v2)", rLeft, 15);

    ctx.font = "10.5px ui-monospace, monospace";
    for (let mult = 0; mult <= 6; mult += 2) {
      const py = bottom - (mult / maxWeight) * plotH;
      ctx.strokeStyle = "#e3eae5";
      ctx.beginPath();
      ctx.moveTo(rLeft, py);
      ctx.lineTo(rRight, py);
      ctx.stroke();
      ctx.fillStyle = "#556961";
      ctx.textAlign = "right";
      ctx.fillText(mult + "×", rLeft - 5, py + 4);
    }
    ctx.strokeStyle = "#8b9f94";
    ctx.strokeRect(rLeft, top, rW, plotH);

    const slotR = rW / groups.length;
    const bw = Math.min(18, slotR * 0.32);
    groups.forEach((g, i) => {
      const cx = rLeft + slotR * (i + 0.5);
      const h1 = Math.max(2, (Math.min(maxWeight, g.v1_rel_weight) / maxWeight) * plotH);
      const h2 = Math.max(2, (Math.min(maxWeight, g.v2_rel_weight) / maxWeight) * plotH);
      ctx.fillStyle = "#8a99ad";
      ctx.fillRect(cx - bw - 1.5, bottom - h1, bw, h1);
      ctx.fillStyle = g.key === "short_fail" ? "#de7e26" : "#17694d";
      ctx.fillRect(cx + 1.5, bottom - h2, bw, h2);

      ctx.fillStyle = "#556961";
      ctx.textAlign = "center";
      ctx.fillText(g.v1_rel_weight.toFixed(1) + "×", cx - bw / 2 - 1.5, bottom - h1 - 4);
      ctx.fillStyle = g.key === "short_fail" ? "#9a541c" : "#17694d";
      ctx.fillText(g.v2_rel_weight.toFixed(1) + "×", cx + bw / 2 + 1.5, bottom - h2 - 4);

      if (g.key === "short_fail") {
        ctx.fillStyle = "#9b1c26";
        ctx.fillText("↑6×/step!", cx, top + 13);
      }

      const lines = shortNames[g.key].split("\n");
      ctx.fillStyle = "#556961";
      ctx.fillText(lines[0], cx, bottom + 14);
      ctx.fillText(lines[1], cx, bottom + 26);
    });
  }

  // ==================== STATIC TABLES & KPIS ====================
  function renderOverviewContent() {
    if (!covData) return;
    const byKey = Object.fromEntries(covData.groups.map(g => [g.key, g]));
    const demo = byKey.clean_demo;
    const nm = byKey.near_miss;
    const lz = byKey.long_zero;
    const sf = byKey.short_fail;
    const as_ = byKey.auto_success;
    const corr = covData.correlation || {};
    const bk = corr.buckets || {};

    // KPI cards
    const kpis = [
      {
        title: "Clean Demos (Good Samples)",
        val: `${demo.count} trajs · 100% SR`,
        sub: `Mean ${demo.mean_len} steps · ${demo.mean_max_disp.toFixed(3)} m disp · ${(demo.mean_frac_in_band * 100).toFixed(1)}% in band (+${demo.mean_ddisp_band.toFixed(4)} m/st)`,
      },
      {
        title: "Auto · Near-Miss Stalls (Poison)",
        val: `${nm.count} trajs · ${(nm.mean_frac_in_band * 100).toFixed(0)}–${(nm.max_frac_in_band * 100).toFixed(0)}% frozen`,
        sub: `${nm.mean_len} steps · ${nm.mean_max_disp.toFixed(3)} m disp · ${nm.mean_steps_in_band.toFixed(0)} steps stalled (+${nm.mean_ddisp_band.toFixed(5)} m/st, 50× slower)`,
      },
      {
        title: "Other Auto Failures + Successes",
        val: `${lz.count} long-zero · ${sf.count} short`,
        sub: `0.0% in [0.20, 0.42] m · ${sf.count} × 15-step fails boosted 6.0×/step by v2 · only ${as_ ? as_.count : 0}/80 auto succeed`,
      },
      {
        title: "Stage-2 SR Impact (36 basket×K cells)",
        val: `r = ${corr.r_all_long_fail ?? "−0.824"}`,
        sub: `0 long fails -> ${fmtPct(bk.zero_long_fail?.mean_sr, 1)} (n=${bk.zero_long_fail?.n ?? 0}) · 1–2 near-miss -> ${fmtPct(bk.one_two_near_miss?.mean_sr, 1)} · 6+ -> ${fmtPct(bk.six_plus_near_miss?.mean_sr, 1)}`,
      },
    ];
    $("mw-door-kpis").replaceChildren(
      ...kpis.map(k => {
        const card = el("div", "mt-kpi");
        card.append(el("span", "", k.title), el("strong", "", k.val), el("small", "", k.sub));
        return card;
      })
    );

    // Legend for displacement chart
    const legendItems = GROUP_ORDER.map(k => byKey[k]).filter(Boolean);
    $("mw-door-disp-legend").replaceChildren(
      ...legendItems.map(g => {
        const span = el("span", "coverage-key");
        const dot = document.createElement("i");
        dot.style.background = g.color;
        span.append(dot, document.createTextNode(`${g.label} (${g.count})`));
        return span;
      })
    );

    // Group statistics table (clickable rows select group!)
    const tbody = $("mw-door-group-tbody");
    tbody.replaceChildren(
      ...covData.groups.map(g => {
        const tr = document.createElement("tr");
        tr.className = "clickable" + (g.key === activeGroup ? " active-row" : "");
        tr.dataset.group = g.key;
        tr.onclick = () => selectGroup(g.key);

        const tdName = document.createElement("td");
        tdName.append(el("span", "tag " + g.key, g.label));
        const tdCnt = el("td", "", String(g.count));
        const tdSr = el("td", "", fmtPct(g.success_rate, 1));
        const tdLen = el("td", "", `${g.mean_len} (med ${g.med_len})`);
        const tdDisp = el("td", "", `${g.mean_max_disp.toFixed(3)} m`);
        const tdBand = document.createElement("td");
        tdBand.append(
          el("strong", "", `${g.mean_steps_in_band.toFixed(1)} (${(g.mean_frac_in_band * 100).toFixed(1)}%)`),
          g.key === "near_miss"
            ? el("span", "mt-cell-sub", `up to ${(g.max_frac_in_band * 100).toFixed(1)}%`)
            : el("span", "mt-cell-sub", "")
        );
        const tdSpeed = el(
          "td",
          "",
          g.mean_steps_in_band > 0 ? `${g.mean_ddisp_band >= 0 ? "+" : ""}${g.mean_ddisp_band.toFixed(5)} m/st` : "—"
        );
        const tdW = document.createElement("td");
        const multTxt =
          g.key === "short_fail"
            ? `×${g.v2_vs_v1_mult.toFixed(1)} step boost!`
            : g.v2_vs_v1_mult < 0.5
              ? `÷${(1 / g.v2_vs_v1_mult).toFixed(1)} len trim`
              : "1.0× ref";
        tdW.append(
          el("strong", "", `${g.v1_rel_weight.toFixed(2)}× → ${g.v2_rel_weight.toFixed(2)}×`),
          el("span", "mt-cell-sub", multTxt)
        );
        const tdDens = el(
          "td",
          "",
          g.bottleneck_density_vs_demo > 0 ? `${g.bottleneck_density_vs_demo.toFixed(2)}× demo` : "0.00×"
        );
        tr.append(tdName, tdCnt, tdSr, tdLen, tdDisp, tdBand, tdSpeed, tdW, tdDens);
        return tr;
      })
    );

    // Group tabs
    $("mw-door-group-tabs").replaceChildren(
      ...GROUP_ORDER.map(k => byKey[k])
        .filter(Boolean)
        .map(g => {
          const btn = el("button", "mw-door-group-tab");
          btn.type = "button";
          btn.role = "tab";
          btn.dataset.group = g.key;
          btn.setAttribute("aria-selected", String(g.key === activeGroup));
          const sw = el("span", "swatch");
          sw.style.background = g.color;
          btn.append(sw, document.createTextNode(g.label), el("span", "tab-cnt", String(g.count)));
          btn.onclick = () => selectGroup(g.key);
          return btn;
        })
    );

    // Correlation badge & v1 vs v2 cases table
    $("mw-door-corr-badge").textContent =
      `36 cells (9 door-open baskets × 4 K): r(485-step fails, v2 SR) = ${corr.r_all_long_fail} · r(near-miss, v2 SR) = ${corr.r_near_miss}`;
    $("mw-door-v1v2-tbody").replaceChildren(
      ...(covData.v1_vs_v2_cases || []).map(row => {
        const tr = document.createElement("tr");
        const d = fmtDelta(
          row.v1_sr !== null && row.v2_sr !== null ? row.v2_sr - row.v1_sr : null
        );
        const tdDelta = document.createElement("td");
        tdDelta.append(el("span", "mt-delta " + d.cls, d.text));
        tr.append(
          el("td", "mt-task-name", row.case),
          el("td", "", fmtPct(row.v1_sr, 1)),
          el("td", "", fmtPct(row.v2_sr, 1)),
          tdDelta,
          el("td", "", row.mechanism)
        );
        return tr;
      })
    );

    // 9-basket door-open table
    $("mw-door-baskets-tbody").replaceChildren(
      ...(covData.baskets || []).map(b => {
        const tr = document.createElement("tr");
        const tdName = document.createElement("td");
        tdName.append(el("strong", "mt-task-name", b.label), el("span", "mt-cell-sub", `${b.basket} · ${b.n_tasks} tasks`));
        const tdT5 = el("td", "", fmtPct(b.tgt5_door_sr, 0));
        const budgetCells = ["412", "825", "1238", "1650"].map(ks => {
          const bd = b.budgets[ks];
          const td = el("td", "mt-cell-sr" + (bd && bd.v2_door_sr >= 0.85 ? " best" : ""));
          if (!bd) {
            td.textContent = "—";
            return td;
          }
          td.append(
            el("strong", "", fmtPct(bd.v2_door_sr, 0)),
            el("span", "mt-cell-sub", `NM:${bd.near_miss} LZ:${bd.long_zero} SF:${bd.short_fail}`)
          );
          return td;
        });
        const other825 = b.budgets["825"]?.v2_other_sr;
        const tdOther = el("td", "mt-cell-sr best");
        tdOther.append(el("strong", "", fmtPct(other825, 1)));
        tr.append(tdName, tdT5, ...budgetCells, tdOther);
        return tr;
      })
    );
  }

  // ==================== GROUP SELECTION & LIST ====================
  function selectGroup(groupKey, preferredId = null) {
    if (!covData) return;
    activeGroup = groupKey;
    $("mw-door-group-select").value = groupKey;

    document.querySelectorAll("#mw-door-group-tabs .mw-door-group-tab").forEach(btn => {
      btn.setAttribute("aria-selected", String(btn.dataset.group === groupKey));
    });
    document.querySelectorAll("#mw-door-group-tbody tr").forEach(tr => {
      tr.classList.toggle("active-row", tr.dataset.group === groupKey);
    });

    const gmeta = covData.groups.find(g => g.key === groupKey);
    $("mw-door-group-desc").textContent = gmeta ? gmeta.description : "";
    $("mw-door-list-title").textContent = gmeta ? gmeta.label : "Trajectories";

    const rows = covData.trajectories.filter(t => t.group === groupKey);
    $("mw-door-count").textContent = `${rows.length} trajectories`;

    const container = $("mw-door-rows");
    container.replaceChildren(
      ...rows.map((item, idx) => {
        const btn = el("button", "demo-row mw-door-row");
        btn.type = "button";
        btn.role = "option";
        btn.dataset.id = String(item.id);
        btn.setAttribute("aria-selected", "false");

        const num = el("span", "demo-num", String(idx + 1));
        const main = el("span", "mw-door-row-main");
        const seedTag = item.is_target_seed ? " · Target anchor" : "";
        const top825Note = item.is_target_seed
          ? "5-demo target anchor"
          : item.baskets_top825.length
            ? `Top-825 in ${item.baskets_top825.length}/9 door baskets`
            : item.baskets_top1650.length
              ? `Top-1650 in ${item.baskets_top1650.length}/9 baskets`
              : "Not in Top-1650";
        main.append(
          el("span", "mw-door-row-name", item.name),
          el("span", "mw-door-row-sub", `${item.steps} steps${seedTag} · ${top825Note}`)
        );

        const metric = el("span", "mw-door-row-metric");
        const bandPct = (item.frac_in_band * 100).toFixed(0) + "%";
        const bandCls = item.group === "near_miss" ? "band-hot" : item.group === "clean_demo" ? "band-ok" : "";
        metric.append(
          el("span", bandCls, `${item.max_disp.toFixed(2)}m`),
          el("small", bandCls, `${bandPct} band`)
        );

        btn.append(num, main, metric);
        btn.onclick = () => selectTrajectory(item);
        return btn;
      })
    );

    const target =
      (preferredId !== null ? rows.find(r => r.id === preferredId) : null) || rows[0] || null;
    if (target) selectTrajectory(target);
  }

  // ==================== EPISODE REPLAY ====================
  function setTransportEnabled(on) {
    for (const id of ["mw-door-play", "mw-door-back", "mw-door-next", "mw-door-scrub", "mw-door-rate"]) {
      $(id).disabled = !on;
    }
  }

  function setPlayButton(playing) {
    const btn = $("mw-door-play");
    btn.textContent = playing ? "❚❚" : "▶";
    btn.setAttribute("aria-label", playing ? "Pause replay" : "Play replay");
  }

  function stopPlayback() {
    framePlaying = false;
    cancelAnimationFrame(epAnim);
    epAnim = null;
    if (!video.paused) video.pause();
    setPlayButton(false);
  }

  function showFrameForStep(n) {
    if (!frameSeq || !frameSeq.frames || !frameSeq.frames.length) return;
    const stride = frameSeq.stride || 8;
    const idx = Math.max(0, Math.min(frameSeq.frames.length - 1, Math.floor(n / stride)));
    frameImg.src = frameSeq.frames[idx];
  }

  function paintStep(n) {
    if (!activeEpisode) return;
    const last = activeEpisode.path.length - 1;
    epStep = Math.max(0, Math.min(last, n));
    $("mw-door-scrub").value = epStep;
    const curD = activeEpisode.disp ? activeEpisode.disp[epStep] : null;
    const [bandLo, bandHi] = covData ? covData.band_m : [0.20, 0.42];
    const frameNode = $("mw-door-frame");
    frameNode.replaceChildren();
    frameNode.append(document.createTextNode(`Step ${epStep} / ${last}`));
    if (curD !== null && curD !== undefined) {
      frameNode.append(document.createTextNode(` · door disp ${curD.toFixed(3)} m `));
      if (curD >= bandLo && curD <= bandHi) {
        const label = activeMeta?.group === "near_miss" ? "· STALLED IN [0.20, 0.42] m BAND" : "· in [0.20, 0.42] m band";
        frameNode.append(el("span", "mw-door-frame-band", label));
      } else if (curD >= 0.45) {
        frameNode.append(el("span", "mw-door-frame-open", "· DOOR OPEN"));
      }
    }
    $("mw-door-time").textContent = (epStep / 80).toFixed(2) + " s";
    doorPlots.setFrame(epStep);
    if (frameSeq) showFrameForStep(epStep);
    drawDisplacementChart();
  }

  async function loadFrameSequence(epId, ticket) {
    video.hidden = true;
    frameImg.hidden = true;
    $("mw-door-videoMessage").textContent = activeEpisode?.cached
      ? "Loading cached camera replay…"
      : "Reconstructing MuJoCo camera replay (first load ~3–8 s)…";
    $("mw-door-videoMessage").hidden = false;
    try {
      const res = await fetch(`/api/coverage/metaworld/door-open/frames/${epId}`);
      if (!res.ok) throw Error("Camera replay unavailable");
      const seq = await res.json();
      if (ticket !== epPending) return;
      frameSeq = seq;
      if (activeMeta) activeMeta.cached = true;
      frameImg.hidden = false;
      $("mw-door-videoMessage").hidden = true;
      showFrameForStep(epStep);
    } catch {
      if (ticket === epPending) {
        $("mw-door-videoMessage").textContent = "Camera replay unavailable";
        $("mw-door-videoMessage").hidden = false;
      }
    }
  }

  async function selectTrajectory(meta) {
    const ticket = ++epPending;
    stopPlayback();
    frameSeq = null;
    frameImg.hidden = true;
    frameImg.removeAttribute("src");
    video.hidden = false;
    video.removeAttribute("src");
    video.load();
    activeMeta = meta;
    activeEpisode = null;
    epStep = 0;
    $("mw-door-videoMessage").hidden = true;
    setTransportEnabled(false);
    doorPlots.setPath([]);
    $("mw-door-scrub").value = 0;
    $("mw-door-frame").textContent = "Step —";
    $("mw-door-time").textContent = "0.00 s";

    document.querySelectorAll("#mw-door-rows .demo-row").forEach(b => {
      const on = meta && Number(b.dataset.id) === meta.id;
      b.classList.toggle("active", Boolean(on));
      b.setAttribute("aria-selected", String(Boolean(on)));
    });

    if (!meta) return;

    const gmeta = covData.groups.find(g => g.key === meta.group);
    $("mw-door-title").textContent = meta.name;
    $("mw-door-badge").hidden = false;
    $("mw-door-badge").className = "tag " + meta.group;
    $("mw-door-badge").textContent = gmeta ? gmeta.label : meta.group;

    $("mw-door-outcome").textContent =
      (meta.quality === "demonstration" ? "Clean Demo" : "Autonomous") +
      " · " +
      (meta.success ? "Success" : "Failure");
    $("mw-door-fileHint").textContent = meta.file.replace(/^prior\//, "");

    $("mw-door-steps").textContent = `${meta.steps} steps (${(meta.steps / 80).toFixed(2)} s)`;
    const relLen = meta.steps / Math.max(1, covData.demo_mean_len);
    $("mw-door-weightHint").textContent =
      `v1 rel weight ${relLen.toFixed(2)}× demo · v2 rel weight 1.00× (step ratio ${(1 / Math.max(0.01, relLen)).toFixed(2)}×)`;

    $("mw-door-dispReadout").textContent = `max ${meta.max_disp.toFixed(3)} m · end ${meta.final_disp.toFixed(3)} m`;
    $("mw-door-speedHint").textContent =
      meta.steps_in_band > 0
        ? `d(disp)/dt in band: ${meta.ddisp_in_band >= 0 ? "+" : ""}${meta.ddisp_in_band.toFixed(5)} m/step`
        : "Never reaches [0.20, 0.42] m band";

    $("mw-door-bandReadout").textContent = `${meta.steps_in_band} steps (${(meta.frac_in_band * 100).toFixed(1)}%)`;
    if (meta.is_target_seed) {
      $("mw-door-rankHint").textContent = "Target 5-demo anchor seed (not in source candidate pool)";
    } else if (meta.baskets_top825.length) {
      $("mw-door-rankHint").textContent =
        `Stage-1 Top-825 in ${meta.baskets_top825.length}/9 door baskets: ${meta.baskets_top825.join(", ")}`;
    } else {
      $("mw-door-rankHint").textContent =
        meta.median_rank_9 ? `Not in Top-825 (median rank #${meta.median_rank_9} across 9 baskets)` : "Not in Top-825";
    }

    drawDisplacementChart();
    video.playbackRate = parseFloat($("mw-door-rate").value);

    try {
      const res = await fetch(`/api/coverage/metaworld/door-open/episode/${meta.id}`);
      if (!res.ok) throw Error("Local MetaWorld HDF5 trajectory could not be loaded.");
      const data = await res.json();
      if (ticket !== epPending) return;
      activeEpisode = data;
      doorPlots.setPath(data.path);
      $("mw-door-scrub").max = Math.max(0, data.path.length - 1);
      paintStep(0);
      setTransportEnabled(true);
      if (data.video_mode === "mp4") {
        $("mw-door-videoMessage").textContent = "Reconstructing MuJoCo camera replay…";
        $("mw-door-videoMessage").hidden = Boolean(data.cached);
        video.hidden = false;
        video.src = `/api/coverage/metaworld/door-open/video/${meta.id}`;
      } else {
        loadFrameSequence(meta.id, ticket);
      }
    } catch (ex) {
      if (ticket === epPending) {
        $("mw-door-videoMessage").textContent = ex.message;
        $("mw-door-videoMessage").hidden = false;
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
    const rate = parseFloat($("mw-door-rate").value) || 1;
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
      try {
        await video.play();
      } catch (ex) {
        if (ex.name !== "AbortError") {
          $("mw-door-videoMessage").textContent = "Playback failed: " + ex.message;
          $("mw-door-videoMessage").hidden = false;
        }
      }
    } else {
      video.pause();
    }
  }

  video.onloadeddata = () => {
    $("mw-door-videoMessage").hidden = true;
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
    if (video.getAttribute("src") && activeMeta && !frameSeq) {
      loadFrameSequence(activeMeta.id, epPending);
    }
  };

  $("mw-door-play").onclick = togglePlay;
  $("mw-door-back").onclick = () => seek(epStep - 1);
  $("mw-door-next").onclick = () => seek(epStep + 1);
  $("mw-door-rate").onchange = () => {
    video.playbackRate = parseFloat($("mw-door-rate").value);
  };
  $("mw-door-scrub").oninput = () => seek(Number($("mw-door-scrub").value));
  doorPlots.onSeek(seek);

  $("mw-door-group-select").onchange = () => selectGroup($("mw-door-group-select").value);
  $("mw-door-xaxis").onchange = () => drawDisplacementChart();

  async function ensureLoaded(force = false) {
    if (covData && !force) {
      requestAnimationFrame(() => {
        drawDisplacementChart();
        drawSamplingChart();
        doorPlots.redraw();
      });
      return;
    }
    if (covLoading && !force) return covLoading;
    $("mw-door-status").hidden = false;
    $("mw-door-status").textContent = "Loading MetaWorld door-open diagnostics…";
    covLoading = (async () => {
      try {
        const res = await fetch("/api/coverage/metaworld/door-open");
        if (!res.ok) throw Error(`Failed to load door-open coverage (HTTP ${res.status})`);
        covData = await res.json();
        $("mw-door-status").hidden = true;
        $("mw-door-body").hidden = false;
        renderOverviewContent();
        selectGroup(activeGroup, activeMeta?.id ?? null);
        requestAnimationFrame(() => {
          drawDisplacementChart();
          drawSamplingChart();
          doorPlots.redraw();
        });
      } catch (ex) {
        $("mw-door-status").hidden = false;
        $("mw-door-status").textContent = ex.message;
        covLoading = null;
      }
    })();
    return covLoading;
  }

  window.addEventListener("demoscope-view-change", () => {
    if (isVisible()) {
      ensureLoaded();
    } else {
      stopPlayback();
    }
  });

  document.addEventListener("keydown", e => {
    if ($("dialog").open || !isVisible() || !activeEpisode) return;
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
    if (!covData || !isVisible()) return;
    drawDisplacementChart();
    drawSamplingChart();
    doorPlots.redraw();
  });
  const panel = $("mw-door-coverage-panel");
  if (panel) resizeObs.observe(panel);

  window.demoScopeDoorOpen = {
    stopPlayback,
    refresh() {
      covData = null;
      covLoading = null;
      if (isVisible()) ensureLoaded(true);
    },
  };

  setTransportEnabled(false);
  if (isVisible()) ensureLoaded();
})();

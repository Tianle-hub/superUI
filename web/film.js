"use strict";

(() => {
  const section = $("film-visualization");
  const variant = $("film-variant");
  const seed = $("film-seed");
  const method = $("film-method");
  const color = $("film-color");
  const status = $("film-status");
  const charts = $("film-charts");
  const groupControls = $("film-groups");
  const legend = $("film-legend");
  const note = $("film-note");
  const player = $("film-replay");
  const panels = [
    {space: "input", canvas: $("film-input"), points: []},
    {space: "film", canvas: $("film-features"), points: []}
  ];
  const proxySection = $("film-single-proxy");
  const proxyPct = $("film-proxy-pct");
  const proxyPctLabel = $("film-proxy-pct-label");
  const proxyPresets = [...document.querySelectorAll(".film-proxy-presets button")];
  const proxySeed = $("film-proxy-seed");
  const proxyMethod = $("film-proxy-method");
  const proxyRanking = $("film-proxy-ranking");
  const proxyColor = $("film-proxy-color");
  const proxyStatus = $("film-proxy-status");
  const proxyLegend = $("film-proxy-legend");
  const proxyCharts = $("film-proxy-charts");
  const proxyNote = $("film-proxy-note");
  const proxyMetrics = $("film-proxy-metrics");
  const proxyClear = $("film-proxy-clear");
  const proxyPanels = [
    {space: "input", canvas: $("film-proxy-input"), points: [], visible: []},
    {space: "film", canvas: $("film-proxy-features"), points: [], visible: []}
  ];
  const qualityColors = {
    better: ["Better", "#21894f"],
    okay: ["Okay", "#d6931e"],
    worse: ["Worse", "#c9493b"]
  };
  const rankStops = [
    [198, 40, 40],
    [224, 123, 36],
    [29, 122, 138]
  ];
  const groups = {
    anchor: ["Target anchor", "#b93c4a"],
    validation: ["Held-out validation", "#6b5aaa"],
    source: ["Source demo", "#6088a6"],
    success: ["Rollout success", "#21894f"],
    failure: ["Rollout failure", "#dc7e28"]
  };
  const gaps = {
    outside: ["Outside gaps", "#8c9ea7"],
    position: ["Position only", "#3174ac"],
    heading: ["Heading only", "#a13c8b"],
    both: ["Both gaps", "#242939"]
  };
  let data, selected = -1, pinned = -1, request = 0, replayRequest = 0;
  let proxyData, proxyFilmData, activeProxyId = null, hoverProxyItem = null, proxyRequest = 0;
  const hiddenGroups = new Set();
  const groupButtons = Object.entries(groups).map(([key, [label, shade]]) => {
    const button = legendItem("button", label, shade);
    button.type = "button";
    button.setAttribute("aria-pressed", "true");
    button.onclick = () => {
      const show = hiddenGroups.delete(key);
      if (!show) hiddenGroups.add(key);
      button.setAttribute("aria-pressed", String(show));
      if (pinned >= 0 && hiddenGroups.has(data.points[pinned].group)) clearReplay();
      if (selected >= 0 && hiddenGroups.has(data.points[selected].group)) selectPoint(-1);
      else panels.forEach(draw);
    };
    return [key, button];
  });
  groupControls.replaceChildren(...groupButtons.map(([, button]) => button));

  const open = () => location.hash === "#film-visualization";
  const pointHint = () => variant.value === "both" && data?.rollout_count
    ? "Click a rollout circle to play it below. Use the arrow keys and Enter to select with the keyboard."
    : "Point to a sample to highlight the same state in both plots.";

  function rollout(point) {
    return point.group === "success" || point.group === "failure";
  }

  function gap(point) {
    if (point.position_gap && point.heading_gap) return "both";
    if (point.position_gap) return "position";
    if (point.heading_gap) return "heading";
    return "outside";
  }

  function pointColor(point) {
    if (color.value === "heading") return `hsl(${point.yaw + 180}, 65%, 43%)`;
    if (color.value === "position") {
      const fraction = Math.max(0, Math.min(1, (point.y - .11) / .115));
      return `hsl(${215 - 185 * fraction}, 65%, 44%)`;
    }
    if (color.value === "gap") return gaps[gap(point)][1];
    return groups[point.group][1];
  }

  function legendItem(tag, label, shade) {
    const item = node(tag, "coverage-key", label);
    const swatch = node("i", "", "");
    swatch.style.background = shade;
    item.prepend(swatch);
    return item;
  }

  function renderLegend() {
    const present = new Set(data.points.map(point => point.group));
    for (const [key, button] of groupButtons) button.hidden = !present.has(key);
    groupControls.hidden = false;
    legend.hidden = color.value === "group";
    if (legend.hidden) return;
    let entries;
    if (color.value === "heading") {
      entries = [-180, -90, 0, 90, 180].map(yaw => [yaw + "°", pointColor({yaw})]);
    } else if (color.value === "position") {
      entries = [.11, .15, .20, .225].map(y => [y + " m", pointColor({y})]);
    } else {
      entries = [...new Set(data.points.map(gap))].map(key => gaps[key]);
    }
    legend.replaceChildren(...entries.map(([label, shade]) => legendItem("span", label, shade)));
  }

  function draw(panel) {
    const canvas = panel.canvas;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!data || !width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const coordinates = data.projections[panel.space][method.value];
    const xs = coordinates.map(point => point[0]), ys = coordinates.map(point => point[1]);
    const left = Math.min(...xs), right = Math.max(...xs), bottom = Math.min(...ys), top = Math.max(...ys);
    const scale = Math.min((width - 48) / Math.max(right - left, 1e-8),
      (height - 48) / Math.max(top - bottom, 1e-8));
    const cx = (left + right) / 2, cy = (bottom + top) / 2;
    panel.points = coordinates.map(([x, y]) => [width / 2 + (x - cx) * scale, height / 2 - (y - cy) * scale]);
    ctx.strokeStyle = "#e0e8e3";
    ctx.strokeRect(12.5, 12.5, width - 25, height - 25);
    panel.points.forEach(([x, y], index) => {
      const point = data.points[index];
      if (hiddenGroups.has(point.group)) return;
      ctx.beginPath();
      ctx.arc(x, y, rollout(point) ? 4 : 3, 0, Math.PI * 2);
      ctx.fillStyle = pointColor(point);
      ctx.globalAlpha = point.group === "source" ? .62 : .9;
      ctx.fill();
      if (rollout(point)) {
        ctx.strokeStyle = "#263d32";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    });
    for (const index of new Set([pinned, selected])) {
      if (index < 0 || hiddenGroups.has(data.points[index].group)) continue;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(...panel.points[index], index === pinned ? 9 : 7, 0, Math.PI * 2);
      ctx.strokeStyle = "#152c24";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  function selectPoint(index) {
    if (!data || selected === index) return;
    selected = index;
    if (index < 0) {
      note.textContent = pointHint();
    } else {
      const point = data.points[index];
      note.textContent = `${groups[point.group][0]} ${point.id} · X ${point.x.toFixed(3)} m · Y ${point.y.toFixed(3)} m · yaw ${point.yaw.toFixed(1)}° · ${gaps[gap(point)][0]}`;
    }
    panels.forEach(draw);
  }

  function render() {
    if (!data) return;
    $("film-input-dim").textContent = data.dimensions.input + " values";
    $("film-feature-dim").textContent = data.dimensions.film + " values";
    const demos = data.points.length - data.rollout_count;
    status.textContent = `${demos} initial demo states · ${data.rollout_count} rollout states · diffusion step ${data.timestep}`;
    if (!data.rollout_count) status.textContent += " · rollout outcomes pending";
    charts.hidden = false;
    note.hidden = false;
    for (const {canvas} of panels) {
      canvas.tabIndex = variant.value === "both" && data.rollout_count ? 0 : -1;
      canvas.setAttribute("aria-describedby", note.id);
    }
    if (selected < 0) note.textContent = pointHint();
    renderLegend();
    panels.forEach(draw);
    renderProxy();
  }

  function clear(message) {
    clearReplay();
    data = undefined;
    selected = -1;
    charts.hidden = true;
    groupControls.hidden = true;
    legend.hidden = true;
    note.hidden = true;
    note.textContent = pointHint();
    status.textContent = message;
    clearProxy(variant.value === "both" ? message : "Single-proxy DataMIL influence is available for All data (pos&ori holes++).");
  }

  function topKCount(total, pct) {
    return Math.max(1, Math.round(total * (pct / 100)));
  }

  function rankColor(rankIndex, count) {
    const t = count <= 1 ? 0 : Math.min(1, rankIndex / (count - 1));
    const seg = t < .5 ? [rankStops[0], rankStops[1], t * 2] : [rankStops[1], rankStops[2], (t - .5) * 2];
    const [a, b, u] = seg;
    const rgb = a.map((v, i) => Math.round(v + (b[i] - v) * u));
    return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  }

  function proxySourceColor(rankIndex, count, meta) {
    if (proxyColor.value === "quality") return qualityColors[meta?.label]?.[1] ?? "#6088a6";
    if (proxyColor.value === "gap") {
      const g = (meta?.gap || "Outside").toLowerCase();
      return gaps[g]?.[1] ?? gaps.outside[1];
    }
    return rankColor(rankIndex, count);
  }

  function updateSliderReadout() {
    const pct = Number(proxyPct.value);
    const total = proxyData?.source_ids?.length || 252;
    const k = topKCount(total, pct);
    proxyPctLabel.textContent = `Top ${pct}% (${k} / ${total})`;
    for (const button of proxyPresets) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.pct) === pct));
    }
  }

  function clearProxy(message) {
    proxyData = undefined;
    proxyFilmData = undefined;
    activeProxyId = null;
    hoverProxyItem = null;
    proxyCharts.hidden = true;
    proxyLegend.hidden = true;
    proxyNote.hidden = true;
    proxyMetrics.hidden = true;
    proxyClear.hidden = true;
    proxyStatus.textContent = message;
  }

  function renderProxyLegend() {
    const entries = proxyData?.seed === "all"
      ? [["Held-out val (all 3 seeds)", groups.validation[1]], ["Held-out val (1–2 seeds, dashed ring)", "#9a8bc9"]]
      : [["Held-out validation", groups.validation[1]]];
    if (activeProxyId != null) {
      if (proxyColor.value === "rank") {
        entries.push(["Most influential (#1)", rankColor(0, 10)], ["Mid top-X%", rankColor(5, 10)], ["Edge of top-X%", rankColor(9, 10)]);
      } else if (proxyColor.value === "quality") {
        entries.push(qualityColors.better, qualityColors.okay, qualityColors.worse);
      } else {
        entries.push(gaps.outside, gaps.position, gaps.heading, gaps.both);
      }
      entries.push(["Avg radius circle", "#17694d"], ["Farthest selected circle", "#b93c4a"]);
    }
    proxyLegend.replaceChildren(...entries.map(([label, shade]) => legendItem("span", label, shade)));
    proxyLegend.hidden = false;
  }

  function seedContribText(proxy) {
    if (!proxy?.contributing_seeds) return "";
    const cs = proxy.contributing_seeds;
    return ` · ${cs.length} ${cs.length === 1 ? "seed" : "seeds"} (${cs.join(", ")})`;
  }

  function defaultProxyHint() {
    if (activeProxyId == null) {
      const ready = proxyData?.completed_validation_ids?.length ?? 0;
      const total = proxyData?.validation_ids?.length ?? 12;
      return `Showing ${total} held-out validation samples (${ready} with completed single-proxy DataMIL rankings). Click any validation sample to reveal its Top ${proxyPct.value}% influential source demos.`;
    }
    const pct = Number(proxyPct.value);
    const proxy = proxyData?.proxies?.[String(activeProxyId)];
    const k = proxy ? topKCount(proxy.ranked_ids.length, pct) : 0;
    return `Selected validation demo #${activeProxyId}${seedContribText(proxy)} · showing Top ${pct}% (${k} / ${proxy?.ranked_ids.length ?? 252}) most influential source demos in both spaces. Hover any point for details; click another validation sample to switch.`;
  }

  function orderedProxyRows(proxy) {
    const n = proxy.ranked_ids.length;
    const rows = Array.from({length: n}, (_, i) => {
      const id = proxy.ranked_ids[i];
      const meta = proxyData.source_meta[String(id)];
      const len = meta?.length || 1;
      const rawScore = proxy.scores[i];
      return {
        id,
        meta,
        rawScore,
        score: proxyRanking.value === "per_step" ? rawScore / len : rawScore,
        inputDist: proxy.input_dist[i],
        filmDist: proxy.film_dist[i],
        inputRank: proxy.input_dist_rank[i],
        filmRank: proxy.film_dist_rank[i],
        dy: proxy.dy_m[i],
        dyaw: proxy.dyaw_deg[i]
      };
    });
    if (proxyRanking.value === "per_step") {
      rows.sort((a, b) => (a.score - b.score) || (a.id - b.id));
    }
    return rows;
  }

  function renderProxyMetrics() {
    if (!proxyData || activeProxyId == null) {
      proxyMetrics.hidden = true;
      return;
    }
    const proxy = proxyData.proxies?.[String(activeProxyId)];
    if (!proxy) {
      proxyMetrics.hidden = true;
      return;
    }
    const rows = orderedProxyRows(proxy);
    const n = rows.length;
    const pct = Number(proxyPct.value);
    const k = topKCount(n, pct);
    const top = rows.slice(0, k);
    const mean = arr => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
    const inDists = top.map(r => r.inputDist);
    const flDists = top.map(r => r.filmDist);
    const inDist = mean(inDists);
    const flDist = mean(flDists);
    const inMax = Math.max(...inDists);
    const flMax = Math.max(...flDists);
    const dy = mean(top.map(r => r.dy));
    const dyaw = mean(top.map(r => r.dyaw));
    const inPct = mean(top.map(r => (r.inputRank - .5) / n * 100));
    const flPct = mean(top.map(r => (r.filmRank - .5) / n * 100));
    const near25Cut = topKCount(n, 25);
    const inNear25 = top.filter(r => r.inputRank <= near25Cut).length;
    const flNear25 = top.filter(r => r.filmRank <= near25Cut).length;
    const ps = proxy.pool_stats;
    const inRatio = ps.input_dist_mean ? inDist / ps.input_dist_mean : 1;
    const flRatio = ps.film_dist_mean ? flDist / ps.film_dist_mean : 1;
    const dyRatio = ps.dy_m_mean ? dy / ps.dy_m_mean : 1;
    const dyawRatio = ps.dyaw_deg_mean ? dyaw / ps.dyaw_deg_mean : 1;
    const counts = {better: 0, okay: 0, worse: 0, anyGap: 0, bothGap: 0};
    for (const r of top) {
      const meta = r.meta;
      if (!meta) continue;
      if (counts[meta.label] != null) counts[meta.label]++;
      if (meta.gap !== "Outside") counts.anyGap++;
      if (meta.gap === "Both") counts.bothGap++;
    }
    const cards = [
      ["46-D Input distance", `avg ${inDist.toFixed(2)} · max ${inMax.toFixed(2)}`, `${inRatio.toFixed(2)}× pool (${ps.input_dist_mean.toFixed(2)}) · NN ${inPct.toFixed(0)}th pct · ${inNear25}/${k} in near 25%`],
      ["256-D FiLM distance", `avg ${flDist.toFixed(2)} · max ${flMax.toFixed(2)}`, `${flRatio.toFixed(2)}× pool (${ps.film_dist_mean.toFixed(2)}) · NN ${flPct.toFixed(0)}th pct · ${flNear25}/${k} in near 25%`],
      ["Initial pose gap", `${(dy * 100).toFixed(1)} cm · ${dyaw.toFixed(0)}°`, `|ΔY| ${dyRatio.toFixed(2)}× pool · |Δyaw| ${dyawRatio.toFixed(2)}× pool`],
      [`Top ${pct}% composition`, `${counts.better}B / ${counts.okay}O / ${counts.worse}W`, `${counts.anyGap}/${k} in any gap · ${counts.bothGap}/${k} in both gaps`]
    ];
    proxyMetrics.replaceChildren(...cards.map(([label, value, sub]) => {
      const box = node("div", "film-proxy-metric", "");
      box.append(node("span", "", label), node("strong", "", value), node("small", "", sub));
      return box;
    }));
    proxyMetrics.hidden = false;
  }

  function drawProxyPanel(panel) {
    const canvas = panel.canvas;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const filmSrc = proxyFilmData || data;
    if (!filmSrc || !proxyData || !width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

    const coordinates = filmSrc.projections[panel.space][proxyMethod.value];
    const xs = coordinates.map(p => p[0]), ys = coordinates.map(p => p[1]);
    const left = Math.min(...xs), right = Math.max(...xs), bottom = Math.min(...ys), top = Math.max(...ys);
    const scale = Math.min((width - 48) / Math.max(right - left, 1e-8),
      (height - 48) / Math.max(top - bottom, 1e-8));
    const cx = (left + right) / 2, cy = (bottom + top) / 2;
    panel.points = coordinates.map(([x, y]) => [width / 2 + (x - cx) * scale, height / 2 - (y - cy) * scale]);

    ctx.strokeStyle = "#e0e8e3";
    ctx.strokeRect(12.5, 12.5, width - 25, height - 25);

    const valIdSet = new Set(proxyData.validation_ids || []);
    const valIndices = [];
    const sourceIndexById = new Map();
    filmSrc.points.forEach((point, idx) => {
      if ((point.group === "validation" || point.group === "anchor") && valIdSet.has(point.id)) {
        valIndices.push(idx);
      } else if (point.group === "source") {
        sourceIndexById.set(point.id, idx);
      }
    });

    const visible = [];
    const selectedProxy = activeProxyId != null ? proxyData.proxies?.[String(activeProxyId)] : null;
    const activeValIdx = activeProxyId != null ? valIndices.find(i => filmSrc.points[i].id === activeProxyId) : -1;

    // 1. Draw non-selected held-out validation samples (or all validation samples initially).
    for (const idx of valIndices) {
      const point = filmSrc.points[idx];
      if (point.id === activeProxyId) continue;
      const [x, y] = panel.points[idx];
      const proxyEntry = proxyData.proxies?.[String(point.id)];
      const hasRanking = Boolean(proxyEntry);
      const nContrib = proxyEntry?.contributing_seeds?.length ?? 3;
      const partialSeeds = proxyData.seed === "all" && nContrib < 3;
      const muted = activeProxyId != null;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, muted ? 4.8 : 6.2, 0, Math.PI * 2);
      if (hasRanking) {
        ctx.fillStyle = partialSeeds ? "#9a8bc9" : groups.validation[1];
        ctx.globalAlpha = muted ? .38 : .92;
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = muted ? 1.1 : 1.6;
        ctx.stroke();
        if (partialSeeds && !muted) {
          ctx.beginPath();
          ctx.arc(x, y, 8.2, 0, Math.PI * 2);
          ctx.strokeStyle = groups.validation[1];
          ctx.setLineDash([2.5, 2]);
          ctx.lineWidth = 1.1;
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else {
        ctx.strokeStyle = groups.validation[1];
        ctx.globalAlpha = .45;
        ctx.setLineDash([2, 2]);
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      if (!muted) {
        ctx.globalAlpha = .86;
        ctx.fillStyle = "#2b2447";
        ctx.font = "600 10px 'IBM Plex Mono', ui-monospace, monospace";
        const suffix = partialSeeds ? ` (${nContrib}s)` : "";
        ctx.fillText(`#${point.id}${suffix}`, x + 9, y + 3.5);
      }
      ctx.restore();
      visible.push({kind: "validation", id: point.id, index: idx, x, y, ready: hasRanking});
    }

    // 2. If a validation proxy is clicked, draw distance circles + Top X% influential source demos.
    if (selectedProxy && activeValIdx >= 0) {
      const rows = orderedProxyRows(selectedProxy);
      const k = topKCount(rows.length, Number(proxyPct.value));
      const [vx, vy] = panel.points[activeValIdx];

      // Compute 2D projected distances (canvas radii) and true high-D latent avg/max distances.
      let sumR = 0, countR = 0, maxR = 0, farthestPt = null;
      let sumLatent = 0, maxLatent = 0;
      for (let r = 0; r < k; r++) {
        const row = rows[r];
        const idx = sourceIndexById.get(row.id);
        if (idx == null) continue;
        const [x, y] = panel.points[idx];
        const dist2d = Math.hypot(x - vx, y - vy);
        sumR += dist2d;
        countR++;
        if (dist2d >= maxR) {
          maxR = dist2d;
          farthestPt = {x, y, id: row.id, rank: r + 1};
        }
        const dLat = panel.space === "input" ? row.inputDist : row.filmDist;
        sumLatent += dLat;
        if (dLat > maxLatent) maxLatent = dLat;
      }
      const avgR = countR ? sumR / countR : 0;
      const avgLatent = countR ? sumLatent / countR : 0;

      // Draw mean-radius and farthest-radius circles clipped to the plot frame.
      if (countR > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(13, 13, width - 26, height - 26);
        ctx.clip();

        // Outer circle: farthest selected Top X% source sample.
        if (maxR > 1) {
          ctx.beginPath();
          ctx.arc(vx, vy, maxR, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(185, 60, 74, 0.035)";
          ctx.fill();
          ctx.strokeStyle = "rgba(185, 60, 74, 0.70)";
          ctx.lineWidth = 1.6;
          ctx.setLineDash([6, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // Inner circle: average distance of selected Top X% source samples.
        if (avgR > 1) {
          ctx.beginPath();
          ctx.arc(vx, vy, avgR, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(23, 105, 77, 0.08)";
          ctx.fill();
          ctx.strokeStyle = "rgba(23, 105, 77, 0.85)";
          ctx.lineWidth = 1.8;
          ctx.stroke();
        }

        // Place concise radius labels on the circles (inside plot frame).
        ctx.font = "600 10px 'IBM Plex Mono', ui-monospace, monospace";
        const placeCircleTag = (radius, text, color, side) => {
          if (radius < 14) return;
          const angle = side === "top" ? -Math.PI / 4 : Math.PI / 4;
          const tx = Math.max(20, Math.min(width - 96, vx + radius * Math.cos(angle)));
          const ty = Math.max(26, Math.min(height - 18, vy + radius * Math.sin(angle)));
          ctx.fillStyle = "rgba(255, 255, 255, 0.86)";
          const tw = ctx.measureText(text).width;
          ctx.fillRect(tx - 3, ty - 10, tw + 6, 13);
          ctx.fillStyle = color;
          ctx.fillText(text, tx, ty);
        };
        placeCircleTag(avgR, `avg ${avgLatent.toFixed(2)}`, "#17694d", "top");
        placeCircleTag(maxR, `max ${maxLatent.toFixed(2)}`, "#a62e3c", "bottom");

        // Subtle callout ring around the farthest selected point on the outer circle.
        if (farthestPt) {
          ctx.beginPath();
          ctx.arc(farthestPt.x, farthestPt.y, 7.8, 0, Math.PI * 2);
          ctx.strokeStyle = "rgba(185, 60, 74, 0.85)";
          ctx.lineWidth = 1.6;
          ctx.setLineDash([3, 2]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      // Draw from lowest rank in Top X% up to rank 1 so the top-ranked points stay on top.
      for (let r = k - 1; r >= 0; r--) {
        const row = rows[r];
        const srcId = row.id;
        const idx = sourceIndexById.get(srcId);
        if (idx == null) continue;
        const [x, y] = panel.points[idx];
        const meta = row.meta;
        const radius = r < 3 ? 6.0 : (r < 10 ? 5.0 : 4.2);
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = proxySourceColor(r, k, meta);
        ctx.globalAlpha = r < 10 ? .95 : .84;
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = r < 3 ? 1.5 : 1.0;
        ctx.stroke();
        if (r < 3) {
          ctx.fillStyle = "#152c24";
          ctx.font = "700 9.5px 'IBM Plex Mono', ui-monospace, monospace";
          ctx.fillText(`#${r + 1}`, x + 7.5, y + 3);
        }
        ctx.restore();
        visible.push({
          kind: "source",
          id: srcId,
          index: idx,
          rank: r + 1,
          score: row.score,
          inputDist: row.inputDist,
          filmDist: row.filmDist,
          inputRank: row.inputRank,
          filmRank: row.filmRank,
          dy: row.dy,
          dyaw: row.dyaw,
          meta,
          x,
          y
        });
      }

      // If hovering a top-X% source demo, draw a dashed connector to the selected validation proxy.
      if (hoverProxyItem?.kind === "source") {
        const match = visible.find(item => item.kind === "source" && item.id === hoverProxyItem.id);
        if (match) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(vx, vy);
          ctx.lineTo(match.x, match.y);
          ctx.strokeStyle = "rgba(21, 44, 36, 0.55)";
          ctx.lineWidth = 1.4;
          ctx.setLineDash([4, 3]);
          ctx.stroke();
          ctx.restore();
        }
      }

      // Draw the active clicked validation proxy prominently on top.
      ctx.save();
      ctx.beginPath();
      ctx.arc(vx, vy, 13.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(107, 90, 170, 0.20)";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(vx, vy, 7.8, 0, Math.PI * 2);
      ctx.fillStyle = groups.validation[1];
      ctx.fill();
      ctx.strokeStyle = "#152c24";
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(vx, vy, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.fillStyle = "#152c24";
      ctx.font = "700 10.5px 'IBM Plex Mono', ui-monospace, monospace";
      ctx.fillText(`Val #${activeProxyId}`, vx + 11, vy + 3.5);
      ctx.restore();
      visible.push({kind: "validation", id: activeProxyId, index: activeValIdx, x: vx, y: vy, ready: true});
    }

    // Hover ring synced across both canvases.
    if (hoverProxyItem) {
      const target = visible.find(item => item.kind === hoverProxyItem.kind && item.id === hoverProxyItem.id);
      if (target) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(target.x, target.y, target.kind === "validation" ? 10.5 : 8.5, 0, Math.PI * 2);
        ctx.strokeStyle = "#152c24";
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }

    panel.visible = visible;
  }

  function updateProxyNote() {
    if (!hoverProxyItem) {
      proxyNote.textContent = defaultProxyHint();
      return;
    }
    const filmSrc = proxyFilmData || data;
    const point = filmSrc.points[hoverProxyItem.index];
    if (hoverProxyItem.kind === "validation") {
      const proxyEntry = proxyData?.proxies?.[String(point.id)];
      const tag = hoverProxyItem.id === activeProxyId ? " (active proxy — click to clear)" :
        hoverProxyItem.ready ? " — click to show Top X% influential source demos" : " (ranking pending)";
      proxyNote.textContent = `Held-out validation #${point.id}${seedContribText(proxyEntry)} · X ${point.x.toFixed(3)} m · Y ${point.y.toFixed(3)} m · yaw ${point.yaw.toFixed(1)}°${tag}`;
    } else {
      const m = hoverProxyItem.meta;
      proxyNote.textContent = `Rank #${hoverProxyItem.rank} · Source demo #${point.id} (${m?.label ?? "?"} · ${m?.gap ?? "?"}) · score ${hoverProxyItem.score.toExponential(2)} · 46-D dist ${hoverProxyItem.inputDist.toFixed(2)} (NN #${hoverProxyItem.inputRank}) · FiLM dist ${hoverProxyItem.filmDist.toFixed(2)} (NN #${hoverProxyItem.filmRank}) · |ΔY| ${(hoverProxyItem.dy * 100).toFixed(1)} cm · |Δyaw| ${hoverProxyItem.dyaw.toFixed(1)}°`;
    }
  }

  function renderProxy() {
    updateSliderReadout();
    if (variant.value !== "both") {
      clearProxy("Single-proxy DataMIL influence is computed for All data (pos&ori holes++). Select that data mode above to inspect it.");
      return;
    }
    const filmSrc = proxyFilmData || data;
    if (!filmSrc || !proxyData || !proxyData.completed_validation_ids?.length) {
      return;
    }
    $("film-proxy-input-dim").textContent = filmSrc.dimensions.input + " values";
    $("film-proxy-feature-dim").textContent = filmSrc.dimensions.film + " values";
    const ready = proxyData.completed_validation_ids.length;
    const total = proxyData.validation_ids.length;
    const seedLabel = proxyData.seed === "all"
      ? `All seeds mean (${(proxyData.seeds || [0, 1, 2]).join(", ")}) · plotted on Seed ${filmSrc.seed} FiLM space`
      : `Seed ${proxyData.seed}`;
    proxyStatus.textContent = `${seedLabel} · ${ready}/${total} held-out validation proxies · ${proxyData.source_ids.length} source demos · ${proxyData.rounds} DataMIL rounds`;
    proxyCharts.hidden = false;
    proxyNote.hidden = false;
    proxyClear.hidden = activeProxyId == null;
    renderProxyLegend();
    updateProxyNote();
    renderProxyMetrics();
    proxyPanels.forEach(drawProxyPanel);
  }

  async function loadSingleProxy() {
    const reqId = ++proxyRequest;
    const chosen = proxySeed.value;
    if (variant.value !== "both") {
      clearProxy("Single-proxy DataMIL influence is computed for All data (pos&ori holes++). Select that data mode above to inspect it.");
      return;
    }
    let filmObj = data;
    if (chosen !== "all" && chosen !== seed.value) {
      try {
        const filmResp = await fetch(`/api/square-film/both/${chosen}`);
        if (filmResp.ok) {
          const parsedFilm = await filmResp.json();
          if (parsedFilm?.projections) filmObj = parsedFilm;
        }
      } catch (_) {}
    }
    if (reqId !== proxyRequest || !open() || variant.value !== "both" || proxySeed.value !== chosen) return;

    let nextProxy = null;
    try {
      const resp = await fetch(`/api/square-film-single-proxy/both/${chosen}`);
      if (resp.ok) {
        const parsed = await resp.json();
        if (parsed && parsed.proxies && Object.keys(parsed.proxies).length) nextProxy = parsed;
      }
    } catch (_) {}
    if (!nextProxy) {
      const embedded = chosen === "all" ? filmObj?.single_proxy_all : filmObj?.single_proxy;
      if (embedded?.proxies && Object.keys(embedded.proxies).length) nextProxy = embedded;
    }
    if (reqId !== proxyRequest || !open() || variant.value !== "both" || proxySeed.value !== chosen) return;
    if (!nextProxy || !nextProxy.completed_validation_ids?.length) {
      const name = chosen === "all" ? "All seeds (mean)" : `Seed ${chosen}`;
      clearProxy(`Single-proxy DataMIL rankings for ${name} are pending. This panel updates automatically when results are published.`);
      return;
    }
    if (activeProxyId != null && !nextProxy.proxies[String(activeProxyId)]) {
      activeProxyId = null;
    }
    proxyFilmData = filmObj;
    proxyData = nextProxy;
    renderProxy();
  }

  function clearReplay() {
    replayRequest++;
    pinned = -1;
    player.hidden = true;
    player.querySelector("video").pause();
  }

  async function playPoint(index) {
    if (!data || variant.value !== "both" || index < 0) return;
    const point = data.points[index];
    if (!rollout(point) || hiddenGroups.has(point.group)) return;
    const selectedSeed = Number(seed.value);
    const id = ++replayRequest;
    pinned = index;
    panels.forEach(draw);
    const video = player.querySelector("video");
    video.pause();
    video.hidden = true;
    player.querySelector(".uniform-replay-caption").textContent = "";
    const feedback = player.querySelector(".uniform-replay-note");
    feedback.textContent = "Loading rollout replay…";
    player.hidden = false;
    player.scrollIntoView({block: "nearest"});
    try {
      const archive = await uniformReplays.load();
      if (id !== replayRequest || !open()) return;
      const entry = archive[selectedSeed]?.[point.id];
      const pointPose = [point.x, point.y, point.yaw];
      if (!entry || entry.episode !== point.id || entry.success !== (point.group === "success")
          || entry.pose.some((value, axis) => Math.abs(value - pointPose[axis]) > .0001)) {
        throw Error("A replay matching this rollout point is unavailable.");
      }
      video.hidden = false;
      uniformReplays.show(player, entry, true);
    } catch (error) {
      if (id === replayRequest) feedback.textContent = error.message;
    }
  }

  async function load({reset = false} = {}) {
    if (!open()) return;
    const id = ++request;
    if (reset || !data) clear("Loading FiLM results…");
    try {
      const response = await fetch("/api/square-film");
      if (!response.ok) throw Error("Could not load FiLM results.");
      const index = await response.json();
      if (id !== request || !open()) return;
      const states = index[variant.value] ?? {};
      const result = states[seed.value];
      if (result?.status !== "ready") {
        clear(result?.status === "error" ? "FiLM extraction encountered an error and will retry."
          : "Results appear after the selected base policy finishes training and its features are projected.");
        return;
      }
      const detail = await fetch(`/api/square-film/${variant.value}/${seed.value}`);
      if (!detail.ok) throw Error("Could not load the selected FiLM projection.");
      const next = await detail.json();
      if (id !== request || !open()) return;
      if (!next.projections) {
        if (!data) clear("The projection is being published. This page refreshes automatically.");
        return;
      }
      if (data && JSON.stringify(data.signature) !== JSON.stringify(next.signature)) {
        clearReplay();
        selectPoint(-1);
      }
      data = next;
      render();
      loadSingleProxy();
    } catch (error) {
      if (id === request && open() && !data) clear(error.message);
    }
  }

  for (const panel of panels) {
    function hit(event, onlyRollouts = false) {
      if (!data) return -1;
      let index = -1, distance = 64;
      panel.points.forEach(([x, y], i) => {
        const point = data.points[i];
        if (hiddenGroups.has(point.group) || (onlyRollouts && !rollout(point))) return;
        const d = (x - event.offsetX) ** 2 + (y - event.offsetY) ** 2;
        if (d <= distance) [index, distance] = [i, d];
      });
      return index;
    }
    panel.canvas.onpointermove = event => selectPoint(hit(event));
    panel.canvas.onpointerleave = () => selectPoint(-1);
    panel.canvas.onclick = event => playPoint(hit(event, true));
    panel.canvas.onkeydown = event => {
      if (!data || variant.value !== "both") return;
      if (event.key === "Enter") {
        event.preventDefault();
        playPoint(selected);
      } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        const points = data.points.flatMap((point, index) =>
          rollout(point) && !hiddenGroups.has(point.group) ? [index] : []);
        if (!points.length) return;
        event.preventDefault();
        const current = points.indexOf(selected);
        const step = event.key === "ArrowRight" ? 1 : -1;
        const next = current < 0 ? (step === 1 ? 0 : points.length - 1)
          : (current + step + points.length) % points.length;
        selectPoint(points[next]);
      }
    };
  }
  for (const panel of proxyPanels) {
    function hitProxy(event, onlyValidation = false) {
      if (!data || !proxyData || !panel.visible.length) return null;
      let best = null, bestDist = onlyValidation ? 196 : 121;
      for (const item of panel.visible) {
        if (onlyValidation && item.kind !== "validation") continue;
        const d = (item.x - event.offsetX) ** 2 + (item.y - event.offsetY) ** 2;
        if (d <= bestDist) {
          // Prefer validation samples slightly over overlapping source dots.
          if (best && best.kind === "validation" && item.kind !== "validation" && d > bestDist - 36) continue;
          best = item;
          bestDist = d;
        }
      }
      return best;
    }
    panel.canvas.onpointermove = event => {
      const hitItem = hitProxy(event, false);
      const changed = (hitItem?.kind !== hoverProxyItem?.kind) || (hitItem?.id !== hoverProxyItem?.id);
      if (!changed) return;
      hoverProxyItem = hitItem;
      updateProxyNote();
      proxyPanels.forEach(drawProxyPanel);
    };
    panel.canvas.onpointerleave = () => {
      if (!hoverProxyItem) return;
      hoverProxyItem = null;
      updateProxyNote();
      proxyPanels.forEach(drawProxyPanel);
    };
    panel.canvas.onclick = event => {
      const hitVal = hitProxy(event, true);
      if (!hitVal || !hitVal.ready) return;
      activeProxyId = activeProxyId === hitVal.id ? null : hitVal.id;
      hoverProxyItem = null;
      renderProxy();
    };
  }
  proxyPct.oninput = () => {
    renderProxy();
  };
  for (const button of proxyPresets) {
    button.onclick = () => {
      proxyPct.value = button.dataset.pct;
      renderProxy();
    };
  }
  proxySeed.onchange = () => {
    hoverProxyItem = null;
    loadSingleProxy();
  };
  proxyMethod.onchange = () => {
    proxyPanels.forEach(drawProxyPanel);
  };
  proxyRanking.onchange = proxyColor.onchange = () => {
    hoverProxyItem = null;
    renderProxy();
  };
  proxyClear.onclick = () => {
    activeProxyId = null;
    hoverProxyItem = null;
    renderProxy();
  };
  $("film-info").onclick = () => $("film-help").showModal();
  variant.onchange = () => {
    activeProxyId = null;
    hoverProxyItem = null;
    proxyData = undefined;
    proxyFilmData = undefined;
    load({reset: true});
  };
  seed.onchange = () => {
    if (proxySeed.value !== "all") proxySeed.value = seed.value;
    hoverProxyItem = null;
    proxyData = undefined;
    proxyFilmData = undefined;
    load({reset: true});
  };
  method.onchange = color.onchange = render;
  new ResizeObserver(() => {
    panels.forEach(draw);
    proxyPanels.forEach(drawProxyPanel);
  }).observe(section);
  window.addEventListener("hashchange", () => {
    if (open()) load();
    else {
      clearReplay();
      selectPoint(-1);
    }
  });
  setInterval(load, 45000);
  load();
})();

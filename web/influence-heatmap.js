"use strict";

const renderInfluenceHeatmap = (() => {
  const get = id => document.getElementById(id);
  const headingStep = 15, headingCount = 24;
  const yMinCm = 11, yMaxCm = 23, yCount = yMaxCm - yMinCm;
  const neutral = 248;
  const blue = [36, 86, 171], red = [181, 43, 54];
  const scales = new Map();
  const labelY = cm => (cm / 100).toFixed(2);

  function axisMarks(id, labels, position) {
    get(id).replaceChildren(...labels.map(([label, offset]) => {
      const mark = document.createElement("span");
      mark.textContent = label;
      mark.style[position] = offset + "%";
      return mark;
    }));
  }

  function gapMarks(id, intervals, position, length) {
    get(id).replaceChildren(...intervals.map(([offset, size]) => {
      const mark = document.createElement("i");
      mark.style[position] = offset + "%";
      mark.style[length] = size + "%";
      return mark;
    }));
  }

  axisMarks("heatmap-heading-ticks", Array.from({length:7}, (_, i) => [(-180 + i * 60) + "°", 100 * i / 6]), "left");
  axisMarks("heatmap-y-ticks", Array.from({length:yCount + 1}, (_, i) => [labelY(yMaxCm - i), 100 * i / yCount]), "top");

  function scoreScale(run, catalog) {
    if (!scales.has(run.methodKey)) {
      const magnitudes = catalog.filter(item => item.dataset === run.dataset && item.methodKey === run.methodKey)
        .flatMap(item => item.rows.map(row => Math.abs(row.score)))
        .filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
      const pivot = magnitudes[Math.floor(magnitudes.length * .1)] || 1;
      const limit = Math.log1p((magnitudes.at(-1) ?? 0) / pivot) || 1;
      scales.set(run.methodKey, {pivot, limit});
    }
    return scales.get(run.methodKey);
  }

  function cellColor(benefit, {pivot, limit}) {
    const strength = Math.min(1, Math.log1p(Math.abs(benefit) / pivot) / limit);
    const channels = (benefit >= 0 ? blue : red).map(value => Math.round(neutral + strength * (value - neutral)));
    return "rgb(" + channels.join(", ") + ")";
  }

  return (run, rows, catalog) => {
    const panel = get("influence-heatmap");
    panel.hidden = run.dataset !== "pos_ori_holes" || run.methodKey === "random";
    if (panel.hidden) return;

    const tuco = run.methodKey === "tuco";
    const scale = scoreScale(run, catalog);
    const bins = Array.from({length:headingCount * yCount}, () => ({count:0, sum:0}));
    for (const row of rows) {
      const {initialYaw, initialY, score} = row;
      if (![initialYaw, initialY, score].every(Number.isFinite)) continue;
      const yBin = Math.floor(initialY * 100) - yMinCm;
      if (yBin < 0 || yBin >= yCount) continue;
      const headingBin = Math.floor(((initialYaw + 180) % 360 + 360) % 360 / headingStep);
      const bin = bins[(yCount - 1 - yBin) * headingCount + headingBin];
      bin.count++;
      bin.sum += score;
    }

    const count = bins.reduce((sum, bin) => sum + bin.count, 0);
    get("heatmap-caption").textContent = `${count} ${count === 1 ? "demo" : "demos"} · Mean score per 15° × 0.01 m bin`;
    get("heatmap-helpful").textContent = tuco ? "Higher utility" : "Lower proxy loss";
    get("heatmap-harmful").textContent = tuco ? "Lower utility" : "Higher proxy loss";
    gapMarks("heatmap-heading-gaps", (run.gaps?.heading_gaps_deg ?? [])
      .map(([lo, hi]) => [100 * (lo + 180) / 360, 100 * (hi - lo) / 360]), "left", "width");
    gapMarks("heatmap-y-gaps", (run.gaps?.position_gaps_m ?? [])
      .map(([lo, hi]) => [100 * (yMaxCm - hi * 100) / yCount, 100 * (hi - lo) * 100 / yCount]), "top", "height");

    const readout = get("heatmap-readout");
    const hint = count ? "Point to or focus a cell to see its mean influence." : "No matching demos in this view.";
    readout.textContent = hint;
    get("heatmap-grid").replaceChildren(...bins.map(({count, sum}, i) => {
      if (!count) return document.createElement("span");
      const mean = sum / count;
      const benefit = tuco ? mean : -mean;
      const degrees = -180 + i % headingCount * headingStep;
      const yCm = yMaxCm - Math.floor(i / headingCount);
      const description = `Heading [${degrees}°, ${degrees + headingStep}°) · Y [${labelY(yCm - 1)}, ${labelY(yCm)}) m · ${count} ${count === 1 ? "demo" : "demos"} · Mean ${tuco ? "TUCO utility" : "metagradient"} ${mean.toPrecision(5)}`;
      const cell = document.createElement("button");
      cell.type = "button";
      cell.setAttribute("aria-label", description);
      cell.style.backgroundColor = cellColor(benefit, scale);
      cell.onfocus = cell.onpointerenter = cell.onclick = () => { readout.textContent = description; };
      cell.onblur = cell.onpointerleave = () => {
        readout.textContent = get("heatmap-grid").contains(document.activeElement)
          ? document.activeElement.getAttribute("aria-label") : hint;
      };
      return cell;
    }));
  };
})();
